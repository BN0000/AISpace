import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { MessagingState } from '../src/teamwork/messaging';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-functions-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'function-test-capability-00000000000000001';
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

function tokenFor(id: string): string {
  const instructions = fs.readFileSync(path.join(workspaces, id, 'AGENTS.md'), 'utf8');
  const match = instructions.match(/- Access token: `([^`]+)`/);
  assert.ok(match);
  return match[1];
}



type Call = { by_name: string; ok: number; input: string; output: string | null; error: string | null; version: number };
type FnView = { id: string; name: string; tool_name: string; version: number; input_schema: string; call_count: number; links: { session_id: string }[]; calls: Call[] };
type Run = { ok: boolean; output?: unknown; error?: string; ms: number; version: number };
type Rpc = { jsonrpc: string; id: number; result?: Record<string, any>; error?: { code: number; message: string } };

const wakes = () => fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as { cwd: string; args: string[] });

async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 15000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function mcp(token: string, method: string, params?: unknown, id = 1): Promise<Rpc> {
  const response = await fetch(`${base}/api/agent/mcp`, {
    method: 'POST',
    headers: { 'X-CLI-Manager-Token': token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
  });
  assert.equal(response.status, 200);
  return await response.json() as Rpc;
}

async function main() {
  await start();
  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Fn project' }, undefined, 201);
  const otherTab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Other' }, undefined, 201);
  const make = (name: string, tabId = tab.id) => request<SessionWithAgents>('/api/sessions', 'POST',
    { name, tabId, permission_mode: 'full_access', no_ask_user: 1 }, undefined, 201);
  const caller = await make('Caller');
  const outsider = await make('Outsider');
  const far = await make('Far', otherTab.id);
  const cToken = tokenFor(caller.id);
  const oToken = tokenFor(outsider.id);

  // Create with the default code; bad code or schema is refused.
  const fn = await request<FnView>('/api/functions', 'POST', { name: 'Add numbers', tabId: tab.id, posX: 1, posY: 2 }, undefined, 201);
  assert.equal(fn.tool_name, 'fn_add_numbers');
  assert.equal(fn.version, 1);
  const twin = await request<FnView>('/api/functions', 'POST', { name: 'Add  Numbers!', tabId: tab.id }, undefined, 201);
  assert.equal(twin.tool_name, 'fn_add_numbers_2', 'tool names stay unique in a project');
  await request(`/api/functions/${twin.id}`, 'DELETE');
  await request('/api/functions', 'POST', { name: 'Broken', tabId: tab.id, code: 'function main( {' }, undefined, 400);
  await request('/api/functions', 'POST', { name: 'Bad schema', tabId: tab.id, input_schema: '{"type":"string"}' }, undefined, 400);

  // The user's test run.
  const run = await request<Run>(`/api/functions/${fn.id}/run`, 'POST', { input: { a: 2, b: 3 } });
  assert.deepEqual(run, { ok: true, output: { sum: 5 }, ms: run.ms, version: 1 });

  // Not deterministic, slow, async or too big: refused with a clear error.
  const tryCode = async (code: string, input: unknown = {}) => {
    await request(`/api/functions/${fn.id}`, 'PATCH', { code });
    return request<Run>(`/api/functions/${fn.id}/run`, 'POST', { input });
  };
  assert.match((await tryCode('function main() { return Math.random(); }')).error!, /Math\.random is not allowed/);
  assert.match((await tryCode('function main() { return Date.now(); }')).error!, /Date\.now is not allowed/);
  assert.match((await tryCode('function main() { return new Date().toISOString(); }')).error!, /Date is not allowed/);
  assert.match((await tryCode('function main() { return new Intl.DateTimeFormat().format(); }')).error!, /Intl\.DateTimeFormat is not allowed/);
  assert.match((await tryCode('function main() { return eval("1+1"); }')).error!, /eval and new Function are not allowed/);
  assert.match((await tryCode('function main() { return typeof require + typeof process + typeof setTimeout + typeof fetch; }')).output as string, /^(undefined){4}$/);
  assert.match((await tryCode('function main() { return this.constructor.constructor("return process")(); }')).error!, /not allowed/);
  assert.match((await tryCode('async function main() { return 1; }')).error!, /not a Promise/);
  assert.match((await tryCode('function main() { while (true) {} }')).error!, /longer than 2 seconds/);
  assert.match((await tryCode('function main() { return "x".repeat(300000); }')).error!, /output is too big/);
  assert.match((await tryCode('function main(input) { return input.a.b; }')).error!, /TypeError: .*\(line 1\)/);
  assert.match((await tryCode('const x = 1;')).error!, /Define function main/);
  // State never carries over between calls.
  assert.deepEqual((await tryCode('var n = (globalThis.n || 0) + 1; globalThis.n = n; function main() { return n; }')).output, 1);
  assert.deepEqual((await request<Run>(`/api/functions/${fn.id}/run`, 'POST', { input: {} })).output, 1);
  // The runner recovers after a timeout.
  assert.deepEqual((await tryCode('function main(input) { return { sum: input.a + input.b }; }', { a: 1, b: 1 })).output, { sum: 2 });

  // A schema checks the input; code and schema edits bump the version.
  const before = (await request<FnView>(`/api/functions/${fn.id}`)).version;
  const schema = JSON.stringify({ type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] });
  const saved = await request<FnView>(`/api/functions/${fn.id}`, 'PATCH', { input_schema: schema, description: 'Adds a and b.' });
  assert.equal(saved.version, before + 1);
  assert.match((await request<Run>(`/api/functions/${fn.id}/run`, 'POST', { input: { a: 1 } })).error!, /input\.b is required/);
  assert.match((await request<Run>(`/api/functions/${fn.id}/run`, 'POST', { input: { a: 1, b: 'x' } })).error!, /input\.b must be number/);
  assert.equal((await request<FnView>(`/api/functions/${fn.id}`, 'PATCH', { posX: 50 })).version, saved.version, 'moving keeps the version');

  // Links: same project, not documents.
  await request(`/api/functions/${fn.id}/links`, 'POST', { sessionId: far.id }, undefined, 400);
  await request(`/api/functions/${fn.id}/links`, 'POST', { sessionId: caller.id }, undefined, 201);

  // Agents see and call only what they are linked to.
  assert.deepEqual((await request<{ functions: unknown[] }>('/api/agent/functions', 'GET', undefined, oToken)).functions, []);
  await request(`/api/agent/functions/${fn.id}/call`, 'POST', { input: { a: 1, b: 2 } }, oToken, 404);
  const listed = await request<{ functions: { tool_name: string; input_schema: { required: string[] } }[] }>('/api/agent/functions', 'GET', undefined, cToken);
  assert.equal(listed.functions[0].tool_name, 'fn_add_numbers');
  assert.deepEqual(listed.functions[0].input_schema.required, ['a', 'b']);
  assert.deepEqual(await request<Run>('/api/agent/functions/fn_add_numbers/call', 'POST', { input: { a: 4, b: 5 } }, cToken).then((r) => r.output), { sum: 9 });
  await request(`/api/agent/functions/${fn.id}/call`, 'POST', { input: { a: 4 } }, cToken, 422);
  // Agents cannot edit code.
  const edit = await fetch(`${base}/api/agent/functions/${fn.id}`, { method: 'PATCH', headers: { 'X-CLI-Manager-Token': cToken, 'Content-Type': 'application/json' }, body: '{"code":"function main() { return 0; }"}' });
  assert.equal(edit.status, 404);

  // MCP: one tool per linked function plus list/call helpers.
  const init = await mcp(cToken, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result!.serverInfo.name, 'ai-space');
  assert.equal(init.result!.protocolVersion, '2025-06-18');
  const note = await fetch(`${base}/api/agent/mcp`, { method: 'POST', headers: { 'X-CLI-Manager-Token': cToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(note.status, 202);
  const tools = (await mcp(cToken, 'tools/list')).result!.tools as { name: string; inputSchema: { required?: string[] } }[];
  assert.deepEqual(tools.map((tool) => tool.name), ['fn_add_numbers', 'list_functions', 'call_function']);
  assert.deepEqual(tools[0].inputSchema.required, ['a', 'b']);
  const called = await mcp(cToken, 'tools/call', { name: 'fn_add_numbers', arguments: { a: 10, b: 32 } });
  assert.equal(called.result!.isError, false);
  assert.deepEqual(JSON.parse(called.result!.content[0].text), { sum: 42 });
  const viaGeneric = await mcp(cToken, 'tools/call', { name: 'call_function', arguments: { function: 'Add numbers', input: { a: 1, b: 1 } } });
  assert.deepEqual(JSON.parse(viaGeneric.result!.content[0].text), { sum: 2 });
  const badInput = await mcp(cToken, 'tools/call', { name: 'fn_add_numbers', arguments: { a: 1 } });
  assert.equal(badInput.result!.isError, true);
  assert.match(badInput.result!.content[0].text, /input\.b is required/);
  assert.equal((await mcp(oToken, 'tools/call', { name: 'fn_add_numbers', arguments: { a: 1, b: 1 } })).error!.code, -32602);
  assert.deepEqual((await mcp(oToken, 'tools/list')).result!.tools.map((tool: { name: string }) => tool.name), ['list_functions', 'call_function']);
  const noToken = await fetch(`${base}/api/agent/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  assert.equal(noToken.status, 401);
  assert.equal((await fetch(`${base}/api/agent/mcp`, { headers: { 'X-CLI-Manager-Token': cToken } })).status, 405);

  // The call log records who called, with which version.
  const logged = await request<FnView>(`/api/functions/${fn.id}`);
  assert.equal(logged.calls[0].by_name, 'Caller');
  assert.equal(logged.calls[0].ok, 0);
  assert.equal(logged.calls[1].output, '{"sum":2}');
  assert.equal(logged.calls[1].version, saved.version);
  assert.ok(logged.call_count >= 20);
  assert.ok(((await request<{ functions: FnView[] }>('/api/messaging')).functions ?? []).some((entry) => entry.id === fn.id));

  // A linked session's launches carry the MCP plugin; unlinked ones do not.
  const pluginDir = path.join(workspaces, caller.id, '.github', 'ai-space', 'mcp-plugin');
  await request('/api/messaging/messages', 'POST', { to: caller.id, body: 'wake up' }, undefined, 201);
  const wake = await until('caller wake', async () => wakes().find((entry) => entry.cwd === fs.realpathSync(path.join(workspaces, caller.id))));
  const dirIndex = wake.args.indexOf(pluginDir);
  assert.ok(dirIndex > 0 && wake.args[dirIndex - 1] === '--plugin-dir', `plugin dir in ${wake.args.join(' ')}`);
  const config = JSON.parse(fs.readFileSync(path.join(pluginDir, '.mcp.json'), 'utf8'));
  assert.match(config.mcpServers['ai-space'].url, /\/api\/agent\/mcp$/);
  assert.equal(config.mcpServers['ai-space'].headers['X-CLI-Manager-Token'], cToken);
  assert.equal(fs.statSync(path.join(pluginDir, '.mcp.json')).mode & 0o077, 0, 'only the user can read the token');
  assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).name, 'ai-space-functions');
  await request(`/api/functions/${fn.id}/links/${caller.id}`, 'DELETE');
  const count = wakes().length;
  await request('/api/messaging/messages', 'POST', { to: caller.id, body: 'again' }, undefined, 201);
  const second = await until('second wake', async () => wakes().length > count && wakes()[wakes().length - 1]);
  assert.ok(!second.args.includes(pluginDir), 'unlinked sessions launch without it');
  assert.equal(fs.existsSync(pluginDir), false);

  // Deleting the function or closing the project removes it.
  await request(`/api/functions/${fn.id}`, 'DELETE');
  await request(`/api/functions/${fn.id}`, 'GET', undefined, undefined, 404);
  const last = await request<FnView>('/api/functions', 'POST', { name: 'Last', tabId: tab.id }, undefined, 201);
  await request(`/api/tabs/${tab.id}`, 'DELETE', { sessionAction: 'terminate' });
  await request(`/api/functions/${last.id}`, 'GET', undefined, undefined, 404);

  console.log('function tests passed');
}

main().then(
  async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stop(); console.error(error); process.exitCode = 1; }
);
