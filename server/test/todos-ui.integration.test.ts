import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-todos-ui-')));
const capability = 'todos-ui-test-capability-000000000000001';
const bin = path.join(root, 'bin');
const terminalLog = path.join(root, 'terminals.log');
const windowCounter = path.join(root, 'window-id');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(root, 'home', '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
// Stand-in for Terminal.app: record the script; each new window gets its own id.
fs.writeFileSync(path.join(bin, 'osascript'), [
  '#!/bin/sh',
  `printf '%s\\n---\\n' "$*" >> ${JSON.stringify(terminalLog)}`,
  'case "$*" in',
  `  *"do script"*) n=$(( $(cat ${JSON.stringify(windowCounter)} 2>/dev/null || echo 4000) + 1 )); echo $n > ${JSON.stringify(windowCounter)}; echo $n ;;`,
  '  *) echo 4242 ;;',
  'esac',
  '',
].join('\n'));
fs.chmodSync(path.join(bin, 'osascript'), 0o755);
fs.writeFileSync(terminalLog, '');
const env = {
  ...process.env, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_SCHEDULED_AGENTS_DIR: path.join(root, 'agents'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'home', '.copilot', 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  MESSAGING_TEST_LAUNCH_LOG: path.join(root, 'wakes.jsonl'),
  MESSAGING_TEST_BASE_FILE: path.join(root, 'base-url'),
};

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
let base = '';
type Todo = { id: string; title: string; status: string; done: boolean; outcome: string | null; resultSessionId: string | null; dueAt: string | null };

async function api<T>(url: string, method = 'GET', body?: unknown, token?: string): Promise<T> {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(token ? { 'X-CLI-Manager-Token': token } : { 'X-CLI-Manager-Capability': capability }),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.ok(response.ok, `${method} ${url}: ${response.status} ${response.ok ? '' : await response.text()}`);
  return response.json() as Promise<T>;
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the to-do browser integration check');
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
  fs.writeFileSync(env.MESSAGING_TEST_BASE_FILE, base);

  const tab = await api<{ id: string }>('/api/tabs', 'POST', { name: 'Todo project' });
  const builder = await api<{ id: string }>('/api/sessions', 'POST',
    { name: 'Builder', tabId: tab.id, permission_mode: 'full_access', no_ask_user: 1 });

  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  const has = (css: string) => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(css)})`) as Promise<boolean>;
  const panelText = (value: string) => until(`panel shows ${value}`, () => cdp!.evaluate(
    `document.querySelector('[data-panel="todos"]')?.textContent.includes(${JSON.stringify(value)}) ?? false`));
  const click = async (css: string) => {
    await until(`click ${css}`, () => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(css)}) && !document.querySelector(${JSON.stringify(css)}).disabled`));
    await cdp!.evaluate(`document.querySelector(${JSON.stringify(css)}).click()`);
  };
  const clickButton = async (label: string) => {
    const find = `[...document.querySelectorAll('[data-panel="todos"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`;
    await until(`button ${label}`, () => cdp!.evaluate(`!!${find}`));
    await cdp!.evaluate(`${find}.click()`);
  };
  const type = (css: string, value: string) => cdp!.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(css)});
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  })()`);
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const todos = async () => (await api<{ todos: Todo[] }>('/api/todos')).todos;

  // The list is open when AI Space loads; add a reminder for tomorrow morning.
  await until('to-do panel open on load', () => has('[data-panel="todos"]'));
  assert.ok(await has('button[aria-label="To-do list"]'), 'no badge while the list is empty');
  await panelText('Nothing here yet');
  await clickButton('Add a to-do');
  await type('[aria-label="To-do title"]', 'Check the PR comments');
  await clickButton('Tomorrow 9:00');
  await panelText('Due Tomorrow 9:00');
  await clickButton('Add to-do');
  await panelText('Coming up · 1');
  const [reminder] = await todos();
  assert.equal(reminder.title, 'Check the PR comments');
  const due = new Date(reminder.dueAt!);
  assert.equal(due.getHours(), 9);
  assert.equal(due.getDate(), new Date(Date.now() + 86_400_000).getDate());
  await until('open count badge', () => has('button[aria-label="To-do list, 1 open"]'));

  // In progress is its own status and group, and can be undone.
  await click(`button[aria-label='Start "Check the PR comments"']`);
  await panelText('In progress · 1');
  assert.equal((await todos())[0].status, 'in_progress');
  await screenshot('todo-in-progress');
  await click(`button[aria-label='Stop "Check the PR comments"']`);
  await panelText('Coming up · 1');
  assert.equal((await todos())[0].status, 'open');

  // From in progress, one click marks it done; Undo puts it back in progress, and Reopen brings back a done one.
  await click(`button[aria-label='Start "Check the PR comments"']`);
  await panelText('In progress · 1');
  await click(`button[aria-label='Done: "Check the PR comments"']`);
  await panelText('Done: Check the PR comments');
  assert.equal((await todos())[0].status, 'done');
  await clickButton('Undo');
  await panelText('In progress · 1');
  assert.equal((await todos())[0].status, 'in_progress');
  await click(`button[aria-label='Done: "Check the PR comments"']`);
  await panelText('Show done (1)');
  await clickButton('Show done (1)');
  await click(`button[aria-label='Reopen "Check the PR comments"']`);
  await panelText('Coming up · 1');
  assert.equal((await todos())[0].status, 'open');

  // A prompt for a new session; "Do it now" starts it and opens its terminal.
  await clickButton('Add a to-do');
  await cdp.evaluate(`[...document.querySelectorAll('[data-panel="todos"] label')].find((l) => l.textContent.includes('Start a session with a prompt')).querySelector('input').click()`);
  await until('prompt fields', () => has('[aria-label="Project tab"]'));
  await type('[aria-label="Project tab"]', tab.id);
  await type('[aria-label="Prompt"]', 'TODO_UI summarize the open bugs');
  await screenshot('todo-add-prompt');
  await clickButton('Add to-do');
  await panelText('Anytime · 1');
  const starter = (await todos()).find((todo) => todo.title === 'TODO_UI summarize the open bugs')!;
  await click(`button[aria-label='Do "TODO_UI summarize the open bugs" now']`);
  await panelText('Needs you · 1');
  await panelText('Started a new session');
  const started = (await todos()).find((todo) => todo.id === starter.id)!;
  assert.equal(started.outcome, 'opened');
  await click(`[data-todo-id="${starter.id}"] button[aria-label^="Open session"]`);
  await until('new session on the canvas', () => has(`.react-flow__node[data-id="${started.resultSessionId}"]`));
  // Opening the session shows its context; the list is one click away.
  await click('button[aria-label^="To-do list"]');
  await until('to-do panel again', () => has('[data-panel="todos"]'));
  assert.match(fs.readFileSync(terminalLog, 'utf8'), /-i 'TODO_UI summarize the open bugs'/);
  await until('toolbar badge', () => has('button[aria-label="To-do list, 2 open, 1 need you"]'));
  await until('toast', () => cdp!.evaluate(`document.body.innerText.includes('To-do: TODO_UI summarize the open bugs')`));
  await screenshot('todo-needs-you');

  // A session adds one for itself; it shows up live with who added it.
  const token = fs.readFileSync(path.join(root, 'workspaces', builder.id, 'AGENTS.md'), 'utf8').match(/- Access token: `([^`]+)`/)![1];
  await api('/api/agent/todos', 'POST', { prompt: 'Re-run the flaky test' }, token);
  await panelText('Added by Builder');

  // Ticking it off moves it to Done and clears the badge.
  await click(`input[aria-label='Mark "TODO_UI summarize the open bugs" done']`);
  await until('badge back to open count', () => has('button[aria-label="To-do list, 2 open"]'));
  await panelText('Show done (1)');
  assert.equal((await todos()).find((todo) => todo.id === starter.id)!.done, true);
  await screenshot('todo-list');
  console.log('PASS  to-do UI: add reminder for tomorrow, prompt to-do starts a session with its terminal, session-added to-do shows live, in progress toggles, done/undo/reopen, badge counts open to-dos, tick off clears need-you');
}

main().catch(async (error) => {
  console.error(error);
  if (cdp) console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
  console.error(serverLog);
  console.error(browserLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
