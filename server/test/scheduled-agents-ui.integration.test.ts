import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-scheduled-ui-')));
const capability = 'scheduled-ui-test-capability-00000000001';
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const terminalLog = path.join(root, 'terminals.log');
const agentDir = path.join(root, 'agent-folder');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(root, 'home', '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.mkdirSync(agentDir);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
// Stand-in for Terminal.app: record the launch script and report a window id.
fs.writeFileSync(path.join(bin, 'osascript'), `#!/bin/sh\nprintf '%s\\n---\\n' "$2" >> ${JSON.stringify(terminalLog)}\necho 4242\n`);
fs.chmodSync(path.join(bin, 'osascript'), 0o755);
fs.writeFileSync(launchLog, '');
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
  MESSAGING_TEST_LAUNCH_LOG: launchLog,
  MESSAGING_TEST_BASE_FILE: path.join(root, 'base-url'),
};

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
let base = '';
type Run = { id: string; status: string; copilotSessionId: string | null; followUp?: string | null; parentRunId?: string | null };

async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: { 'X-CLI-Manager-Capability': capability, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.ok(response.ok, `${method} ${url}: ${response.status} ${response.ok ? '' : await response.text()}`);
  return response.json() as Promise<T>;
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the scheduled agents browser integration check');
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

  const agent = await api<{ id: string }>('/api/scheduled-agents', 'POST', {
    name: 'Nightly check', instructions: 'SCHED_TEST look around', schedule: { kind: 'manual' },
    permissionMode: 'workspace_tools', notifyMode: 'never', channels: [], cwd: agentDir,
  });
  const first = await api<Run>(`/api/scheduled-agents/${agent.id}/run`, 'POST');
  await until('first run to finish', async () => (await api<Run>(`/api/scheduled-agents/runs/${first.id}`)).status === 'succeeded');
  const convo = (await api<Run>(`/api/scheduled-agents/runs/${first.id}`)).copilotSessionId!;

  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: `${base}/?scheduledRun=${first.id}` });
  const has = (css: string) => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(css)})`) as Promise<boolean>;
  const text = (value: string) => until(value, () => cdp!.evaluate(`document.body?.innerText.includes(${JSON.stringify(value)}) ?? false`));
  const clickButton = async (label: string) => {
    await until(`button ${label}`, () => cdp!.evaluate(
      `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`));
    await cdp!.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
  };
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };

  // The finished run offers "Keep going": ask to continue, or open it as a session.
  await until('keep going box', () => has('[aria-label="Keep going"]'));
  await screenshot('scheduled-keep-going');
  await cdp.evaluate(`(() => {
    const field = document.querySelector('[aria-label="Ask the agent to continue"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Also check the release notes');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await clickButton('Send');
  await until('your request above the report', () => cdp!.evaluate(
    `document.querySelector('[aria-label="Your request"]')?.textContent.includes('Also check the release notes') ?? false`));
  const runs = await api<{ runs: Run[] }>(`/api/scheduled-agents/${agent.id}`);
  const follow = runs.runs.find((run) => run.followUp === 'Also check the release notes');
  assert.ok(follow, 'the follow-up run is in History');
  assert.equal(follow.parentRunId, first.id);
  await until('follow-up to finish', async () => (await api<Run>(`/api/scheduled-agents/runs/${follow.id}`)).status === 'succeeded');
  await text('follow-up');
  const followWake = fs.readFileSync(launchLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { args: string[] })
    .find((wake) => wake.args[1].includes('Also check the release notes'));
  assert.ok(followWake?.args.includes(`--session-id=${convo}`), 'the follow-up resumes the same conversation');
  await screenshot('scheduled-follow-up');

  // Open as session: a canvas session bound to the conversation, with a terminal that resumes it.
  // Real Copilot has saved the run's conversation by now; the fake one only reports its id.
  const stateDir = path.join(root, 'home', '.copilot', 'session-state', convo);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'events.jsonl'), `${JSON.stringify({ type: 'session.start', data: { sessionId: convo } })}\n`);
  await until('keep going box on the follow-up', () => has('[aria-label="Keep going"]'));
  await clickButton('Open as session');
  await until('scheduled space to close', async () => !(await has('[aria-label="Keep going"]')));
  const sessions = await api<Array<{ id: string; name: string; copilot_session_id: string | null; allowed_dirs: string | null }>>('/api/sessions');
  const opened = sessions.find((session) => session.copilot_session_id === convo);
  assert.ok(opened, 'a session is bound to the conversation');
  assert.match(opened.name, /^Nightly check · /);
  assert.deepEqual(JSON.parse(opened.allowed_dirs ?? '[]'), [agentDir]);
  await until('session on the canvas', () => has(`.react-flow__node[data-id="${opened.id}"]`));
  const script = fs.readFileSync(terminalLog, 'utf8');
  assert.ok(script.includes(`--resume=${convo}`), `terminal resumes the conversation: ${script}`);
  assert.ok(script.includes('--add-dir') && script.includes(agentDir), `terminal can use the agent folder: ${script}`);
  await screenshot('scheduled-opened-session');
  console.log('PASS  scheduled agents UI: ask to continue (same conversation, shown in History), open as session (canvas node, terminal resumes, agent folder allowed)');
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
