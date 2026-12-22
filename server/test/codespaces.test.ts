import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PublicMachine } from '../src/machines/machines';

// End to end: AI Space server + a fake gh whose "codespace ssh" opens the reverse
// forward and runs the real runner and a fake Copilot inside a fake codespace.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-codespaces-')));
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const ghDir = path.join(root, 'gh');
const csRoot = path.join(root, 'codespace');
const repoDir = path.join(csRoot, 'workspaces', 'demo-repo');
const remoteLog = path.join(root, 'remote.jsonl');
const localLog = path.join(root, 'local.jsonl');
const dataDir = path.join(root, 'data');
const capability = 'codespaces-test-capability-0000000000001';
const fakeGh = path.resolve(__dirname, 'fixtures/fake-gh.cjs');
for (const dir of [path.join(home, '.copilot'), bin, ghDir, repoDir, path.join(csRoot, 'home')]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(bin, 'copilot'),
  `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(localLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exit(9);\n`);
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(remoteLog, '');
fs.writeFileSync(localLog, '');
fs.writeFileSync(path.join(ghDir, 'calls.jsonl'), '');
fs.writeFileSync(path.join(ghDir, 'list.json'), JSON.stringify([
  { name: 'demo-space-abc123', displayName: 'Demo space', repository: 'octo/demo-repo', state: 'Shutdown',
    gitStatus: { ref: 'main', ahead: 0, behind: 0 }, machineName: 'basicLinux32gb', lastUsedAt: '2026-01-01T00:00:00Z' },
  { name: 'other-space-xyz789', displayName: '', repository: 'octo/other', state: 'Available', gitStatus: { ref: 'dev' } },
  { name: 'bad name; rm -rf /', repository: 'x/y', state: 'Available' },
]));

let server: ChildProcess | undefined;
let serverLog = '';
let base = '';

async function start() {
  const { GH_TOKEN: _token, ...env } = process.env;
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
      CLI_MANAGER_DATA_DIR: dataDir,
      CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      CLI_MANAGER_GATEWAY_PORT: '0',
      CLI_MANAGER_DEVTUNNEL: path.join(root, 'no-devtunnel'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      AI_SPACE_GH: fakeGh,
      AI_SPACE_CODESPACE_IDLE_MINUTES: '0.25',
      FAKE_GH_DIR: ghDir,
      FAKE_CS_ROOT: csRoot,
      FAKE_CS_COPILOT: path.resolve(__dirname, 'fixtures/codespace-copilot.cjs'),
      REMOTE_TEST_LOG: remoteLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start:\n${serverLog}`)), 15000);
    const read = (chunk: Buffer) => {
      serverLog += chunk.toString();
      const main = serverLog.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (main && /Remote machine gateway on/.test(serverLog)) { clearTimeout(timer); resolve(main[1]); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}):\n${serverLog}`)); });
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

