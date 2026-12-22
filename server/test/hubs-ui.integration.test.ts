import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, canvasSettled, sleep, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-hubs-ui-')));
const capability = 'hubs-ui-test-capability-00000000000000001';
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
const tab = createTab('Group chat demo');
const alpha = createSession('Alpha', 100, 100, tab.id);
const beta = createSession('Beta', 100, 420, tab.id);
closeDb();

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
  id: string; name: string; status: string; activity: string; summary_document_id: string | null;
  members: Array<{ session_id: string }>; posts: Array<{ author_session_id: string | null; kind: string; body: string }>;
  tasks: Array<{ title: string; areas: string[] }>; decisions: Array<{ text: string }>;
};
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
  // Members reply in the background only when the user allowed it.
  for (const session of [alpha, beta]) {
    await api(`/api/sessions/${session.id}`, { method: 'PATCH', body: JSON.stringify({ permission_mode: 'full_access', no_ask_user: 1 }) });
  }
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
  await cdp.evaluate(`[...document.querySelectorAll('span')].find(el => el.textContent === ${JSON.stringify(tab.name)}).click()`);
  await selector(`.react-flow__node[data-id="${beta.id}"]`);
  await cdp.evaluate('window.confirm = () => true');

  // Let the first zoom-to-fit finish so the new chat lands in view.
  await canvasSettled(cdp);

  // The button adds a group chat to this tab and opens its panel
  await click('button[aria-label="New group chat"]');
  await selector('[data-panel="hub"]');
  await until('hub saved', async () => (await hubs()).length === 1);
  const hub = (await hubs())[0];
  assert.equal(hub.name, 'Group chat 1');
  await selector(`.react-flow__node[data-id="${hub.id}"] [data-hub-id]`);
  await text('Drag a connection from a session to add it.');
  await until('the new chat is not hidden under its panel', () => cdp!.evaluate(`(() => {
    const handle = document.querySelector('.react-flow__node[data-id="${hub.id}"] .react-flow__handle-left').getBoundingClientRect();
    const panel = document.querySelector('[data-panel="hub"]').getBoundingClientRect();
    return handle.right < panel.left && handle.bottom < window.innerHeight - 10;
  })()`));

  // Connecting sessions makes them members, drawn as purple lines
  await drag(`.react-flow__node[data-id="${alpha.id}"] .react-flow__handle-right`, `.react-flow__node[data-id="${hub.id}"] .react-flow__handle-left`);
  await selector(`[aria-label="Alpha is in group chat ${hub.name}"]`);
  await drag(`.react-flow__node[data-id="${beta.id}"] .react-flow__handle-right`, `.react-flow__node[data-id="${hub.id}"] .react-flow__handle-left`);
  await selector(`[aria-label="Beta is in group chat ${hub.name}"]`);
  assert.deepEqual((await hubs())[0].members.map((member) => member.session_id).sort(), [alpha.id, beta.id].sort());
  assert.equal((await api<unknown[]>('/api/context-links')).length, 0, 'joining a group chat never shares context');
  await text('2 members');

  // The user writes to the group: both wake, both answer once, then it goes quiet
  await setField('[aria-label="Message the group"]', 'MSG_TEST_REPLY hello team');
  await until('send enabled', () => cdp!.evaluate(`!document.querySelector('[data-panel="hub"] button[type="submit"]').disabled`));
  await click('[data-panel="hub"] button[type="submit"]');
  await slow('both members answered in the chat', () => cdp!.evaluate(
    `[...document.querySelectorAll('[data-panel="hub"] [data-post-id]')].filter(el => el.innerText.includes('pong for')).length === 2`));
  await slow('the chat goes quiet', async () => (await hubs())[0].activity === 'quiet');
  await text('read and had nothing new');
  const quiet = (await hubs())[0];
  assert.equal(quiet.posts.filter((post) => post.kind === 'message' && post.author_session_id).length, 2, 'no endless loop');
  await until('node shows quiet', () => cdp!.evaluate(`document.querySelector('[data-hub-id="${hub.id}"]')?.innerText.includes('QUIET') || /quiet/i.test(document.querySelector('[data-hub-id="${hub.id}"]')?.innerText ?? '')`));

  await screenshot('group-chat');

  // Tasks and decisions from the panel
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] [role="tab"]')].find(el => el.textContent.startsWith('Tasks')).click()`);
  await setField('[aria-label="Task title"]', 'Write the parser');
  await setField('[aria-label="Task areas"]', 'src/parser, docs');
  await click('[data-panel="hub"] section[aria-label="Tasks"] button[type="submit"]');
  await selector('[data-panel="hub"] [data-task-id]');
  assert.deepEqual((await hubs())[0].tasks[0].areas, ['src/parser', 'docs']);
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] [role="tab"]')].find(el => el.textContent.startsWith('Decisions')).click()`);
  await setField('[aria-label="New decision"]', 'Use one shared parser');
  await click('[data-panel="hub"] section[aria-label="Decisions"] button[type="submit"]');
  await until('decision pinned', async () => (await hubs())[0].decisions[0]?.text === 'Use one shared parser');

  // Removing the member line takes the session out of the chat
  await cdp.evaluate(`document.querySelector('[data-panel="hub"] [aria-label="Remove Beta"]').click()`);
  await until('Beta removed', async () => (await hubs())[0].members.length === 1);
  await until('Beta line gone', () => cdp!.evaluate(`!document.querySelector('[aria-label="Beta is in group chat ${hub.name}"]')`));

  // Closing saves a summary document next to the chat
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="hub"] button')].find(el => el.textContent.trim() === 'Close').click()`);
  await until('closed with summary', async () => { const [item] = await hubs(); return item.status === 'closed' && !!item.summary_document_id; });
  const summaryId = (await hubs())[0].summary_document_id!;
  await selector(`.react-flow__node[data-id="${summaryId}"]`);
  await text('Open summary');

  // Deleting the chat removes the node and its lines
  await click('[data-panel="hub"] [aria-label="Delete group chat"]');
  await until('hub deleted', async () => (await hubs()).length === 0);
  await until('node gone', () => cdp!.evaluate(`!document.querySelector('.react-flow__node[data-id="${hub.id}"]')`));
  assert.ok(!/Couldn't create edge|Error/.test(browserLog), browserLog);
  console.log('PASS  group chat UI: create, connect members, user post wakes both, replies then quiet, tasks, decisions, remove member, close with summary, delete');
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
