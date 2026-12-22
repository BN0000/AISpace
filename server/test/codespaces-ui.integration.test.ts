import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, canvasSettled, startBrowser, stop, until } from './browser-helpers';

// Browser check: add a codespace from the Machines panel, run a team there, see it on the cards and the team panel, stop it.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-codespaces-ui-')));
const capability = 'codespaces-ui-test-capability-00000000001';
const bin = path.join(root, 'bin');
const ghDir = path.join(root, 'gh');
const csRoot = path.join(root, 'codespace');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
for (const dir of [path.join(root, 'home', '.copilot'), bin, ghDir, path.join(csRoot, 'workspaces', 'demo-repo'), path.join(csRoot, 'home')]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(bin, 'copilot'), '#!/bin/sh\nexit 9\n');
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(path.join(ghDir, 'calls.jsonl'), '');
fs.writeFileSync(path.join(ghDir, 'list.json'), JSON.stringify([
  { name: 'demo-space-abc123', displayName: 'Demo space', repository: 'octo/demo-repo', state: 'Shutdown', gitStatus: { ref: 'main' }, machineName: 'basicLinux32gb' },
]));
const { GH_TOKEN: _token, ...parentEnv } = process.env;
const env = {
  ...parentEnv, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_GATEWAY_PORT: '0',
  CLI_MANAGER_DATA_DIR: path.join(root, 'data'),
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_DEVTUNNEL: path.join(root, 'no-devtunnel'),
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'home', '.copilot', 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  AI_SPACE_GH: path.join(__dirname, 'fixtures/fake-gh.cjs'),
  FAKE_GH_DIR: ghDir,
  FAKE_CS_ROOT: csRoot,
  FAKE_CS_COPILOT: path.join(__dirname, 'fixtures/codespace-copilot.cjs'),
  REMOTE_TEST_LOG: path.join(root, 'remote.log'),
};
Object.assign(process.env, env);
const { closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createTab } = require('../src/projects/tabs');
const tab = createTab('Cloud demo');
const starter = createSession({ name: 'Starter', posX: 100, posY: 100, tabId: tab.id, permissionMode: 'workspace_tools' });
closeDb();

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let base = '';
async function api<T>(url: string): Promise<T> {
  const response = await fetch(`${base}${url}`, { headers: { 'X-CLI-Manager-Capability': capability } });
  assert.ok(response.ok, `GET ${url}: ${response.status}`);
  return response.json() as Promise<T>;
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the codespaces browser integration check');
  server = spawn(process.execPath, ['dist/index.js'], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${serverLog}`)), 10000);
    const read = (chunk: Buffer) => {
      serverLog += String(chunk);
      const match = serverLog.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match && /\[gateway\] Remote machine gateway/.test(serverLog)) { clearTimeout(timer); resolve(match[1]); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exit ${code}: ${serverLog}`)); });
  });
  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, () => {}));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  const text = (value: string) => until(value, () => cdp!.evaluate(`document.body?.innerText.includes(${JSON.stringify(value)}) ?? false`));
  const selector = (value: string) => until(value, () => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(value)})`));
  const click = async (value: string) => {
    await selector(value);
    await cdp!.evaluate(`document.querySelector(${JSON.stringify(value)}).click()`);
  };
  const clickText = async (tag: string, value: string) => {
    await until(value, () => cdp!.evaluate(`[...document.querySelectorAll(${JSON.stringify(tag)})].some(el => el.textContent.trim() === ${JSON.stringify(value)})`));
    await cdp!.evaluate(`[...document.querySelectorAll(${JSON.stringify(tag)})].find(el => el.textContent.trim() === ${JSON.stringify(value)}).click()`);
  };
  const setField = (css: string, value: string) => cdp!.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(css)});
    const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
  const innerText = (css: string) => cdp!.evaluate(`document.querySelector(${JSON.stringify(css)})?.innerText ?? ''`) as Promise<string>;
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    await new Promise((r) => setTimeout(r, 400));
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };

  await text(tab.name);
  await cdp.evaluate(`[...document.querySelectorAll('[data-testid="tab-strip"] [draggable]')].find(el => el.textContent.includes(${JSON.stringify(tab.name)})).click()`);
  await selector(`.react-flow__node[data-id="${starter.id}"]`);
  await canvasSettled(cdp);
  await cdp.evaluate('window.confirm = () => true; true');

  // Machines panel: list the user's codespaces and add one; it connects and shows its state
  await click('button[aria-label="Machines"]');
  await selector('[data-panel="machines"] [aria-label="GitHub Codespaces"]');
  await clickText('button', 'Add a codespace');
  await selector('[aria-label="Codespace demo-space-abc123"]');
  assert.match(await innerText('[aria-label="Codespace demo-space-abc123"]'), /Demo space/);
  await screenshot('codespaces-picker');
  await click('[aria-label="Use codespace demo-space-abc123"]');
  await until('picker marks it added', async () => /Added/.test(await innerText('[aria-label="Codespace demo-space-abc123"]')));
  await selector('[data-panel="machines"] [data-codespace="demo-space-abc123"][data-codespace-link="online"]');
  await text('Connected');
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Open codespace demo-space-abc123 in the browser"]').href`), 'https://demo-space-abc123.github.dev/');
  await screenshot('codespaces-machine');
  const machineId = (await api<{ machines: Array<{ id: string }> }>('/api/machines')).machines[0].id;

  // Team form: pick the codespace; the folder defaults to its repo
  await click('button[aria-label="New agent team"]');
  await selector('[aria-labelledby="team-dialog-title"]');
  await until('codespace offered', () => cdp!.evaluate(`!!document.querySelector('[aria-label="Team runs on"] option[value="${machineId}"]')`));
  assert.match(await cdp.evaluate(`document.querySelector('[aria-label="Team runs on"] option[value="${machineId}"]').textContent`) as string, /codespace, octo\/demo-repo/);
  await setField('[aria-label="Team runs on"]', machineId);
  await until('folder hint', () => cdp!.evaluate(`document.querySelector('[aria-label="Project folder"]').placeholder === '/workspaces/demo-repo'`));
  await text('Project folder on the codespace');
  await setField('[aria-label="Team name"]', 'Cloud crew');
  await setField('[aria-label="Team goal"]', 'Fix the docs typo');
  while (await cdp.evaluate(`!!document.querySelector('[aria-label="Remove teammate 2"]')`)) await click('[aria-label="Remove teammate 2"]');
  await screenshot('codespaces-team-form');
  await click('[aria-labelledby="team-dialog-title"] button[type="submit"]');
  await until('dialog closed', () => cdp!.evaluate(`!document.querySelector('[aria-labelledby="team-dialog-title"]')`));
  type Team = { is_team: boolean; lead_session_id: string; members: Array<{ session_id: string }> };
  let team: Team | undefined;
  await until('team saved', async () => !!(team = (await api<Team[]>('/api/hubs')).find((h) => h.is_team)));
  if (!team) throw new Error('team missing');
  const sessions = await api<Array<{ id: string; machine_id: string | null }>>('/api/sessions');
  for (const member of team!.members) assert.equal(sessions.find((s) => s.id === member.session_id)?.machine_id, machineId);

  // Cards carry a Codespace flag; the team panel shows where it works, with its controls
  const leadFlag = `.react-flow__node[data-id="${team.lead_session_id}"] [data-codespace-flag]`;
  await selector(leadFlag);
  assert.match(await innerText(leadFlag), /Codespace[\s\S]*demo-repo/i);
  await selector('[data-panel="hub"] [aria-label="Team codespace"]');
  assert.match(await innerText('[data-panel="hub"] [aria-label="Team codespace"]'), /Works in codespace octo\/demo-repo · main[\s\S]*Connected/);
  await until('lead ran in the codespace', async () => fs.existsSync(env.REMOTE_TEST_LOG) && fs.readFileSync(env.REMOTE_TEST_LOG, 'utf8').includes(team.lead_session_id));
  await screenshot('codespaces-team');

  // Stop from the team panel: the link closes and GitHub is asked to stop it
  await click('[data-panel="hub"] [aria-label="Team codespace"] [aria-label="Stop codespace"]');
  await selector('[data-panel="hub"] [aria-label="Team codespace"] [data-codespace-link="off"]');
  await until('stopped text', async () => /Stopped · starts when work arrives/.test(await innerText('[data-panel="hub"] [aria-label="Team codespace"]')));
  assert.match(await innerText(leadFlag), /asleep/i);
  assert.ok(fs.readFileSync(path.join(ghDir, 'calls.jsonl'), 'utf8').includes('"stop","-c","demo-space-abc123"'));
  await screenshot('codespaces-stopped');
  console.log('PASS  codespaces UI: picker lists and adds a codespace, it connects, team form runs on it with the repo folder, card flag, team panel status, stop');
}
main().catch(async (error) => {
  console.error(error);
  if (cdp) console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
  console.error(serverLog.slice(-5000));
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
