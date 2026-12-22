import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-agent-identity-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'agent-identity-capability-000000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(launchLog, '');
let child: ChildProcess | undefined;
let base = '';

async function start() {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
      CLI_MANAGER_DATABASES_DIR: path.join(root, 'databases'),
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      MESSAGING_TEST_LAUNCH_LOG: launchLog,
      MESSAGING_TEST_BASE_FILE: baseFile,
      CLI_MANAGER_LISTEN_HOLD_SECONDS: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start:\n${log}`)), 15000);
    const read = (chunk: Buffer) => {
      log += chunk.toString();
      const match = log.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    child!.stdout!.on('data', read);
    child!.stderr!.on('data', read);
    child!.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}):\n${log}`));
    });
  });
  fs.writeFileSync(baseFile, base);
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
  const timer = setTimeout(() => child?.kill('SIGKILL'), 5000);
  child.kill('SIGTERM');
  await stopped;
  clearTimeout(timer);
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




async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 15000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

type Agent = { id: string; name: string; tabId: string | null; identitySessionId: string | null };
type Run = { id: string; status: string; error: string | null; wokenBy: string | null; trigger: string };
type Rows = { rows: { body: string }[] };
const launches = () => fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as { args: string[]; aiSpaceApi: string | null; aiSpaceToken: boolean });

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Agent project' }, undefined, 201);
  const cwd = fs.mkdtempSync(path.join(root, 'agent-'));
  const created = await request<Agent>('/api/scheduled-agents', 'POST', {
    name: 'Night owl', instructions: 'SCHED_TEST AGENT_IDENTITY_TEST note it', schedule: { kind: 'manual' },
    permissionMode: 'workspace_tools', notifyMode: 'never', channels: [], cwd,
  }, undefined, 201);
  assert.equal(created.identitySessionId, null, 'a general agent has no identity');

  // Putting the agent in a space gives it a hidden identity session that holds its links.
  await request(`/api/scheduled-agents/${created.id}/space`, 'PUT', { tabId: tab.id, posX: 300, posY: 120 });
  const agent = await request<Agent>(`/api/scheduled-agents/${created.id}`);
  const identity = agent.identitySessionId!;
  assert.match(identity, /^[0-9a-f-]{36}$/);
  const sessions = await request<SessionWithAgents[]>('/api/sessions');
  assert.equal(sessions.some((session) => session.id === identity), false, 'identities are not listed as sessions');
  assert.ok(fs.existsSync(path.join(workspaces, identity, 'AGENTS.md')), 'the identity has an agent folder');

  // Drawing the card to a database gives the agent's runs write access.
  const database = await request<{ id: string }>('/api/databases', 'POST', { name: 'Findings', tabId: tab.id }, undefined, 201);
  await request(`/api/databases/${database.id}/links`, 'POST', { sessionId: identity, access: 'write' }, undefined, 201);
  const run = await request<Run>(`/api/scheduled-agents/${created.id}/run`, 'POST', undefined, undefined, 202);
  const done = await until('the run to finish', async () => {
    const current = await request<Run>(`/api/scheduled-agents/runs/${run.id}`);
    return current.status !== 'running' ? current : null;
  });
  assert.equal(done.status, 'succeeded', done.error ?? '');
  const launch = launches().at(-1)!;
  assert.equal(launch.aiSpaceToken, true, 'the run gets its token in the environment');
  assert.equal(launch.aiSpaceApi, base, 'the run gets this server URL');
  assert.ok(launch.args.includes(path.join(workspaces, identity)), 'the identity folder is added to the run');
  const prompt = launch.args[launch.args.indexOf('-p') + 1];
  assert.match(prompt, /## AI Space access/);
  assert.match(prompt, /Connected to you on the map: database "Findings" \(write\)/);
  const notes = () => request<Rows>(`/api/databases/${database.id}/query`, 'POST', { sql: 'SELECT body FROM notes ORDER BY rowid' });
  assert.deepEqual((await notes()).rows.map((row) => row.body), ['scheduled']);

  // A trigger drawn to the card wakes the agent.
  const hook = await request<{ id: string; secret: string }>('/api/triggers', 'POST', { name: 'Ping', kind: 'webhook', tabId: tab.id, instructions: 'TRIGGER_TEST wake up' }, undefined, 201);
  await request(`/api/triggers/${hook.id}/targets`, 'POST', { targetId: identity, targetKind: 'session' }, undefined, 201);
  const fired = await fetch(`${base}/api/hooks/${hook.id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AI-Space-Hook-Secret': hook.secret }, body: JSON.stringify({ hello: 1 }),
  });
  assert.ok(fired.status < 300, `hook fired: ${fired.status}`);
  const woken = await until('a woken run', async () => {
    const detail = await request<{ runs: Run[] }>(`/api/scheduled-agents/${created.id}`);
    const latest = detail.runs.find((candidate) => candidate.wokenBy);
    return latest && latest.status !== 'running' ? latest : null;
  });
  assert.equal(woken.status, 'succeeded', woken.error ?? '');
  assert.equal(woken.wokenBy, '1 message');
  assert.deepEqual((await notes()).rows.map((row) => row.body), ['scheduled', 'woken']);

  // Renaming the agent renames its identity; making it general drops the identity and its links.
  await request(`/api/scheduled-agents/${created.id}`, 'PUT', {
    name: 'Day owl', instructions: 'SCHED_TEST AGENT_IDENTITY_TEST note it', schedule: { kind: 'manual' },
    permissionMode: 'workspace_tools', notifyMode: 'never', channels: [], cwd,
  });
  assert.match(fs.readFileSync(path.join(workspaces, identity, 'AGENTS.md'), 'utf8'), /Day owl/);
  await request(`/api/scheduled-agents/${created.id}/space`, 'PUT', { tabId: null });
  assert.equal((await request<Agent>(`/api/scheduled-agents/${created.id}`)).identitySessionId, null);
  const links = await request<{ links: { session_id: string }[] }>(`/api/databases/${database.id}`);
  assert.equal(links.links.length, 0, 'the identity links go with it');

  // Closing a space with only an agent in it needs no session choice and makes the agent general.
  await request(`/api/scheduled-agents/${created.id}/space`, 'PUT', { tabId: tab.id, posX: 1, posY: 2 });
  assert.ok((await request<Agent>(`/api/scheduled-agents/${created.id}`)).identitySessionId);
  await request(`/api/databases/${database.id}`, 'DELETE');
  await request(`/api/triggers/${hook.id}`, 'DELETE');
  await request(`/api/tabs/${tab.id}`, 'DELETE', {});
  const after = await request<Agent>(`/api/scheduled-agents/${created.id}`);
  assert.equal(after.tabId, null);
  assert.equal(after.identitySessionId, null);
  console.log('agent identity tests passed');
}

main().then(
  async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stop(); console.error(error); process.exitCode = 1; }
);