async function request<T = Record<string, any>>(route: string, method = 'GET', body?: unknown, token?: string, expected = 200): Promise<T> {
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

async function until<T>(label: string, check: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeout = 30000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}\nServer:\n${serverLog.slice(-5000)}`);
}

type Launch = { pid: number; cwd: string; args: string[]; whoami: { session_id: string; machine: { name: string } | null } | number };
type Call = { args: string[]; home: string; token: string | null; config: string | null; capability: string | null };
const launches = () => fs.readFileSync(remoteLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Launch);
const calls = () => fs.readFileSync(path.join(ghDir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Call);
const machine = async (id: string) => (await request<{ machines: PublicMachine[] }>('/api/machines')).machines.find((m) => m.id === id);
const launchesFor = (sessionId: string) => launches().filter((l) => typeof l.whoami === 'object' && l.whoami.session_id === sessionId);
const tokenIn = (launch: Launch) => /- Access token: `([^`]+)`/.exec(fs.readFileSync(path.join(launch.cwd, 'AGENTS.md'), 'utf8'))![1];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const runnerPid = (machineId: string) => {
  const file = path.join(csRoot, 'home', '.ai-space-runner', `cs-${machineId.slice(0, 8)}`, 'runner.pid');
  return fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
};

async function main() {
  await start();

  // The list comes from gh, run with AI Space's own home and the user's gh sign-in.
  const listed = await request<{ available: boolean; codespaces: Array<{ name: string; displayName: string | null; branch: string | null; webUrl: string; machineId: string | null }> }>('/api/codespaces');
  assert.equal(listed.available, true);
  assert.deepEqual(listed.codespaces.map((c) => c.name), ['demo-space-abc123', 'other-space-xyz789'], 'odd names are dropped');
  assert.equal(listed.codespaces[0].displayName, 'Demo space');
  assert.equal(listed.codespaces[0].branch, 'main');
  assert.equal(listed.codespaces[0].webUrl, 'https://demo-space-abc123.github.dev/');
  assert.equal(listed.codespaces[1].displayName, null);
  const listCall = calls().find((c) => c.args[1] === 'list')!;
  assert.equal(listCall.home, path.join(dataDir, 'codespaces-home'));
  assert.equal(listCall.token, 'fake-gh-token');
  assert.equal(listCall.config, path.join(home, '.config', 'gh'));
  assert.equal(listCall.capability, null, 'gh never sees the AI Space key');

  await request('/api/codespaces', 'POST', { name: 'bad name; rm -rf /' }, undefined, 400);
  await request('/api/codespaces', 'POST', { name: 'missing-space' }, undefined, 404);

  // Adding a codespace makes a machine and connects it: the runner starts inside and reaches AI Space.
  const added = await request<{ machine: PublicMachine }>('/api/codespaces', 'POST', { name: 'demo-space-abc123' }, undefined, 201);
  const csId = added.machine.id;
  assert.equal(added.machine.name, 'Codespace Demo space');
  assert.equal(added.machine.codespace?.repoPath, '/workspaces/demo-repo');
  assert.equal(added.machine.codespace?.repository, 'octo/demo-repo');
  await until('codespace online', async () => {
    const m = await machine(csId);
    return m?.online && m.codespace?.link === 'online' ? m : null;
  });
  assert.equal((await machine(csId))!.codespace!.state, 'Available');
  const ssh = calls().find((c) => c.args[1] === 'ssh')!;
  assert.deepEqual(ssh.args.slice(0, 5), ['codespace', 'ssh', '-c', 'demo-space-abc123', '--']);
  assert.ok(ssh.args.includes('ExitOnForwardFailure=yes'));
  assert.match(ssh.args[ssh.args.indexOf('-R') + 1], /^\d+:127\.0\.0\.1:\d+$/);
  assert.equal(ssh.args.at(-1), 'bash -l -s', 'the script goes over stdin');
  assert.ok(calls().every((c) => !c.args.join(' ').includes('Bearer') && !/ pair /.test(c.args.join(' '))), 'no machine key in gh arguments');
  const script = fs.readFileSync(path.join(ghDir, 'scripts.log'), 'utf8');
  assert.match(script, /-H @"\$H\/auth-header"/);
  assert.ok(!fs.readdirSync(path.join(csRoot, 'home', '.ai-space-runner')).some((name) => fs.existsSync(path.join(csRoot, 'home', '.ai-space-runner', name, 'auth-header'))), 'the key file is removed');
  assert.equal((await request<{ machine: PublicMachine }>('/api/codespaces', 'POST', { name: 'demo-space-abc123', connect: false }, undefined, 201)).machine.id, csId, 'adding twice reuses the machine');
  assert.equal((await request<{ codespaces: Array<{ name: string; machineId: string | null }> }>('/api/codespaces')).codespaces[0].machineId, csId);

  // A plain paired machine cannot run the quality check (it would run on this computer instead).
  const plain = (await request<{ machine: PublicMachine }>('/api/machines', 'POST', { name: 'Plain box' }, undefined, 201)).machine;
  const refused = await request<{ error: string }>('/api/teams', 'POST', {
    name: 'Plain team', goal: 'x', machineId: plain.id, teammates: [{ name: 'Helper', role: 'Helps' }], checkCommand: 'npm test',
  }, undefined, 400);
  assert.match(refused.error, /quality check runs on this computer or in a codespace/);
  await request(`/api/machines/${plain.id}`, 'DELETE');

  // A team that runs in the codespace: every member lives there and works in the repo.
  const created = await request<{ lead: string; teammates: string[]; hub: { id: string; project_dir?: string } }>('/api/teams', 'POST', {
    name: 'Cloud team', goal: 'Fix the docs', machineId: csId,
    teammates: [{ name: 'Writer', role: 'Writes docs' }],
    checkCommand: 'test -f ok.txt || { echo "missing ok.txt in $(pwd)"; exit 1; }',
  }, undefined, 201);
  const { lead } = created;
  const [writer] = created.teammates;
  const sessions = await request<Array<{ id: string; machine_id: string | null }>>('/api/sessions');
  for (const id of [lead, writer]) assert.equal(sessions.find((s) => s.id === id)?.machine_id, csId);
  const kickoff = await until('lead kickoff runs in the codespace', () => launchesFor(lead)[0]);
  assert.ok(kickoff.cwd.startsWith(path.join(csRoot, 'home')), kickoff.cwd);
  assert.equal((kickoff.whoami as { machine: { name: string } }).machine.name, 'Codespace Demo space');
  const addDir = kickoff.args.indexOf('--add-dir');
  assert.ok(addDir >= 0 && kickoff.args.slice(addDir).includes('/workspaces/demo-repo'), kickoff.args.join(' '));
  const kickoffPrompt = kickoff.args[kickoff.args.indexOf('-p') + 1];
  assert.match(kickoffPrompt, /GitHub codespace "demo-space-abc123"/);
  assert.match(kickoffPrompt, /new branch/);

  // The quality check runs inside the codespace, in the repo.
  const leadToken = tokenIn(kickoff);
  const agentView = await request<{ current: string; machines: Array<{ id: string; codespace: { repoPath: string; startsOnDemand: boolean } | null }> }>('/api/agent/machines', 'GET', undefined, leadToken);
  assert.equal(agentView.current, csId);
  assert.deepEqual(agentView.machines.find((m) => m.id === csId)?.codespace, { name: 'demo-space-abc123', repository: 'octo/demo-repo', repoPath: '/workspaces/demo-repo', startsOnDemand: true });
  const task = (await request<{ task: { id: string } }>(`/api/agent/hubs/${created.hub.id}/tasks`, 'POST',
    { title: 'Fix typo', assignee: writer }, leadToken, 201)).task;
  const writerLaunch = await until('writer wakes in the codespace', () => launchesFor(writer)[0]);
  const writerToken = tokenIn(writerLaunch);
  const doneRoute = `/api/agent/hubs/${created.hub.id}/tasks/${task.id}/done`;
  const failed = await request<{ error: string }>(doneRoute, 'POST', { result: 'Fixed' }, writerToken, 409);
  assert.match(failed.error, /missing ok\.txt/);
  assert.ok(failed.error.includes(repoDir), failed.error);
  fs.writeFileSync(path.join(repoDir, 'ok.txt'), 'ok');
  assert.equal((await request<{ task: { status: string } }>(doneRoute, 'POST', { result: 'Fixed' }, writerToken)).task.status, 'done');
  assert.ok(calls().some((c) => c.args[1] === 'ssh' && /^bash -lc .*cd .*\/workspaces\/demo-repo.* && test -f ok\.txt/.test(c.args.at(-1)!)));

  // Disconnect: the link and the runner inside stop, and the machine is offline at once.
  const firstRunner = runnerPid(csId);
  assert.ok(firstRunner > 0 && alive(firstRunner), `runner ${firstRunner}: ${JSON.stringify((await machine(csId))?.codespace)}\n${serverLog.slice(-1500)}`);
  await request(`/api/codespaces/${csId}/disconnect`, 'POST');
  await until('link off', async () => {
    const m = await machine(csId);
    return !m?.online && m?.codespace?.link === 'off';
  });
  await until('runner in the codespace stopped', () => !alive(firstRunner));

  // New work for a member wakes the codespace again.
  const writerRuns = launchesFor(writer).length;
  await request(`/api/hubs/${created.hub.id}/posts`, 'POST', { body: 'One more fix please', to: [writer] }, undefined, 201);
  await until('writer woken after reconnecting', () => launchesFor(writer).length > writerRuns, 45000);
  assert.equal((await machine(csId))!.codespace!.link, 'online');
  const secondRunner = runnerPid(csId);
  assert.ok(secondRunner > 0 && secondRunner !== firstRunner);

  // With nothing to do, the link closes by itself.
  await until('idle link closes', async () => (await machine(csId))?.codespace?.link === 'off', 45000);
  await until('idle runner stopped', () => !alive(secondRunner));

  // Problems inside the codespace show as a plain message.
  fs.writeFileSync(path.join(ghDir, 'fail-ssh'), 'AI_SPACE_ERROR: Node.js is not installed in this codespace.');
  await request(`/api/codespaces/${csId}/connect`, 'POST');
  const broken = await until('error shown', async () => {
    const m = await machine(csId);
    return m?.codespace?.error ? m.codespace : null;
  });
  assert.equal(broken.error, 'Node.js is not installed in this codespace.');
  assert.notEqual(broken.link, 'online');
  await request(`/api/codespaces/${csId}/disconnect`, 'POST');
  fs.rmSync(path.join(ghDir, 'fail-ssh'));

  // Stop asks GitHub to stop the codespace.
  const stopped = await request<{ machine: PublicMachine }>(`/api/codespaces/${csId}/stop`, 'POST');
  assert.equal(stopped.machine.codespace?.state, 'Shutdown');
  assert.equal(stopped.machine.codespace?.link, 'off');
  assert.ok(calls().some((c) => c.args.join(' ') === 'codespace stop -c demo-space-abc123'));

  // gh errors turn into the fix to run.
  fs.writeFileSync(path.join(ghDir, 'fail-list'), 'HTTP 403: Must have admin rights; needs the codespace scope');
  const noScope = await request<{ available: boolean; error: string }>('/api/codespaces');
  assert.equal(noScope.available, false);
  assert.match(noScope.error, /gh auth refresh -h github\.com -s codespace/);
  fs.rmSync(path.join(ghDir, 'fail-list'));

  // Removing the machine forgets the codespace (it is not deleted on GitHub).
  await request(`/api/machines/${csId}`, 'DELETE');
  assert.equal((await request<{ codespaces: Array<{ machineId: string | null }> }>('/api/codespaces')).codespaces[0].machineId, null);
  assert.ok(!calls().some((c) => c.args[1] === 'delete'));

  assert.equal(fs.readFileSync(localLog, 'utf8'), '', 'nothing ran on this computer');
  console.log('codespaces tests passed');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopProcess(server);
    fs.rmSync(root, { recursive: true, force: true });
  });
