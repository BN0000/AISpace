import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { PublicMessage } from '../src/teamwork/messaging';
import type { PublicMachine, Pairing } from '../src/machines/machines';

// End to end: AI Space server + the real runner script + a fake Copilot on the "remote machine".
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-machines-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const runnerHome = path.join(root, 'runner-home');
const remoteWork = path.join(root, 'remote-work');
const remoteLog = path.join(root, 'remote.jsonl');
// The "remote machine's" Copilot folder, where the fake Copilot saves its conversations.
const remoteCopilotHome = path.join(root, 'remote-copilot-home');
const currentRunnerVersion = Number(/const RUNNER_VERSION = (\d+);/.exec(fs.readFileSync(path.resolve(__dirname, '../../runner/ai-space-runner.mjs'), 'utf8'))![1]);
const localLog = path.join(root, 'local.jsonl');
const capability = 'machines-test-capability-000000000000001';
const runnerScript = path.resolve(__dirname, '../../runner/ai-space-runner.mjs');
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
fs.mkdirSync(bin);
// Anything that runs on "this computer" is recorded so the test can prove it did not happen.
fs.writeFileSync(path.join(bin, 'copilot'),
  `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(localLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exit(9);\n`);
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(remoteLog, '');
fs.writeFileSync(localLog, '');

let server: ChildProcess | undefined;
let runner: ChildProcess | undefined;
let runnerOutput = '';
let serverLog = '';
let base = '';
let gateway = '';

async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
      CLI_MANAGER_DATA_DIR: path.join(root, 'data'),
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      CLI_MANAGER_GATEWAY_PORT: '0',
      CLI_MANAGER_DEVTUNNEL: path.join(root, 'no-devtunnel'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  [base, gateway] = await new Promise<[string, string]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start:\n${log}`)), 15000);
    const read = (chunk: Buffer) => {
      log += chunk.toString();
      serverLog = log;
      const main = log.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      const gate = log.match(/Remote machine gateway on (http:\/\/127\.0\.0\.1:\d+)/);
      if (main && gate) { clearTimeout(timer); resolve([main[1], gate[1]]); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.stdout!.on('data', (c) => { if (base) serverLog += c; });
    server!.stderr!.on('data', (c) => { if (base) serverLog += c; });
    server!.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}):\n${log}`));
    });
  });
}

