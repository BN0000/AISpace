import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, canvasSettled, sleep, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-team-instructions-ui-')));
const capability = 'team-instructions-ui-capability-000000001';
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
  members: Array<{ session_id: string; name: string; role: string; instructions: string; state: string }>;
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
  const value = (css: string) => cdp!.evaluate(`document.querySelector(${JSON.stringify(css)}).value`) as Promise<string>;
  const agents = () => api<Array<{ id: string; name: string; description: string | null; persona: string | null }>>('/api/agents');
  const docsPro = await api<{ id: string }>('/api/agents', {
    method: 'POST', body: JSON.stringify({ name: 'Docs pro', description: 'Docs writer: writes guides', persona: 'Write short sentences.', focus: 'Beginners' }),
  });
  const docsInstructions = 'Write short sentences.\n\nFocus:\nBeginners';

  // The new-team form fills a teammate from an Agents library template and takes private instructions
  await click('button[aria-label="New agent team"]');
  await selector('[aria-labelledby="team-dialog-title"]');
  await setField('[aria-label="Team name"]', 'Guide crew');
  await setField('[aria-label="Team goal"]', 'Write a guide');
  await setField('[aria-label="Project folder"]', project);
  await until('library agent offered', () => cdp!.evaluate(`!!document.querySelector('[aria-label="Teammate 1 template"] option[value="agent:${docsPro.id}"]')`));
  await setField('[aria-label="Teammate 1 template"]', `agent:${docsPro.id}`);
  assert.deepEqual([await value('[aria-label="Teammate 1 name"]'), await value('[aria-label="Teammate 1 role"]'), await value('[aria-label="Teammate 1 instructions"]')],
    ['Docs pro', 'Docs writer: writes guides', docsInstructions]);
  await setField('[aria-label="Teammate 2 instructions"]', 'Never edit files.');
  await setField('[aria-label="Lead instructions"]', 'Keep tasks small.');
  await click('[aria-label="Remove teammate 3"]');
  await screenshot('team-dialog-instructions');
  await click('[aria-labelledby="team-dialog-title"] button[type="submit"]');
  await until('team saved', async () => (await hubs()).length === 1);
  let team = (await hubs())[0];
  assert.deepEqual(team.members.map((m) => [m.name, m.instructions]),
    [['Lead', 'Keep tasks small.'], ['Docs pro', docsInstructions], ['Implementer', 'Never edit files.']]);
  await selector('[data-panel="hub"]');
  await text('Agent team · 2 working teammates');
  await until('instructions marker', () => cdp!.evaluate(`[...document.querySelectorAll('[data-panel="hub"] [data-member-id]')].filter(li => li.innerText.includes('· instructions')).length === 3`));

  // The team panel adds a new teammate from a quick role, with its own instructions and model, and saves it as a template
  await click('[data-panel="hub"] button[title^="Start a new teammate"]');
  await selector('[data-panel="hub"] form[aria-label="Add teammate"]');
  await setField('[data-panel="hub"] form[aria-label="Add teammate"] [aria-label="Template"]', 'preset:3');
  assert.equal(await value('[data-panel="hub"] [aria-label="Teammate name"]'), 'Tester');
  await setField('[data-panel="hub"] [aria-label="Teammate name"]', 'Checker');
  await setField('[data-panel="hub"] form[aria-label="Add teammate"] [aria-label="Instructions"]', 'Run npm test first.');
  await until('models loaded', () => cdp!.evaluate(`!!document.querySelector('[data-panel="hub"] [aria-label="Teammate model"] option[value="test-model-b"]')`));
  await setField('[data-panel="hub"] [aria-label="Teammate model"]', 'test-model-b');
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] form[aria-label="Add teammate"] button')].find(b => b.textContent.includes('Save as template')).click()`);
  await until('template saved', async () => (await agents()).some((a) => a.name === 'Checker' && a.persona === 'Run npm test first.' && (a.description ?? '').startsWith('Tester:')));
  await text('Saved as template');
  await screenshot('team-add-teammate');
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] form[aria-label="Add teammate"] button')].find(b => b.textContent.trim() === 'Add teammate').click()`);
  await until('teammate added', async () => (await hubs())[0].members.length === 4);
  team = (await hubs())[0];
  const checker = team.members.find((m) => m.name === 'Checker')!;
  assert.deepEqual([checker.role.split(':')[0], checker.instructions], ['Tester', 'Run npm test first.']);
  const sessions = await api<Array<{ id: string; model: string | null; tab_id: string }>>('/api/sessions');
  const checkerSession = sessions.find((s) => s.id === checker.session_id)!;
  assert.equal(checkerSession.model, 'test-model-b');
  assert.equal(checkerSession.tab_id, tab.id);
  await until('form closed', () => cdp!.evaluate(`!document.querySelector('[data-panel="hub"] form[aria-label="Add teammate"]')`));
  await selector(`.react-flow__node[data-id="${checker.session_id}"]`);
  await text('Agent team · 3 working teammates');
  // The saved template is offered at once
  await click('[data-panel="hub"] button[title^="Start a new teammate"]');
  await until('saved template offered', () => cdp!.evaluate(`[...document.querySelectorAll('[data-panel="hub"] form[aria-label="Add teammate"] [aria-label="Template"] option')].some(o => o.textContent === 'Checker')`));
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] form[aria-label="Add teammate"] button')].find(b => b.textContent.trim() === 'Cancel').click()`);

  // Edit a member's role and instructions
  const implementer = team.members.find((m) => m.name === 'Implementer')!;
  await click('[data-panel="hub"] [aria-label="Edit Implementer"]');
  await selector('[data-panel="hub"] form[aria-label="Edit member"]');
  assert.equal(await value('[data-panel="hub"] form[aria-label="Edit member"] [aria-label="Instructions"]'), 'Never edit files.');
  await setField('[data-panel="hub"] form[aria-label="Edit member"] [aria-label="Role"]', 'Builder: makes small changes');
  await setField('[data-panel="hub"] form[aria-label="Edit member"] [aria-label="Instructions"]', 'Small commits only.');
  await screenshot('team-edit-member');
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] form[aria-label="Edit member"] button')].find(b => b.textContent.trim() === 'Save').click()`);
  await until('member edited', async () => {
    const member = (await hubs())[0].members.find((m) => m.session_id === implementer.session_id)!;
    return member.role === 'Builder: makes small changes' && member.instructions === 'Small commits only.';
  });
  await until('edit form closed', () => cdp!.evaluate(`!document.querySelector('[data-panel="hub"] form[aria-label="Edit member"]')`));
  await text('The user updated what "Implementer" does');
  assert.ok(!/Couldn't create edge|Error/.test(browserLog), browserLog);
  console.log('PASS  team member instructions UI: library template fills a teammate, private instructions at creation, add teammate from panel with model, save as template, edit role and instructions');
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
