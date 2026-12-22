import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, canvasSettled, sleep, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-teams-ui-')));
const capability = 'teams-ui-test-capability-0000000000000001';
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(root, 'home', '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(launchLog, '');
const env = {
  ...process.env, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'home', '.copilot', 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  MESSAGING_TEST_LAUNCH_LOG: launchLog,
  MESSAGING_TEST_BASE_FILE: baseFile,
};
Object.assign(process.env, env);
const { closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createTab } = require('../src/projects/tabs');
const tab = createTab('Start here');
const starter = createSession('Starter', 100, 100, tab.id);
closeDb();
const project = path.join(root, 'project');
fs.mkdirSync(project);

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
let base = '';
async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${base}${url}`, {
    ...init, headers: { 'X-CLI-Manager-Capability': capability, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  assert.ok(response.ok, `${init.method ?? 'GET'} ${url}: ${response.status}`);
  return response.json() as Promise<T>;
}
type Hub = {
  id: string; name: string; status: string; is_team: boolean; tab_id: string; position_x: number; lead_session_id: string | null;
  require_plan: boolean; check_command: string | null; summary_document_id: string | null;
  members: Array<{ session_id: string; name: string; role: string; state: string }>;
  tasks: Array<{ id: string; title: string; status: string; plan_status: string | null }>;
};
async function agent<T>(url: string, token: string, body: unknown): Promise<T> {
  const response = await fetch(`${base}${url}`, {
    method: 'POST', headers: { 'X-CLI-Manager-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.ok(response.ok, `POST ${url}: ${response.status} ${await response.clone().text()}`);
  return response.json() as Promise<T>;
}
function tokenFor(id: string): string {
  const match = fs.readFileSync(path.join(root, 'workspaces', id, 'AGENTS.md'), 'utf8').match(/- Access token: `([^`]+)`/);
  assert.ok(match, 'agent token in AGENTS.md');
  return match[1];
}
const wakes = () => fs.readFileSync(launchLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { cwd: string });
const wakesFor = (id: string) => wakes().filter((wake) => wake.cwd === fs.realpathSync(path.join(root, 'workspaces', id)));
const hubs = () => api<Hub[]>('/api/hubs');
async function slow(label: string, predicate: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await predicate()) return;
    await sleep(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the group chat browser integration check');
  server = spawn(process.execPath, ['dist/index.js'], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${serverLog}`)), 10000);
    const read = (chunk: Buffer) => {
      serverLog += String(chunk);
      const match = serverLog.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('error', (error) => { clearTimeout(timer); reject(error); });
    server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exit ${code}: ${serverLog}`)); });
  });
  fs.writeFileSync(baseFile, base);
  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  const text = (value: string) => until(value, () => cdp!.evaluate(`document.body?.innerText.includes(${JSON.stringify(value)}) ?? false`));
  const selector = (value: string) => until(value, () => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(value)})`));
  const click = async (value: string) => {
    await selector(value);
    await cdp!.evaluate(`document.querySelector(${JSON.stringify(value)}).click()`);
  };
  const centre = (css: string) => cdp!.evaluate(`(() => {
    const box = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`) as Promise<{ x: number; y: number }>;
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const setField = (css: string, value: string) => cdp!.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(css)});
    const proto = Object.getPrototypeOf(field);
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
  const drag = async (fromCss: string, toCss: string) => {
    await selector(fromCss);
    await selector(toCss);
    const from = await centre(fromCss);
    const to = await centre(toCss);
    await cdp!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await cdp!.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
    for (let step = 1; step <= 10; step++) {
      await cdp!.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: from.x + ((to.x - from.x) * step) / 10, y: from.y + ((to.y - from.y) * step) / 10, button: 'left', buttons: 1,
      });
      await sleep(20);
    }
    await cdp!.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
  };

  await text(tab.name);
  await cdp.evaluate(`[...document.querySelectorAll('[data-testid="tab-strip"] [draggable]')].find(el => el.textContent.includes(${JSON.stringify(tab.name)})).click()`);
  await selector(`.react-flow__node[data-id="${starter.id}"]`);
  await canvasSettled(cdp);
  await cdp.evaluate('window.confirm = () => true');

  // The button opens the team form; a missing folder is refused and nothing is made
  await click('button[aria-label="New agent team"]');
  await selector('[aria-labelledby="team-dialog-title"]');
  await text('Teammates (3 of 8)');
  await setField('[aria-label="Team name"]', 'Docs crew');
  await setField('[aria-label="Team goal"]', 'Write a getting started guide');
  await setField('[aria-label="Project folder"]', path.join(root, 'missing'));
  await click('[aria-label="Remove teammate 3"]');
  await text('Teammates (2 of 8)');
  await setField('[aria-label="Teammate 2 name"]', 'Writer');
  await setField('[aria-label="Teammate 2 role"]', 'Writer: writes the guide');
  await click('[aria-label="Require plan approval"]');
  // Pick a team model and effort, and a different model for the first teammate
  await until('model list loaded', () => cdp!.evaluate(`!!document.querySelector('[aria-label="Team model"] option[value="test-model-a"]')`));
  await setField('[aria-label="Team model"]', 'test-model-a');
  await setField('[aria-label="Team reasoning effort"]', 'high');
  await setField('[aria-label="Teammate 1 model"]', 'test-model-b');
  await screenshot('team-dialog');
  await setField('[aria-label="Quality check command"]', 'true');
  await click('[aria-labelledby="team-dialog-title"] button[type="submit"]');
  await selector('[aria-labelledby="team-dialog-title"] [role="alert"]');
  assert.equal((await hubs()).length, 0, 'a refused team makes nothing');

  // A real folder makes the team on this tab, beside the existing session, and opens its panel
  await setField('[aria-label="Project folder"]', project);
  await click('[aria-labelledby="team-dialog-title"] button[type="submit"]');
  await until('dialog closed', () => cdp!.evaluate(`!document.querySelector('[aria-labelledby="team-dialog-title"]')`));
  await until('team saved', async () => (await hubs()).length === 1);
  const team = (await hubs())[0];
  assert.ok(team.is_team && team.require_plan);
  assert.equal(team.check_command, 'true');
  assert.equal(team.tab_id, tab.id, 'the team joins the current tab');
  assert.ok(team.position_x > 320, 'the team is placed clear of the existing session');
  assert.deepEqual(team.members.map((m) => m.name).sort(), ['Lead', 'Researcher', 'Writer']);
  await selector('[data-panel="hub"]');
  await text('Agent team · 2 working teammates');
  await selector(`.react-flow__node[data-id="${team.id}"] [data-hub-id]`);
  await text('Team · 2 working');
  for (const member of team.members) await selector(`.react-flow__node[data-id="${member.session_id}"]`);
  await selector(`.react-flow__node[data-id="${starter.id}"]`);
  await until('the lead got the goal', async () => wakesFor(team.lead_session_id!).length === 1);
  const researcher = team.members.find((m) => m.name === 'Researcher')!.session_id;
  const writer = team.members.find((m) => m.name === 'Writer')!.session_id;
  assert.equal(wakesFor(researcher).length + wakesFor(writer).length, 0, 'only the lead starts');
  const model = async (id: string) => {
    const session = (await api<Array<{ id: string; model: string | null; reasoning_effort: string | null }>>('/api/sessions')).find((s) => s.id === id)!;
    return [session.model, session.reasoning_effort];
  };
  assert.deepEqual(await model(team.lead_session_id!), ['test-model-a', 'high']);
  assert.deepEqual(await model(researcher), ['test-model-b', 'high']);
  assert.deepEqual(await model(writer), ['test-model-a', 'high']);

  // Each member's model and effort can be changed from the team panel
  await selector('[data-panel="hub"] [aria-label="Writer model"]');
  assert.equal(await cdp.evaluate(`document.querySelector('[data-panel="hub"] [aria-label="Writer model"]').value`), 'test-model-a');
  await setField('[data-panel="hub"] [aria-label="Writer model"]', 'test-model-b');
  await slow('writer model saved', async () => (await model(writer))[0] === 'test-model-b');
  await setField('[data-panel="hub"] [aria-label="Writer reasoning effort"]', '');
  await slow('writer effort cleared', async () => (await model(writer))[1] === null);
  await until('panel shows the new model', () => cdp!.evaluate(`document.querySelector('[data-panel="hub"] [aria-label="Writer model"]').value === 'test-model-b'`));
  await setField('[data-panel="hub"] [aria-label="Writer model"]', 'auto');
  await slow('writer on auto', async () => (await model(writer))[0] === 'auto');
  await screenshot('team-models');

  // A teammate's plan shows on the board; the user approves it from the panel
  const task = (await agent<{ task: { id: string } }>(`/api/agent/hubs/${team.id}/tasks`, tokenFor(team.lead_session_id!),
    { title: 'Collect facts', assignee: researcher })).task;
  await agent(`/api/agent/hubs/${team.id}/tasks/${task.id}/plan`, tokenFor(researcher), { plan: 'Read the README first.' });
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] [role="tab"]')].find(el => el.textContent.startsWith('Tasks')).click()`);
  await text('Plan waiting for review');
  await text('Read the README first.');
  await screenshot('team-plan');
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] button')].find(el => el.textContent.trim() === 'Approve plan').click()`);
  await until('plan approved', async () => (await hubs())[0].tasks[0].plan_status === 'approved');
  await text('Plan approved');

  // Ask one teammate to shut down, stop the other at once
  await click(`[data-panel="hub"] [aria-label="Ask Writer to shut down"]`);
  await until('writer asked', async () => (await hubs())[0].members.find((m) => m.session_id === writer)!.state === 'shutdown_requested');
  await text('asked to stop');
  await click(`[data-panel="hub"] [aria-label="Stop Researcher now"]`);
  await until('researcher stopped', async () => (await hubs())[0].members.find((m) => m.session_id === researcher)!.state === 'stopped');
  await until('task released', async () => (await hubs())[0].tasks[0].status === 'open');
  await text('Agent team · 1 working teammate');

  // Clean up stops everyone and saves a summary
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] button')].find(el => el.textContent.trim() === 'Clean up team').click()`);
  await until('closed with summary', async () => { const [item] = await hubs(); return item.status === 'closed' && !!item.summary_document_id; });
  assert.ok((await hubs())[0].members.every((m) => m.state === 'stopped'));
  await text('Open summary');
  await click('[data-panel="hub"] [aria-label="Delete team"]');
  await until('team deleted', async () => (await hubs()).length === 0);
  assert.ok(!/Couldn't create edge|Error/.test(browserLog), browserLog);
  console.log('PASS  agent team UI: form refuses bad folder, creates lead + teammates on the current tab with chosen models, only lead wakes, member model change, plan approval, shutdown request, stop now, clean up, delete');
}
main().catch(async (error) => {
  console.error(error);
  if (cdp && process.env.AI_SPACE_UI_SCREENSHOT_DIR) {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }).catch(() => ({ data: '' }));
    if (data) fs.writeFileSync(path.join(process.env.AI_SPACE_UI_SCREENSHOT_DIR, 'failure.png'), Buffer.from(data, 'base64'));
  }
  if (cdp) console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
  if (base) console.error('Hubs:', JSON.stringify(await hubs().catch((e) => String(e))));
  console.error(serverLog.slice(-4000));
  console.error(browserLog.slice(-4000));
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
