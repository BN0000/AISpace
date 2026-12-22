import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-machines-ui-')));
const capability = 'machines-ui-test-capability-0000000000001';
const bin = path.join(root, 'bin');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(root, 'home', '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/remote-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
// A signed-in Dev Tunnels CLI that never touches the network.
fs.writeFileSync(path.join(bin, 'devtunnel'), `#!/bin/sh
case "$1" in
  --version) echo "Tunnel CLI version: 9.9.9" ;;
  user) echo '{"status":"Logged in as tester","username":"tester@example.com"}' ;;
  *) echo "unexpected devtunnel call: $*" >&2; exit 1 ;;
esac
`);
fs.chmodSync(path.join(bin, 'devtunnel'), 0o755);
const env = {
  ...process.env, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_GATEWAY_PORT: '0',
  CLI_MANAGER_DATA_DIR: path.join(root, 'data'),
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'home', '.copilot', 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  REMOTE_TEST_LOG: path.join(root, 'remote.log'),
  AI_SPACE_RUNNER_TERMINAL: 'background',
};
Object.assign(process.env, env);
const { closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createTab } = require('../src/projects/tabs');
const tab = createTab('Machines demo');
const alpha = createSession({ name: 'Alpha', posX: 100, posY: 100, tabId: tab.id, permissionMode: 'workspace_tools' });
closeDb();

let server: ChildProcess | undefined;
let runner: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let runnerLog = '';
let base = '';
async function api<T>(url: string): Promise<T> {
  const response = await fetch(`${base}${url}`, { headers: { 'X-CLI-Manager-Capability': capability } });
  assert.ok(response.ok, `GET ${url}: ${response.status}`);
  return response.json() as Promise<T>;
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the machines browser integration check');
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
  const clickText = (tag: string, value: string) => cdp!.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(tag)})].find(el => el.textContent.trim() === ${JSON.stringify(value)}).click()`);
  const setField = (css: string, value: string) => cdp!.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(css)});
    const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };
  await cdp.evaluate('window.confirm = () => true; true');

  await text(tab.name);
  await cdp.evaluate(`[...document.querySelectorAll('span')].find(el => el.textContent === ${JSON.stringify(tab.name)}).click()`);
  await selector(`.react-flow__node[data-id="${alpha.id}"]`);
  assert.equal(await cdp.evaluate(`!!document.querySelector('[aria-label^="Runs on"]')`), false, 'local sessions show no machine badge');

  // Open the Machines panel: signed in, remote access off
  await click('button[aria-label="Machines"]');
  await selector('[data-panel="machines"]');
  await text('Signed in as tester@example.com');
  await text('No machines yet');
  assert.equal(await cdp.evaluate(`document.querySelector('[data-panel="machines"] input[type="checkbox"]').checked`), false);

  // Add a machine and run the shown command
  await setField('[aria-label="New machine name"]', 'Windows box');
  await clickText('button', 'Add machine');
  await text('Connect “Windows box”');
  await text('only works on this computer');
  assert.match(await cdp.evaluate(`document.querySelector('[data-panel="machines"] pre').textContent`) as string, /Invoke-WebRequest/);
  await clickText('button', 'Mac / Linux');
  const command = await cdp.evaluate(`document.querySelector('[data-panel="machines"] pre').textContent`) as string;
  assert.match(command, /^mkdir -p ~\/\.ai-space-runner && curl /);
  await text('Offline · last seen never');
  await screenshot('machines-pairing');
  runner = spawn('/bin/sh', ['-c', command], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  runner.stdout!.on('data', (chunk) => { runnerLog += chunk; });
  runner.stderr!.on('data', (chunk) => { runnerLog += chunk; });
  await clickText('button', 'Done');
  await until('machine shows online with its OS', () => cdp!.evaluate(
    `/Online · macOS/.test(document.querySelector('[aria-label="Machine Windows box"]')?.innerText ?? '')`));
  await text('Machines (1/1)');

  // Place the session on the machine from its settings
  await cdp.evaluate(`document.querySelector('.react-flow__node[data-id="${alpha.id}"] [title="Double-click to rename"]').click()`);
  await selector('[data-panel="session-context"] [aria-label="Runs on"]');
  const machines = await api<{ machines: Array<{ id: string }> }>('/api/machines');
  await setField('[aria-label="Runs on"]', machines.machines[0].id);
  await selector('[aria-label="Runs on Windows box, online"]');
  assert.match(await cdp.evaluate(`document.querySelector('.react-flow__node[data-id="${alpha.id}"] [data-remote-flag]').innerText`), /Remote[\s\S]*Windows box[\s\S]*online/i, 'the card carries a clear Remote flag');
  const placed = (await api<Array<{ id: string; machine_id: string | null }>>('/api/sessions')).find((s) => s.id === alpha.id);
  assert.equal(placed?.machine_id, machines.machines[0].id);
  await text('start this session on that machine');
  await screenshot('machines-session');

  // Create a session on the machine from the New Session dialog: it opens a Copilot terminal there, with an optional first prompt
  const launches = () => (fs.existsSync(env.REMOTE_TEST_LOG) ? fs.readFileSync(env.REMOTE_TEST_LOG, 'utf8') : '')
    .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { args: string[]; cwd: string; interactive: boolean; whoami?: { session_id?: string } });
  const launched = async (label: string, pick: (all: ReturnType<typeof launches>) => ReturnType<typeof launches>[number] | undefined) => {
    await until(label, async () => !!pick(launches()));
    return pick(launches())!;
  };
  const prompt = '[role="dialog"] [aria-label="First prompt"]';
  await clickText('button', 'New Session');
  await selector('[role="dialog"] [aria-label="Runs on"]');
  assert.equal(await cdp.evaluate(`!!document.querySelector(${JSON.stringify(prompt)})`), false);
  await setField('[role="dialog"] input', 'Windows worker');
  await setField('[role="dialog"] [aria-label="Runs on"]', machines.machines[0].id);
  await selector(prompt);
  assert.ok(await cdp.evaluate(`document.querySelector('input[name="permission-level"][value="ask"]').disabled`), 'confirm-each-action is unavailable remotely');
  assert.ok(await cdp.evaluate(`document.querySelector('input[name="permission-level"][value="workspace_tools"]').checked`), 'switches to workspace access');
  await setField(prompt, 'REMOTE_FIRST_PROMPT list the installed tools');
  await text('Create and open terminal');
  await text('Copilot opens in a terminal window on that machine');
  // Let the card color transitions finish before the screenshot.
  await new Promise((r) => setTimeout(r, 500));
  await screenshot('machines-create-session');
  // If the terminal cannot open, the session stays created and settings lock; retry only opens the terminal
  await setField(prompt, 'x'.repeat(16_001));
  await clickText('button', 'Create and open terminal');
  await text('Open terminal there');
  await text('its terminal did not open there');
  assert.ok(await cdp.evaluate(`[...document.querySelectorAll('[role="dialog"] input, [role="dialog"] select')].every((el) => el.matches(':disabled'))`), 'settings lock once the session exists');
  assert.equal((await api<Array<{ name: string }>>('/api/sessions')).filter((s) => s.name === 'Windows worker').length, 1);
  await setField(prompt, 'REMOTE_FIRST_PROMPT list the installed tools');
  await clickText('button', 'Open terminal there');
  await until('dialog closed', () => cdp!.evaluate(`!document.querySelector('[role="dialog"]')`));
  let worker: { id: string; name: string; machine_id: string | null; permission_mode: string; copilot_session_id: string | null } | undefined;
  await until('remote worker created', async () => {
    worker = (await api<Array<NonNullable<typeof worker>>>('/api/sessions')).find((s) => s.name === 'Windows worker');
    return !!worker;
  });
  if (!worker) throw new Error('worker missing');
  assert.equal((await api<Array<{ name: string }>>('/api/sessions')).filter((s) => s.name === 'Windows worker').length, 1, 'the retry did not create a second session');
  assert.equal(worker.machine_id, machines.machines[0].id);
  assert.equal(worker.permission_mode, 'workspace_tools');
  const terminal = await launched('Copilot terminal opened on the machine', (all) =>
    all.find((launch) => launch.interactive && launch.whoami?.session_id === worker!.id));
  assert.deepEqual(terminal.args.slice(terminal.args.indexOf('-i'), terminal.args.indexOf('-i') + 2), ['-i', 'REMOTE_FIRST_PROMPT list the installed tools']);
  assert.ok(worker.copilot_session_id && terminal.args.includes(`--session-id=${worker.copilot_session_id}`));
  await selector(`.react-flow__node[data-id="${worker.id}"] [aria-label="Runs on Windows box, online"]`);
  await selector(`.react-flow__node[data-id="${worker.id}"] [data-remote-terminal]`);
  await screenshot('machines-terminal-open');
  // Closing the window there clears the badge; the card's terminal button opens the same chat again, without a prompt
  fs.writeFileSync(path.join(terminal.cwd, 'CLOSE_TERMINAL'), '');
  await until('terminal badge cleared', () => cdp!.evaluate(`!document.querySelector('.react-flow__node[data-id="${worker!.id}"] [data-remote-terminal]')`));
  assert.equal(await cdp.evaluate(`!!document.querySelector('.react-flow__node[data-id="${worker.id}"] [aria-label*="Copilot CLI"]')`), false);
  const before = launches().length;
  await click(`.react-flow__node[data-id="${worker.id}"] [aria-label="Open in a Copilot terminal on Windows box"]`);
  const reopened = await launched('terminal reopened', (all) => all.slice(before).find((launch) => launch.interactive));
  assert.ok(reopened.args.includes(`--session-id=${worker.copilot_session_id}`), 'reopens the same conversation');
  assert.ok(!reopened.args.includes('-i'), 'no prompt when reopened from the card');
  await selector(`.react-flow__node[data-id="${worker.id}"] [data-remote-terminal]`);
  // While open, the same button closes the window there from AI Space
  await click(`.react-flow__node[data-id="${worker.id}"] [aria-label="Close its Copilot terminal on Windows box"]`);
  await until('terminal closed again', () => cdp!.evaluate(`!document.querySelector('.react-flow__node[data-id="${worker!.id}"] [data-remote-terminal]')`));

  // Removing the machine moves the session home and stops the runner
  await click('[aria-label="Runs on Windows box, online"]');
  await selector('[data-panel="machines"]');
  await click('[aria-label="Remove Windows box"]');
  await text('No machines yet');
  await until('badge removed', () => cdp!.evaluate(`!document.querySelector('[aria-label^="Runs on"]')`));
  assert.equal((await api<Array<{ id: string; machine_id: string | null }>>('/api/sessions')).find((s) => s.id === alpha.id)?.machine_id, null);
  const exit = await new Promise<number | null>((resolve) => {
    if (runner!.exitCode !== null) resolve(runner!.exitCode);
    runner!.once('exit', resolve);
    setTimeout(() => resolve(-1), 15000);
  });
  assert.equal(exit, 2, `runner stops once removed: ${runnerLog}`);
  console.log('PASS  machines UI: panel, sign-in state, add machine, pairing command works as shown, online state, Runs on picker, card badge, create on a machine and open its Copilot terminal with a first prompt, reopen from the card, remove');
}
main().catch(async (error) => {
  console.error(error);
  if (cdp) console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
  console.error(serverLog);
  console.error(runnerLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(runner);
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
