import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import { checkSqlServerReadOnly } from '../src/nodes/databases/remote-db-engines';

/**
 * Remote databases. Always runs: connections, secrets, nodes, access and space files.
 * Live queries run too when AI_SPACE_TEST_REMOTE_DBS holds a JSON list of servers, like
 * [{"engine":"postgres","host":"127.0.0.1","port":15432,"username":"postgres","password":"…","database":"postgres","tls":"off"}].
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-remote-db-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const dataDir = path.join(root, 'data');
const capability = 'remote-db-test-capability-00000000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
let child: ChildProcess | undefined;
let base = '';

async function start(extraEnv: Record<string, string> = {}) {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
      CLI_MANAGER_DATA_DIR: dataDir,
      CLI_MANAGER_DATABASES_DIR: path.join(root, 'databases'),
      CLI_MANAGER_SECRET_STORE: 'file',
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      CLI_MANAGER_DEVTUNNEL: '/usr/bin/false',
      ...extraEnv,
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
    child!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}):\n${log}`)); });
  });
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
  const timer = setTimeout(() => child?.kill('SIGKILL'), 5000);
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
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${route}: ${text}`);
  return JSON.parse(text) as T;
}

function tokenFor(id: string): string {
  const match = fs.readFileSync(path.join(workspaces, id, 'AGENTS.md'), 'utf8').match(/- Access token: `([^`]+)`/);
  assert.ok(match);
  return match[1];
}

type Live = { engine: 'postgres' | 'mysql' | 'sqlserver'; host: string; port: number; username: string; password: string; database: string; tls: string };

function sqlServerGuard() {
  const refused = (sql: string) => assert.throws(() => checkSqlServerReadOnly(sql), undefined, sql);
  checkSqlServerReadOnly('SELECT * FROM t');
  checkSqlServerReadOnly("WITH x AS (SELECT 1 AS a) SELECT a, 'DELETE this' AS note FROM x -- DROP in a comment");
  checkSqlServerReadOnly('SELECT [update], [delete] FROM [insert]');
  refused('DELETE FROM t');
  refused('SELECT 1; DROP TABLE t');
  refused('SELECT * INTO copy FROM t');
  refused('EXEC sp_who');
  refused('WITH x AS (SELECT 1 AS a) UPDATE t SET a = 1');
  refused('SELECT 1 COMMIT');
}

async function main() {
  sqlServerGuard();
  await start({ AI_SPACE_TEST_DB_PASSWORD: 'from-env-var' });
  const secretsFile = path.join(dataDir, 'secrets.json');

  // Validation.
  const bad = (body: Record<string, unknown>, expected = 400) => request('/api/remote-databases', 'POST', body, undefined, expected);
  await bad({ name: 'x', engine: 'oracle', host: 'h', username: 'u', password: 'p' });
  await bad({ name: 'x', engine: 'postgres', host: 'bad host; rm -rf', username: 'u', password: 'p' });
  await bad({ name: 'x', engine: 'postgres', host: 'h', port: 70000, username: 'u', password: 'p' });
  await bad({ name: 'x', engine: 'postgres', host: 'h', username: 'u' });
  await bad({ name: 'x', engine: 'postgres', host: 'h', password: 'p' });
  await bad({ name: 'x', engine: 'mysql', host: 'h', auth: 'entra' });
  await bad({ name: 'x', engine: 'postgres', host: 'h', username: 'u', auth: 'env', envVar: 'NOT VALID' });

  // A connection nobody is listening on: its password stays on the server.
  const password = `S3cret "pass" ${Date.now()}`;
  const dead = await request('/api/remote-databases', 'POST', {
    name: 'Dead', engine: 'postgres', host: '127.0.0.1', port: 1, database: 'app', username: 'reader', password, tls: 'off',
  }, undefined, 201);
  assert.equal(dead.read_only, true, 'read-only by default');
  assert.equal(dead.has_password, true);
  assert.equal(dead.secret_store, 'a private file on this computer');
  await bad({ name: 'dead', engine: 'mysql', host: 'h', username: 'u', password: 'p' }, 409);
  const list = await request<{ remoteDatabases: unknown[] }>('/api/remote-databases');
  const state = await request<{ remoteDatabases: unknown[] }>('/api/messaging');
  for (const shown of [JSON.stringify(dead), JSON.stringify(list), JSON.stringify(state)]) assert.ok(!shown.includes(password), 'the password is never sent');
  assert.equal(state.remoteDatabases.length, 1, 'connections are in the messaging state');
  assert.equal(fs.statSync(secretsFile).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(secretsFile, 'utf8').includes(JSON.stringify(password).slice(1, -1)));
  const checked = await request(`/api/remote-databases/${dead.id}/check`, 'POST');
  assert.equal(checked.check.ok, false);
  assert.match(checked.check.message, /connection refused/);
  assert.equal(checked.last_check_ok, false);
  // A bad edit is refused before anything happens to the saved password.
  const savedPassword = () => fs.readFileSync(secretsFile, 'utf8').includes(JSON.stringify(password).slice(1, -1));
  await request(`/api/remote-databases/${dead.id}`, 'PATCH', { auth: 'env', envVar: '' }, undefined, 400);
  await request(`/api/remote-databases/${dead.id}`, 'PATCH', { auth: 'env', envVar: 'GOOD_NAME', host: 'bad host;' }, undefined, 400);
  assert.ok(savedPassword(), 'a refused edit keeps the password');
  await bad({ name: 'Bad host', engine: 'postgres', host: 'bad host;', username: 'u', password: 'leftover-pass' });
  assert.ok(!fs.readFileSync(secretsFile, 'utf8').includes('leftover-pass'), 'a refused connection leaves no password behind');

  // A connection reading its password from an environment variable.
  const envConn = await request('/api/remote-databases', 'POST', {
    name: 'From env', engine: 'mysql', host: 'db.example.com', username: 'u', auth: 'env', envVar: 'AI_SPACE_TEST_DB_PASSWORD',
  }, undefined, 201);
  assert.equal(envConn.has_password, false);
  assert.equal(envConn.env_var, 'AI_SPACE_TEST_DB_PASSWORD');

  // A remote node on a map.
  const tab = await request('/api/tabs', 'POST', { name: 'Remote project' }, undefined, 201);
  const writer = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Writer', tabId: tab.id }, undefined, 201);
  const wToken = tokenFor(writer.id);
  await request('/api/databases', 'POST', { name: 'Nope', tabId: tab.id, remoteId: 'missing' }, undefined, 404);
  const node = await request('/api/databases', 'POST', { name: 'Warehouse', tabId: tab.id, remoteId: dead.id }, undefined, 201);
  assert.equal(node.kind, 'remote');
  assert.equal(node.remote.name, 'Dead');
  assert.equal(node.remote.engine, 'postgres');
  assert.ok(!JSON.stringify(node).includes(password));
  assert.equal(fs.existsSync(path.join(root, 'databases', `${node.id}.sqlite`)), false, 'a remote node has no file');
  await request(`/api/databases/${node.id}/links`, 'POST', { sessionId: writer.id, access: 'write' }, undefined, 201);
  const mine = await request<{ databases: Record<string, any>[] }>('/api/agent/databases', 'GET', undefined, wToken);
  assert.equal(mine.databases[0].kind, 'remote');
  assert.equal(mine.databases[0].dialect, 'PostgreSQL');
  assert.equal(mine.databases[0].your_access, 'read', 'a read-only connection makes writers readers');
  const failed = await request(`/api/agent/databases/${node.id}/query`, 'POST', { sql: 'SELECT 1' }, wToken, 400);
  assert.match(failed.error, /connection refused/);
  assert.ok(!failed.error.includes(password));
  await request(`/api/agent/databases/${node.id}/query`, 'POST', { sql: 'INSERT INTO t VALUES (?)', many: [[1]] }, wToken, 400);
  await request(`/api/databases/${node.id}/download`, 'GET', undefined, undefined, 409);
  const local = await request('/api/databases', 'POST', { name: 'Local', tabId: tab.id }, undefined, 201);
  await request(`/api/databases/${local.id}`, 'PATCH', { remoteId: dead.id }, undefined, 400);
  const logged = await request(`/api/databases/${node.id}`);
  assert.equal(logged.queries[0].ok, 0, 'failed remote queries are logged');

  // Space files keep only the connection's name.
  const file = await request<Record<string, any>>(`/api/tabs/${tab.id}/export`, 'POST', {});
  const exported = JSON.stringify(file);
  assert.ok(!exported.includes(password) && !exported.includes('127.0.0.1') && !exported.includes('reader'), 'no host, user or password in the file');
  assert.deepEqual(file.databases.find((d: { name: string }) => d.name === 'Warehouse').remote, { engine: 'postgres', connection: 'Dead' });
  const imported = await request<{ id: string; notes: string[] }>('/api/tabs/import', 'POST', file, undefined, 201);
  const all = await request<Record<string, any>[]>('/api/databases');
  const copy = all.find((d) => d.tab_id === imported.id && d.name === 'Warehouse')!;
  assert.equal(copy.kind, 'remote');
  assert.equal(copy.remote_id, dead.id, 'matched by name');
  const renamed = structuredClone(file);
  renamed.databases.find((d: { name: string }) => d.name === 'Warehouse').remote.connection = 'Elsewhere';
  const orphaned = await request<{ id: string; notes: string[] }>('/api/tabs/import', 'POST', renamed, undefined, 201);
  assert.ok(orphaned.notes.some((note) => note.includes('Elsewhere')), 'the user is told to add the connection');
  const waiting = (await request<Record<string, any>[]>('/api/databases')).find((d) => d.tab_id === orphaned.id && d.name === 'Warehouse')!;
  assert.equal(waiting.remote_id, null);
  const unconnected = await request(`/api/databases/${waiting.id}/query`, 'POST', { sql: 'SELECT 1' }, undefined, 409);
  assert.match(unconnected.error, /not connected/);
  await request(`/api/databases/${waiting.id}`, 'PATCH', { remoteId: envConn.id });
  assert.equal((await request(`/api/databases/${waiting.id}`)).remote.engine, 'mysql');

  // Removing a connection leaves its nodes waiting and deletes the password.
  await request(`/api/remote-databases/${dead.id}`, 'DELETE');
  assert.equal((await request(`/api/databases/${node.id}`)).remote_id, null);
  assert.ok(!fs.readFileSync(secretsFile, 'utf8').includes('remote-db-' + dead.id));

  // Live servers.
  const live = JSON.parse(process.env.AI_SPACE_TEST_REMOTE_DBS || '[]') as Live[];
  for (const server of live) {
    const label = server.engine;
    const conn = await request('/api/remote-databases', 'POST', { name: `Live ${label}`, ...server }, undefined, 201);
    const ok = await request(`/api/remote-databases/${conn.id}/check`, 'POST');
    assert.equal(ok.check.ok, true, `${label}: ${ok.check.message}`);
    const liveNode = await request('/api/databases', 'POST', { name: `Live ${label}`, tabId: tab.id, remoteId: conn.id }, undefined, 201);
    await request(`/api/databases/${liveNode.id}/links`, 'POST', { sessionId: writer.id, access: 'write' }, undefined, 201);
    const q = (sql: string, params?: unknown, expected = 200, token: string | null = wToken) =>
      request(`/api/${token ? 'agent/' : ''}databases/${liveNode.id}/query`, 'POST', { sql, ...(params === undefined ? {} : { params }) }, token ?? undefined, expected);
    const table = `ai_space_test_${label}`;
    const text = label === 'sqlserver' ? 'NVARCHAR(100)' : 'VARCHAR(100)';
    const p = (n: number) => (label === 'postgres' ? `$${n}` : label === 'mysql' ? '?' : `@p${n}`);
    // Read-only: the writer is treated as a reader.
    await q(`CREATE TABLE ${table} (id INT PRIMARY KEY, name ${text})`, undefined, 400);
    // Writable connection: the writer can write, a reader link still cannot.
    await request(`/api/remote-databases/${conn.id}`, 'PATCH', { readOnly: false });
    await q(`DROP TABLE IF EXISTS ${table}`);
    await q(`CREATE TABLE ${table} (id INT PRIMARY KEY, name ${text})`);
    const inserted = await q(`INSERT INTO ${table} (id, name) VALUES (${p(1)}, ${p(2)})`, [1, "it's"]);
    assert.equal(inserted.changes, 1);
    await q(`INSERT INTO ${table} (id, name) VALUES (2, 'two')`);
    const rows = await q(`SELECT id, name FROM ${table} WHERE id >= ${p(1)} ORDER BY id`, [1], 200, null);
    assert.deepEqual(rows.rows, [{ id: 1, name: "it's" }, { id: 2, name: 'two' }]);
    const capped = await request(`/api/databases/${liveNode.id}/query`, 'POST', { sql: `SELECT id FROM ${table}`, maxRows: 1 });
    assert.equal(capped.truncated, true);
    await request(`/api/databases/${liveNode.id}/links`, 'POST', { sessionId: writer.id, access: 'read' }, undefined, 201);
    await q(`DELETE FROM ${table}`, undefined, 400);
    const schema = await request<{ tables: { name: string; columns: { name: string }[] }[] }>(`/api/databases/${liveNode.id}/schema`);
    assert.deepEqual(schema.tables.find((t) => t.name === table)?.columns.map((c) => c.name), ['id', 'name']);
    await request(`/api/databases/${liveNode.id}/query`, 'POST', { sql: `DROP TABLE ${table}` });
    console.log(`  live ${label}: ok`);
  }

  console.log(`remote database tests passed${live.length ? ` (live: ${live.map((s) => s.engine).join(', ')})` : ''}`);
}

main().then(
  async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stop(); console.error(error); process.exitCode = 1; }
);