async function stopProcess(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
  child.kill('SIGTERM');
  await stopped;
  clearTimeout(timer);
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

async function request<T = Record<string, unknown>>(
  route: string, method = 'GET', body?: unknown, token?: string, expected = 200
): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(token ? { 'X-CLI-Manager-Token': token } : { 'X-CLI-Manager-Capability': capability }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json() as T;
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(result)}`);
  return result;
}

function tokenFor(id: string): string {
  const instructions = fs.readFileSync(path.join(workspaces, id, 'AGENTS.md'), 'utf8');
  const match = instructions.match(/- Access token: `([^`]+)`/);
  assert.ok(match);
  return match[1];
}

async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 20000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}\nRunner output:\n${runnerOutput}\nServer:\n${serverLog.slice(-4000)}`);
}

type Run = { id: string; status: string; error?: string | null };
type Launch = { pid: number; cwd: string; args: string[]; conversation?: string; whoami: { session_id: string; machine: { name: string } | null } | number; leftovers: boolean; whereYouRun: boolean; mentionsApi: boolean };
const remoteLaunches = () => fs.readFileSync(remoteLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Launch);
const machines = async () => (await request<{ machines: PublicMachine[] }>('/api/machines')).machines;

async function main() {
  await start();
  const listed = await request<{ machines: PublicMachine[]; remoteAccess: { installed: boolean; enabled: boolean } }>('/api/machines');
  assert.deepEqual(listed.machines, []);
  assert.equal(listed.remoteAccess.installed, false);
  await request('/api/machines', 'POST', { name: '' }, undefined, 400);

  const created = await request<{ machine: PublicMachine; pairing: Pairing }>('/api/machines', 'POST', { name: 'Windows box' }, undefined, 201);
  assert.equal(created.pairing.local, true);
  assert.equal(created.pairing.url, gateway);
  assert.match(created.pairing.commands.unix, /ai-space-runner\.mjs/);
  assert.match(created.pairing.commands.windows, /Invoke-WebRequest/);
  assert.ok(!JSON.stringify(await machines()).includes(JSON.parse(Buffer.from(created.pairing.code, 'base64url').toString()).secret));
  const secret = JSON.parse(Buffer.from(created.pairing.code, 'base64url').toString()).secret as string;
  const other = await request<{ machine: PublicMachine; pairing: Pairing }>('/api/machines', 'POST', { name: 'Linux box' }, undefined, 201);
  const otherSecret = JSON.parse(Buffer.from(other.pairing.code, 'base64url').toString()).secret as string;

  // The gateway exposes only the runner protocol and session agent calls.
  const viaGateway = (route: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(`${gateway}${route}`, { ...init, headers });
  assert.equal((await viaGateway('/api/sessions', { 'X-CLI-Manager-Capability': capability })).status, 401);
  assert.equal((await viaGateway('/api/sessions', { Authorization: `Bearer ${secret}`, 'X-CLI-Manager-Capability': capability })).status, 403);
  assert.equal((await viaGateway('/api/local-capability', { Authorization: `Bearer ${secret}` })).status, 403);
  assert.equal((await viaGateway('/', { Authorization: `Bearer ${secret}` })).status, 404);
  assert.equal((await viaGateway('/runner/hello', { Authorization: 'Bearer wrong' }, { method: 'POST' })).status, 401);

  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Remote project' }, undefined, 201);
  const owner = await request<SessionWithAgents>('/api/sessions', 'POST',
    { name: 'Coordinator', tabId: tab.id, permission_mode: 'full_access', no_ask_user: 1 }, undefined, 201);
  const ownerToken = tokenFor(owner.id);
  const act = <T = Record<string, any>>(input: unknown, expected = 200) =>
    request<T>('/api/agent/cognition/actions', 'POST', input, ownerToken, expected === 200 && (input as any).prompt ? 202 : expected);
  const waitRun = (id: string) => until('run to finish', async () => {
    const run = await request<Run>(`/api/agent/cognition/runs/${id}`, 'GET', undefined, ownerToken);
    return run.status !== 'running' && run.status !== 'paused' ? run : null;
  });

  // Agents can see machines and place nodes on them; unknown machines are refused.
  const seen = await request<{ current: string | null; machines: Array<{ id: string; online: boolean }> }>(
    '/api/agent/machines', 'GET', undefined, ownerToken);
  assert.equal(seen.current, null);
  assert.deepEqual(seen.machines.map((machine) => machine.id).sort(), [created.machine.id, other.machine.id].sort());
  await act({ action: 'create_session', name: 'Lost', machineId: 'nope' }, 404);
  await act({ action: 'update_node', nodeId: owner.id, name: 'Moved owner', machineId: created.machine.id }, 409);
  assert.notEqual((await request<Array<{ id: string; name: string }>>('/api/sessions')).find((s) => s.id === owner.id)?.name, 'Moved owner', 'a refused move changes nothing');

  // An offline machine fails the run clearly instead of hanging.
  const offline = await act<{ id: string; run: Run }>({
    action: 'create_session', name: 'Offline worker', machineId: created.machine.id, prompt: 'Do remote work.',
  });
  const offlineRun = await waitRun(offline.run.id);
  assert.equal(offlineRun.status, 'failed');
  const offlineDetail = JSON.stringify(await request(`/api/agent/cognition/runs/${offline.run.id}`, 'GET', undefined, ownerToken));
  assert.match(offlineDetail, /offline/i);

  // Pair the runner the way the Windows/Mac command does.
  const script = await viaGateway('/runner/script', { Authorization: `Bearer ${secret}` });
  assert.equal(script.status, 200);
  assert.match(await script.text(), /AI Space runner/);
  const apiPort = await freePort();
  runner = spawn(process.execPath, [runnerScript, 'pair', created.pairing.code,
    '--work-dir', remoteWork, '--api-port', String(apiPort), '--copilot', path.join(__dirname, 'fixtures/remote-copilot.cjs')], {
    env: { ...process.env, AI_SPACE_RUNNER_HOME: runnerHome, REMOTE_TEST_LOG: remoteLog, AI_SPACE_RUNNER_TERMINAL: 'background', COPILOT_HOME: remoteCopilotHome },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runner.stdout!.on('data', (chunk) => { runnerOutput += chunk; });
  runner.stderr!.on('data', (chunk) => { runnerOutput += chunk; });
  const online = await until('machine online', async () =>
    (await machines()).find((machine) => machine.id === created.machine.id && machine.online && machine.info.platform));
  assert.equal(online.info.platform, process.platform);
  assert.equal(online.info.copilot, 'fake-copilot 0.0.1');
  // The runner's local port only passes session agent calls, never the machine's own runner calls.
  assert.equal((await fetch(`http://127.0.0.1:${apiPort}/runner/poll?wait=0`, { headers: { 'X-CLI-Manager-Token': 'x' } })).status, 403);
  assert.equal((await fetch(`http://127.0.0.1:${apiPort}/api/agent/whoami`)).status, 403, 'a session token is required');
  assert.equal((await fetch(`http://127.0.0.1:${apiPort}/api/agent/%2e%2e/sessions`, { headers: { 'X-CLI-Manager-Token': 'x' } })).status, 403);
  const savedConfig = fs.statSync(path.join(runnerHome, 'config.json'));
  assert.equal(savedConfig.mode & 0o077, 0, 'pairing secret is private to the user');

  // A worker placed on the machine runs there and reaches AI Space through the runner.
  const worker = await act<{ id: string; machine_id: string; run: Run }>({
    action: 'create_session', name: 'Remote worker', machineId: created.machine.id, prompt: 'Check the Windows build.',
  });
  assert.equal(worker.machine_id, created.machine.id, JSON.stringify(worker));
  const workerRun = await waitRun(worker.run.id);
  assert.equal(workerRun.status, 'completed', runnerOutput);
  const first = remoteLaunches().at(-1)!;
  assert.equal(fs.realpathSync(first.cwd), fs.realpathSync(path.join(remoteWork, worker.id)));
  assert.ok(typeof first.whoami === 'object');
  assert.equal(first.whoami.session_id, worker.id);
  assert.equal(first.whoami.machine?.name, 'Windows box');
  assert.equal(first.leftovers, false);
  assert.equal(first.whereYouRun, true);
  assert.equal(first.mentionsApi, true);
  assert.ok(!first.args.join(' ').includes(workspaces), 'local paths are rewritten for the remote machine');
  // A run without a fixed conversation id gets linked to the conversation it started there.
  assert.ok(first.conversation);
  await until('worker conversation linked', async () =>
    (await request<SessionWithAgents[]>('/api/sessions')).find((s) => s.id === worker.id && s.copilot_session_id === first.conversation));
  // A later run starts a new conversation there; the session keeps the one it is linked to.
  const again = await act<{ run: Run }>({ action: 'start_session', nodeId: worker.id, prompt: 'Check it again.' }, 202);
  assert.equal((await waitRun(again.run.id)).status, 'completed', runnerOutput);
  const second = remoteLaunches().at(-1)!;
  assert.ok(second.conversation && second.conversation !== first.conversation);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal((await request<SessionWithAgents[]>('/api/sessions')).find((s) => s.id === worker.id)?.copilot_session_id, first.conversation);
  const graph = await request<{ nodes: Array<{ id: string; machine_id: string | null }>; machines: Array<{ id: string }> }>(
    '/api/agent/cognition', 'GET', undefined, ownerToken);
  assert.equal(graph.nodes.find((node) => node.id === worker.id)?.machine_id, created.machine.id);
  assert.equal(graph.machines.length, 2);
  await act({ action: 'update_node', nodeId: worker.id, machineId: null });
  assert.equal((await request<Array<{ id: string; machine_id: string | null }>>('/api/sessions')).find((s) => s.id === worker.id)?.machine_id, null);
  await act({ action: 'update_node', nodeId: worker.id, machineId: created.machine.id });

  // Remote tokens only work from their own machine, and local tokens never work through the gateway.
  const workerToken = tokenFor(worker.id);
  assert.equal((await viaGateway('/api/agent/whoami', { Authorization: `Bearer ${secret}`, 'X-CLI-Manager-Token': workerToken })).status, 200);
  assert.equal((await viaGateway('/api/agent/whoami', { Authorization: `Bearer ${otherSecret}`, 'X-CLI-Manager-Token': workerToken })).status, 403);
  assert.equal((await viaGateway('/api/agent/whoami', { Authorization: `Bearer ${secret}`, 'X-CLI-Manager-Token': ownerToken })).status, 403);
  assert.equal((await viaGateway('/api/agent/../sessions', { Authorization: `Bearer ${secret}`, 'X-CLI-Manager-Token': workerToken })).status, 403);
  assert.equal((await viaGateway('/api/agent/%2e%2e/sessions', { Authorization: `Bearer ${secret}`, 'X-CLI-Manager-Token': workerToken })).status, 403);

  // A message wakes a session on the machine; it answers through the runner.
  // A session can be placed on a machine when it is created; an unknown machine creates nothing.
  const sessionCount = (await request<SessionWithAgents[]>('/api/sessions')).length;
  await request('/api/sessions', 'POST', { name: 'Nowhere', tabId: tab.id, machine_id: 'missing' }, undefined, 404);
  await request('/api/sessions', 'POST', { name: 'Nowhere', tabId: tab.id, machine_id: 7 }, undefined, 400);
  // Remote sessions run unattended, so "Confirm sensitive actions" (the default) cannot go remote.
  await request('/api/sessions', 'POST', { name: 'Nowhere', tabId: tab.id, machine_id: created.machine.id }, undefined, 400);
  assert.equal((await request<SessionWithAgents[]>('/api/sessions')).length, sessionCount);
  const asking = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Asking', tabId: tab.id }, undefined, 201);
  await request(`/api/sessions/${asking.id}`, 'PATCH', { machine_id: created.machine.id }, undefined, 400);
  const switched = await request<SessionWithAgents>(`/api/sessions/${asking.id}`, 'PATCH',
    { machine_id: created.machine.id, permission_mode: 'workspace_tools' });
  assert.equal(switched.machine_id, created.machine.id);
  assert.equal(switched.permission_mode, 'workspace_tools');
  await request(`/api/sessions/${asking.id}`, 'PATCH', { permission_mode: 'ask' }, undefined, 400);
  await request(`/api/sessions/${asking.id}`, 'PATCH', { machine_id: null, permission_mode: 'ask' });
  await request(`/api/sessions/${asking.id}`, 'DELETE');
  const remote = await request<SessionWithAgents>('/api/sessions', 'POST',
    { name: 'Remote helper', tabId: tab.id, permission_mode: 'full_access', no_ask_user: 1, machine_id: created.machine.id }, undefined, 201);
  assert.equal(remote.machine_id, created.machine.id);
  await request(`/api/sessions/${remote.id}`, 'PATCH', { machine_id: 'missing' }, undefined, 404);
  await request(`/api/sessions/${remote.id}`, 'PATCH', { machine_id: null });
  const moved = await request<SessionWithAgents>(`/api/sessions/${remote.id}`, 'PATCH', { machine_id: created.machine.id });
  assert.equal(moved.machine_id, created.machine.id);
  // The terminal button opens Copilot interactively on the machine, with an optional first prompt.
  const runnerHello = (info: Record<string, unknown>) => viaGateway('/runner/hello',
    { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    { method: 'POST', body: JSON.stringify({ info, running: [] }) });
  assert.equal((await runnerHello({ ...online.info, runnerVersion: 1 })).status, 200);
  const tooOld = await request<{ error: string }>(`/api/sessions/${remote.id}/open-terminal`, 'POST', {}, undefined, 409);
  assert.match(tooOld.error, /too old.*Connect again/);
  assert.equal((await runnerHello(online.info as Record<string, unknown>)).status, 200);
  await request(`/api/sessions/${remote.id}/open-terminal`, 'POST', { prompt: 'x'.repeat(16_001) }, undefined, 400);
  assert.equal((await machines()).find((m) => m.id === created.machine.id)?.terminals.length, 0, 'a refused open leaves nothing behind');
  const launchesBeforeTerminal = remoteLaunches().length;
  const opened = await request<{ action: string; machine: string }>(`/api/sessions/${remote.id}/open-terminal`, 'POST', { prompt: 'REMOTE_TERMINAL_PROMPT look around' });
  assert.deepEqual(opened, { ok: true, action: 'opened-remote', machine: 'Windows box' });
  const terminalLaunch = await until('terminal Copilot started', async () =>
    remoteLaunches().slice(launchesBeforeTerminal).find((launch) => launch.interactive));
  const bound = (await request<SessionWithAgents[]>('/api/sessions')).find((s) => s.id === remote.id)!;
  assert.ok(bound.copilot_session_id, 'the session gets a fixed Copilot conversation id');
  assert.ok(terminalLaunch.args.includes(`--session-id=${bound.copilot_session_id}`));
  assert.deepEqual(terminalLaunch.args.slice(terminalLaunch.args.indexOf('-i'), terminalLaunch.args.indexOf('-i') + 2), ['-i', 'REMOTE_TERMINAL_PROMPT look around']);
  assert.ok(!terminalLaunch.args.includes('-p') && !terminalLaunch.args.includes('--output-format'));
  assert.ok(terminalLaunch.args.includes('--allow-all'), 'full access carries over');
  assert.equal(fs.realpathSync(terminalLaunch.cwd), fs.realpathSync(path.join(remoteWork, remote.id)));
  assert.equal(terminalLaunch.whoami.session_id, remote.id, 'the terminal reaches AI Space through the runner');
  assert.deepEqual((await machines()).find((m) => m.id === created.machine.id)?.terminals, [remote.id]);
  assert.match((await request<{ error: string }>(`/api/sessions/${remote.id}/open-terminal`, 'POST', {}, undefined, 409)).error, /already open/);
  await request(`/api/sessions/${remote.id}`, 'PATCH', { machine_id: null }, undefined, 409);
  // While the window is open, messages wait instead of starting a second Copilot on the same chat.
  const sent = await request<PublicMessage>('/api/messaging/messages', 'POST', { to: remote.id, body: 'Ping from you REMOTE_CHECKPOINT' }, undefined, 201);
  await new Promise((resolve) => setTimeout(resolve, 12_000));
  assert.equal((await request<PublicMessage>(`/api/messaging/messages/${sent.id}`)).status, 'queued');
  assert.equal(remoteLaunches().length, launchesBeforeTerminal + 1, 'nothing else started while the terminal is open');
  // AI Space can close the window itself, e.g. one left open on an unattended machine.
  await request(`/api/sessions/${remote.id}/close-remote-terminal`, 'POST', {});
  await until('terminal closed', async () =>
    (await machines()).find((m) => m.id === created.machine.id)?.terminals.length === 0);
  await request(`/api/sessions/${remote.id}/close-remote-terminal`, 'POST', {}, undefined, 409);
  await until('remote reply', async () => {
    const state = await request<{ messages: PublicMessage[] }>('/api/messaging');
    return state.messages.find((m) => m.body === `remote pong for ${sent.id}`);
  });
  const wake = remoteLaunches().at(-1)!;
  assert.equal(fs.realpathSync(wake.cwd), fs.realpathSync(path.join(remoteWork, remote.id)));
  assert.ok(wake.args.includes(`--session-id=${bound.copilot_session_id}`), 'messages continue the terminal conversation');

  // The conversation saved on the machine comes back, so relationships and forks from it work here.
  type Shared = { source_session_id: string; turns?: Array<{ turn_index: number; user_message: string; assistant_response: string }>; summary?: string; error?: string };
  const sharedFrom = async (readerId: string) =>
    (await request<Shared[]>('/api/agent/context', 'GET', undefined, tokenFor(readerId))).find((entry) => entry.source_session_id === remote.id);
  const reader = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Local reader', tabId: tab.id }, undefined, 201);
  const summaryReader = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Summary reader', tabId: tab.id }, undefined, 201);
  await request('/api/context-links', 'POST', { sourceSessionId: remote.id, targetSessionId: reader.id, linkType: 'full_history' }, undefined, 201);
  await request('/api/context-links', 'POST', { sourceSessionId: remote.id, targetSessionId: summaryReader.id, linkType: 'summary' }, undefined, 201);
  const shared = await until('remote history shared', async () => {
    const entry = await sharedFrom(reader.id);
    return entry?.turns?.length === 2 ? entry : null;
  });
  assert.equal(shared.error, undefined);
  assert.equal(shared.turns![0].user_message, 'REMOTE_TERMINAL_PROMPT look around');
  assert.equal(shared.turns![0].assistant_response, 'remote answer to REMOTE_TERMINAL_PROMPT look around');
  assert.match(shared.turns![1].user_message, /Ping from you REMOTE_CHECKPOINT/);
  assert.match(shared.turns![1].assistant_response, /^remote answer to /);
  assert.doesNotMatch(JSON.stringify(shared), /SUBAGENT_TEXT|SKILL_TEXT/, 'only the main conversation is shared');
  const summary = (await sharedFrom(summaryReader.id))!.summary!;
  assert.match(summary, /Session: Remote chat terminal\nsecond line/, 'multi-line Copilot titles are read in full');
  assert.match(summary, /Overview: Remote overview text/);
  assert.match(summary, /Work done: Remote work done text/);
  const fork = await request<{ session: SessionWithAgents }>(`/api/sessions/${remote.id}/fork`, 'POST', { maxTurnIndex: 0 }, undefined, 201);
  await request(`/api/sessions/${remote.id}/fork`, 'POST', { maxTurnIndex: 2 }, undefined, 400);
  const forked = await sharedFrom(fork.session.id);
  assert.deepEqual(forked?.turns?.map((turn) => turn.user_message), ['REMOTE_TERMINAL_PROMPT look around'], 'a fork gets the history up to its fork point');
  // The session's own conversation panel shows the synced turns too.
  const panel = await request<{ totalTurns: number; history: { status: string } }>(`/api/sessions/${remote.id}/context-blocks`);
  assert.deepEqual([panel.history.status, panel.totalTurns], ['available', 2]);
  for (const id of [reader.id, summaryReader.id, fork.session.id]) await request(`/api/sessions/${id}`, 'DELETE');
  // Only the machine a session belongs to can send its conversation, and only well-formed turns.
  const upload = (key: string, id: string, body: unknown) => viaGateway(`/runner/history/${id}`,
    { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await upload(otherSecret, bound.copilot_session_id!, { turns: [] })).status, 403);
  assert.equal((await upload(secret, '00000000-0000-4000-8000-000000000000', { turns: [] })).status, 403);
  assert.equal((await upload(secret, bound.copilot_session_id!, { turns: 'x' })).status, 400);
  assert.equal((await upload(secret, bound.copilot_session_id!, { turns: [{ index: -1 }] })).status, 400);
  const listedHistory = await (await viaGateway('/runner/history', { Authorization: `Bearer ${secret}` })).json() as { sessions: string[] };
  assert.ok(listedHistory.sessions.includes(bound.copilot_session_id!));
  assert.ok(!(await (await viaGateway('/runner/history', { Authorization: `Bearer ${otherSecret}` })).json() as { sessions: string[] }).sessions.includes(bound.copilot_session_id!));

  // Stopping a remote delivery stops it on the machine, and the session cannot move while running.
  const slow = await request<PublicMessage>('/api/messaging/messages', 'POST', { to: remote.id, body: 'REMOTE_TEST_SLEEP' }, undefined, 201);
  const delivering = await until('slow delivery to start', async () => {
    const m = await request<PublicMessage>(`/api/messaging/messages/${slow.id}`);
    return m.status === 'delivered' && m.delivery_id ? m : null;
  });
  const launchesBefore = remoteLaunches().length;
  await until('slow run to start remotely', async () => remoteLaunches().length > launchesBefore - 1 &&
    remoteLaunches().some((launch) => launch.args.join(' ').includes('REMOTE_TEST_SLEEP')));
  await request(`/api/sessions/${remote.id}`, 'PATCH', { machine_id: null }, undefined, 409);
  await request(`/api/messaging/deliveries/${delivering.delivery_id}/cancel`, 'POST');
  await until('runner to stop the run', async () => /Stopping run/.test(runnerOutput));
  await until('remote session idle', async () =>
    (await request<SessionWithAgents[]>('/api/sessions')).find((s) => s.id === remote.id)?.status === 'idle');

  // A runner that comes back without a run it had claimed fails that run instead of leaving it hanging.
  const lost = await request<PublicMessage>('/api/messaging/messages', 'POST', { to: remote.id, body: 'REMOTE_TEST_SLEEP lost' }, undefined, 201);
  const lostDelivery = await until('lost run to start', async () => {
    const m = await request<PublicMessage>(`/api/messaging/messages/${lost.id}`);
    return m.status === 'delivered' && m.delivery_id && remoteLaunches().some((l) => l.args.join(' ').includes('REMOTE_TEST_SLEEP lost')) ? m : null;
  });
  const hello = await viaGateway('/runner/hello', { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    { method: 'POST', body: JSON.stringify({ info: online.info, running: [] }) });
  assert.equal(hello.status, 200);
  await until('lost run failed', async () => {
    const state = await request<{ deliveries: Array<{ id: string; status: string; error: string | null }> }>('/api/messaging');
    const delivery = state.deliveries.find((d) => d.id === lostDelivery.delivery_id);
    return delivery && delivery.status !== 'running' && /restarted/.test(JSON.stringify(state)) ? delivery : null;
  });
  await until('remote session idle again', async () =>
    (await request<SessionWithAgents[]>('/api/sessions')).find((s) => s.id === remote.id)?.status === 'idle');

  // An older runner updates itself from AI Space, restarts in place and reconnects as the new version.
  const oldHome = path.join(root, 'old-runner-home');
  fs.mkdirSync(oldHome);
  const oldScript = path.join(oldHome, 'ai-space-runner.mjs');
  fs.writeFileSync(oldScript, fs.readFileSync(runnerScript, 'utf8').replace(/const RUNNER_VERSION = \d+;/, 'const RUNNER_VERSION = 1;'));
  let oldOutput = '';
  const oldRunner = spawn(process.execPath, [oldScript, 'pair', other.pairing.code,
    '--work-dir', path.join(root, 'old-work'), '--api-port', String(await freePort()), '--copilot', path.join(__dirname, 'fixtures/remote-copilot.cjs')], {
    env: { ...process.env, AI_SPACE_RUNNER_HOME: oldHome, REMOTE_TEST_LOG: remoteLog, AI_SPACE_RUNNER_TERMINAL: 'none', COPILOT_HOME: remoteCopilotHome },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  oldRunner.stdout!.on('data', (chunk) => { oldOutput += chunk; });
  oldRunner.stderr!.on('data', (chunk) => { oldOutput += chunk; });
  try {
    await until('old runner updated and reconnected', async () => (await machines())
      .find((m) => m.id === other.machine.id && m.online && m.info.runnerVersion === currentRunnerVersion));
    assert.match(fs.readFileSync(oldScript, 'utf8'), new RegExp(`const RUNNER_VERSION = ${currentRunnerVersion};`));
    await until('restart logged', async () => new RegExp(`Updated this runner to version ${currentRunnerVersion}[\\s\\S]*Connected to AI Space as "Linux box"`).test(oldOutput));
    // A machine that cannot show windows says so with a code, so the app can use messages instead.
    const headless = await request<SessionWithAgents>('/api/sessions', 'POST',
      { name: 'Headless', tabId: tab.id, permission_mode: 'full_access', no_ask_user: 1, machine_id: other.machine.id }, undefined, 201);
    const refused = await request<{ error: string; code: string }>(`/api/sessions/${headless.id}/open-terminal`, 'POST', { prompt: 'hi' }, undefined, 409);
    assert.equal(refused.code, 'no-desktop');
    assert.match(refused.error, /^This runner is set to never open windows/);
    assert.equal((await machines()).find((m) => m.id === other.machine.id)?.terminals.length, 0);
    await request(`/api/sessions/${headless.id}`, 'DELETE');
  } finally {
    await stopProcess(oldRunner);
  }
  const ps = () => require('node:child_process').execFileSync('ps', ['-axo', 'args='], { encoding: 'utf8' }) as string;
  await until('restarted runner stops with the original one', async () => !ps().includes(oldScript));

  // Removing a machine while it works stops that work before the runner exits.
  const busy = await request<PublicMessage>('/api/messaging/messages', 'POST', { to: remote.id, body: 'REMOTE_TEST_SLEEP busy' }, undefined, 201);
  const busyLaunch = await until('busy run to start', async () =>
    remoteLaunches().find((l) => l.args.join(' ').includes('REMOTE_TEST_SLEEP busy')));
  assert.ok(busy.id);

  // Removing a machine sends its sessions home and revokes the runner.
  const removed = await request<{ moved: string[] }>(`/api/machines/${created.machine.id}`, 'DELETE');
  assert.deepEqual(removed.moved.sort(), [offline.id, worker.id, remote.id].sort());
  assert.equal((await request<SessionWithAgents[]>('/api/sessions')).find((s) => s.id === remote.id)?.machine_id, null);
  await until('runner to exit after revocation', async () => runner!.exitCode === 2);
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await until('remote Copilot stopped with the runner', async () => !alive(busyLaunch.pid));

  assert.equal(fs.readFileSync(localLog, 'utf8'), '', 'nothing ran on this computer');
  console.log('machines tests passed');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopProcess(runner);
    await stopProcess(server);
    fs.rmSync(root, { recursive: true, force: true });
  });
