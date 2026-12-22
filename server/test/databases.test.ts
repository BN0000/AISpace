import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { MessagingState } from '../src/teamwork/messaging';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-databases-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'database-test-capability-0000000000000001';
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


type Link = { session_id: string; access: string };
type DbView = { id: string; name: string; table_count: number; row_count: number; size_bytes: number; tables: { name: string; rows: number | null }[]; links: Link[]; queries: { by_name: string; ok: number; summary: string }[] };
type Rows = { kind: 'rows'; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean };
type Run = { kind: 'run' | 'script'; changes: number; last_insert_rowid?: number | null };
type Schema = { tables: { name: string; rows: number | null; columns: { name: string }[]; indexes: { name: string; unique: boolean; columns: string[] }[] }[] };

async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 10000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function main() {
  await start();
  const dir = path.join(root, 'databases');
  const marker = path.join(dir, '.owner');
  const orphan = path.join(dir, '00000000-0000-4000-8000-000000000000.sqlite');
  // Files another AI Space put in a shared folder are never removed.
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(orphan, '');
  await stop();
  await start();
  assert.ok(fs.existsSync(orphan), 'unknown files in an unclaimed folder are kept');
  assert.equal(fs.existsSync(marker), false, 'a folder with unknown files is not claimed');
  const otherAppDb = path.join(root, 'other-app.db');
  fs.writeFileSync(otherAppDb, '');
  fs.writeFileSync(marker, `${otherAppDb}\n`);
  await stop();
  await start();
  assert.ok(fs.existsSync(orphan), "files in another AI Space's folder are kept");
  // A file left behind by one of this app's deleted databases is removed at startup.
  fs.writeFileSync(marker, `${fs.realpathSync(path.join(root, 'test.db'))}\n`);
  await stop();
  await start();
  assert.equal(fs.existsSync(orphan), false, 'orphan files are swept on start');
  fs.rmSync(marker);

  const tab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'DB project' }, undefined, 201);
  const otherTab = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Other' }, undefined, 201);
  const make = (name: string, tabId = tab.id) => request<SessionWithAgents>('/api/sessions', 'POST', { name, tabId }, undefined, 201);
  const writer = await make('Writer');
  const reader = await make('Reader');
  const outsider = await make('Outsider');
  const far = await make('Far', otherTab.id);
  const wToken = tokenFor(writer.id);
  const rToken = tokenFor(reader.id);
  const oToken = tokenFor(outsider.id);

  const created = await request<DbView>('/api/databases', 'POST', { name: 'Findings', tabId: tab.id, posX: 10, posY: 20 }, undefined, 201);
  const file = path.join(dir, `${created.id}.sqlite`);
  assert.ok(fs.existsSync(file), 'the SQLite file is created');
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), fs.realpathSync(path.join(root, 'test.db')), 'creating a database claims the folder');
  await request(`/api/databases/${created.id}/links`, 'POST', { sessionId: writer.id, access: 'write' }, undefined, 201);
  await request(`/api/databases/${created.id}/links`, 'POST', { sessionId: reader.id, access: 'read' }, undefined, 201);
  await request(`/api/databases/${created.id}/links`, 'POST', { sessionId: reader.id, access: 'admin' }, undefined, 400);
  await request(`/api/databases/${created.id}/links`, 'POST', { sessionId: far.id, access: 'read' }, undefined, 400);
  const state = await request<MessagingState>('/api/messaging');
  assert.ok((state.databases as DbView[]).some((db) => db.id === created.id), 'databases are in the messaging state');

  // The writer builds a table with an index in one script, then inserts many rows.
  const q = (token: string | undefined, body: Record<string, unknown>, expected = 200) =>
    token ? request<Rows & Run>(`/api/agent/databases/${created.id}/query`, 'POST', body, token, expected)
      : request<Rows & Run>(`/api/databases/${created.id}/query`, 'POST', body, undefined, expected);
  const script = await q(wToken, { sql: `
    CREATE TABLE bugs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, area TEXT, sev INTEGER);
    CREATE INDEX idx_bugs_area ON bugs(area); -- an index; ATTACH in a comment is fine
  ` });
  assert.equal(script.kind, 'script');
  const many = await q(wToken, { sql: 'INSERT INTO bugs (title, area, sev) VALUES (?, ?, ?)', many: [['crash', 'ui', 1], ['slow', 'server', 2], ["it's 'quoted'", 'ui', 3]] });
  assert.equal(many.changes, 3);
  const one = await q(wToken, { sql: 'INSERT INTO bugs (title, area, sev) VALUES (:title, :area, :sev)', params: { title: 'leak', area: 'server', sev: true } });
  assert.equal(one.kind, 'run');
  assert.equal(one.last_insert_rowid, 4);
  const select = await q(rToken, { sql: 'SELECT area, COUNT(*) AS n FROM bugs WHERE sev >= ? GROUP BY area ORDER BY area', params: [1] });
  assert.deepEqual(select.columns, ['area', 'n']);
  assert.deepEqual(select.rows, [{ area: 'server', n: 2 }, { area: 'ui', n: 2 }]);
  const plan = await q(rToken, { sql: "EXPLAIN QUERY PLAN SELECT * FROM bugs WHERE area = 'ui'" });
  assert.match(JSON.stringify(plan.rows), /idx_bugs_area/, 'the index is used');
  const capped = await q(rToken, { sql: 'SELECT * FROM bugs', maxRows: 2 });
  assert.equal(capped.rows.length, 2);
  assert.equal(capped.truncated, true);

  // Readers cannot write, in any form.
  await q(rToken, { sql: "INSERT INTO bugs (title) VALUES ('nope')" }, 400);
  await q(rToken, { sql: 'DELETE FROM bugs; SELECT 1;' }, 400);
  await q(rToken, { sql: 'CREATE TABLE x (a)' }, 400);
  // Dangerous SQL is refused for everyone, but words inside strings are fine.
  await q(undefined, { sql: `ATTACH DATABASE '${path.join(root, 'evil.db')}' AS evil` }, 400);
  await q(wToken, { sql: "VACUUM INTO '/tmp/copy.db'" }, 400);
  await q(wToken, { sql: "SELECT load_extension('x')" }, 400);
  await q(wToken, { sql: 'PRAGMA writable_schema = ON' }, 400);
  await q(wToken, { sql: 'PRAGMA journal_mode = DELETE' }, 400);
  assert.equal(fs.existsSync(path.join(root, 'evil.db')), false);
  assert.equal((await q(wToken, { sql: "SELECT 'please ATTACH this' AS t" })).rows[0].t, 'please ATTACH this');
  assert.equal((await q(wToken, { sql: 'PRAGMA user_version = 3' })).kind, 'run');
  assert.ok((await q(rToken, { sql: 'PRAGMA table_info(bugs)' })).rows.length === 4);
  await q(wToken, { sql: 'SELECT * FROM missing_table' }, 400);
  await q(wToken, { sql: 'SELECT ?', params: [{ nested: true }] }, 400);

  // Strangers cannot see or use it.
  assert.equal((await request<{ databases: unknown[] }>('/api/agent/databases', 'GET', undefined, oToken)).databases.length, 0);
  await request(`/api/agent/databases/${created.id}/query`, 'POST', { sql: 'SELECT 1' }, oToken, 404);
  await request(`/api/agent/databases/${created.id}`, 'GET', undefined, oToken, 404);
  const mine = await request<{ databases: { id: string; your_access: string }[] }>('/api/agent/databases', 'GET', undefined, rToken);
  assert.equal(mine.databases[0].your_access, 'read');

  // A runaway query is stopped without freezing the server, and the next query works.
  const started = Date.now();
  await q(undefined, {}, 400);
  const runaway = fetch(`${base}/api/agent/databases/${created.id}/query`, {
    method: 'POST',
    headers: { 'X-CLI-Manager-Token': rToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c' }),
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const healthStart = Date.now();
  await request('/api/tabs');
  assert.ok(Date.now() - healthStart < 1000, 'the server answers while a query runs');
  const stopped = await runaway;
  assert.equal(stopped.status, 408);
  assert.match((await stopped.json() as { error: string }).error, /stopped/);
  assert.ok(Date.now() - started < 15000);
  assert.equal((await q(rToken, { sql: 'SELECT COUNT(*) AS n FROM bugs' })).rows[0].n, 4, 'queries work after a timeout');

  // Schema and the card's stats.
  const schema = await request<Schema & { tables: { name: string }[] }>(`/api/agent/databases/${created.id}`, 'GET', undefined, wToken);
  const bugs = schema.tables.find((table) => table.name === 'bugs')!;
  assert.equal(bugs.rows, 4);
  assert.deepEqual(bugs.columns.map((column) => column.name), ['id', 'title', 'area', 'sev']);
  assert.deepEqual(bugs.indexes.map((index) => [index.name, index.columns]), [['idx_bugs_area', ['area']]]);
  const view = await until('stats on the card', async () => {
    const current = await request<DbView>(`/api/databases/${created.id}`);
    return current.row_count === 4 && current.table_count === 1 ? current : null;
  });
  assert.ok(view.size_bytes > 0);
  assert.ok(view.queries.some((entry) => entry.by_name === 'Reader' && entry.ok === 0), 'failed queries are logged');

  // The download is a real SQLite file with the data.
  const download = await fetch(`${base}/api/databases/${created.id}/download`, { headers: { 'X-CLI-Manager-Capability': capability } });
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.equal(bytes.subarray(0, 15).toString(), 'SQLite format 3');
  const copy = path.join(root, 'copy.sqlite');
  fs.writeFileSync(copy, bytes);
  const Database = (await import('better-sqlite3')).default;
  const opened = new Database(copy, { readonly: true });
  assert.equal((opened.prepare('SELECT COUNT(*) AS n FROM bugs').get() as { n: number }).n, 4);
  opened.close();

  // An agent creates a database linked to itself.
  await request('/api/agent/databases', 'POST', { name: 'Scratch', readers: [reader.id] }, wToken, 403);
  const agentDb = await request<{ id: string; your_access: string; writers: string[] }>('/api/agent/databases', 'POST', { name: 'Scratch' }, wToken, 201);
  assert.equal(agentDb.your_access, 'write');
  assert.deepEqual(agentDb.writers, ['Writer']);
  const agentRow = await request<DbView & { tab_id: string; created_by_session_id: string }>(`/api/databases/${agentDb.id}`);
  assert.equal(agentRow.tab_id, tab.id);
  assert.equal(agentRow.created_by_session_id, writer.id);

  // Deleting a session removes its links; deleting the database removes its files.
  await request(`/api/sessions/${reader.id}`, 'DELETE');
  assert.equal((await request<DbView>(`/api/databases/${created.id}`)).links.some((link) => link.session_id === reader.id), false);
  await request(`/api/databases/${created.id}`, 'DELETE');
  assert.equal(fs.existsSync(file), false, 'the file is removed');
  assert.equal(fs.existsSync(`${file}-wal`), false);
  await request(`/api/databases/${created.id}`, 'GET', undefined, undefined, 404);

  // Closing the project removes its databases' files.
  const agentFile = path.join(dir, `${agentDb.id}.sqlite`);
  assert.ok(fs.existsSync(agentFile));
  await request(`/api/sessions/${writer.id}`, 'DELETE');
  await request(`/api/sessions/${outsider.id}`, 'DELETE');
  await request(`/api/tabs/${tab.id}`, 'DELETE', { sessionAction: 'terminate' });
  assert.equal(fs.existsSync(agentFile), false, 'files of a closed project are removed');

  console.log('database tests passed');
}

main().then(
  async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stop(); console.error(error); process.exitCode = 1; }
);
