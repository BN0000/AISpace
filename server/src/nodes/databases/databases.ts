import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { Worker } from 'worker_threads';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDb, getDbPath } from '../../db/db';
import { getSession, getSessionByToken, type SessionWithAgents } from '../sessions/sessions';
import { canSessionsRelate } from '../../relationships/context';
import { cardStyleValue } from '../node-style';
import { recordGraphEvent, type GraphEvent } from '../../agents/graph-events';
import { messagingChanged, setDatabaseProvider, setRemoteDatabaseProvider } from '../../teamwork/messaging';
import { sqlCode } from '../../db/sql-code';
import { ENGINE_LABELS, readRemoteSchema, runRemoteQuery, RemoteDbError, type RemoteEngine } from './remote-db-engines';
import { listRemoteDatabases, RemoteDatabaseError, remoteDatabaseRow, remoteTarget, withRemoteSlot, type RemoteDatabaseRow } from './remote-databases';
import { dataRoot } from '../../db/data-root';

/**
 * Database nodes: a SQLite database on the map that linked sessions share.
 * Unlike the container scratchpad it has tables, indexes and real queries.
 * - session → database: the session can read and write
 * - database → session: the session can only read (its connection is opened read-only)
 * Queries run on a worker thread with a time limit, so a slow query never
 * freezes AI Space; a query that runs too long is stopped.
 *
 * A remote database node (kind 'remote') has no file: it points at a connection
 * from remote-databases.ts and runs the same queries on that server instead.
 */

export class DatabaseError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export type DatabaseAccess = 'read' | 'write';

export type DatabaseKind = 'local' | 'remote';

interface DatabaseRow {
  id: string;
  tab_id: string | null;
  kind: DatabaseKind;
  remote_id: string | null;
  name: string;
  description: string;
  position_x: number;
  position_y: number;
  card_size: string | null;
  card_color: string | null;
  table_count: number;
  row_count: number;
  size_bytes: number;
  tables_json: string;
  last_query_at: string | null;
  last_query_by: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface LinkRow { database_id: string; session_id: string; access: DatabaseAccess; created_at: string }
interface QueryLogRow { id: string; database_id: string; by_name: string; by_session_id: string | null; sql: string; ok: number; summary: string; ms: number; created_at: string }

/** What the map shows about a remote node's connection. Never secrets. */
export interface RemoteSummary {
  id: string; name: string; engine: RemoteEngine; engine_label: string; host: string; port: number | null; database_name: string;
  read_only: boolean; last_check_ok: boolean | null; last_check_message: string | null;
}

export interface DatabaseView extends Omit<DatabaseRow, 'tables_json'> {
  remote: RemoteSummary | null;
  tables: { name: string; type: 'table' | 'view'; rows: number | null }[];
  links: (LinkRow & { session_name: string })[];
  queries: QueryLogRow[];
}

export interface ColumnInfo { name: string; type: string; notnull: boolean; pk: number; default: string | null }
export interface IndexInfo { name: string; unique: boolean; columns: string[]; sql: string | null }
export interface TableInfo { name: string; type: 'table' | 'view'; rows: number | null; sql: string | null; columns: ColumnInfo[]; indexes: IndexInfo[] }
export interface SchemaInfo { tables: TableInfo[]; size_bytes: number }

export type QueryResult =
  | { kind: 'rows'; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number }
  | { kind: 'run'; changes: number; last_insert_rowid: number | null; ms: number }
  | { kind: 'script'; changes: number; ms: number };

const MAX_SQL = 100_000;
const MAX_MANY = 1000;
const DEFAULT_ROWS = 200;
const MAX_ROWS = 1000;
const AGENT_TIMEOUT_MS = 10_000;
/** Remote servers need time to connect and sign in, too. */
const REMOTE_AGENT_TIMEOUT_MS = 20_000;
const USER_TIMEOUT_MS = 30_000;
const MAX_SIZE_BYTES = 1024 * 1024 * 1024;
const KEEP_QUERIES = 100;
const VIEW_QUERIES = 20;
const MAX_DATABASES_PER_TAB = 50;

const db = () => getDb();
const now = () => new Date().toISOString();
function changed(): void { messagingChanged(); }

interface DatabaseHooks { positionBeside(anchor: SessionWithAgents): { posX: number; posY: number } }
let hooks: DatabaseHooks | null = null;

export function databasesDir(): string {
  return process.env.CLI_MANAGER_DATABASES_DIR
    || path.join(dataRoot(), 'databases');
}

function fileOf(id: string): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new DatabaseError('Database not found.', 404);
  return path.join(databasesDir(), `${id}.sqlite`);
}

// ---------------------------------------------------------------------------
// The query worker
// ---------------------------------------------------------------------------

/** Plain JavaScript, so it runs the same under tsx and compiled builds. */
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const Database = require(workerData.driver);
const handles = new Map();

function handle(file, readonly) {
  const key = (readonly ? 'r:' : 'w:') + file;
  const cached = handles.get(key);
  if (cached && cached.open) { handles.delete(key); handles.set(key, cached); return cached; }
  let conn;
  if (readonly) {
    if (!fs.existsSync(file)) handle(file, false);
    conn = new Database(file, { readonly: true, fileMustExist: true });
  } else {
    conn = new Database(file);
    conn.pragma('journal_mode = WAL');
    conn.pragma('foreign_keys = ON');
    conn.pragma('max_page_count = ' + Math.floor(workerData.maxBytes / conn.pragma('page_size', { simple: true })));
  }
  conn.pragma('busy_timeout = 5000');
  handles.set(key, conn);
  while (handles.size > 16) {
    const [oldKey, old] = handles.entries().next().value;
    handles.delete(oldKey);
    try { old.close(); } catch {}
  }
  return conn;
}

function closeFile(file) {
  for (const key of ['r:' + file, 'w:' + file]) {
    const conn = handles.get(key);
    if (conn) { try { conn.close(); } catch {} handles.delete(key); }
  }
}

function clean(row) {
  const out = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (Buffer.isBuffer(value)) out[key] = value.length <= 65536 ? { blob_base64: value.toString('base64') } : { blob_bytes: value.length };
    else if (typeof value === 'bigint') out[key] = Number(value);
    else out[key] = value;
  }
  return out;
}

function bind(params) {
  if (params === undefined || params === null) return [];
  return Array.isArray(params) ? params : [params];
}

function totalChanges(conn) { return conn.prepare('SELECT total_changes() AS n').get().n; }

function sizeOf(file) {
  let size = 0;
  for (const suffix of ['', '-wal']) { try { size += fs.statSync(file + suffix).size; } catch {} }
  return size;
}

function query(msg) {
  const conn = handle(msg.file, msg.readonly);
  const started = Date.now();
  let stmt;
  try {
    stmt = conn.prepare(msg.sql);
  } catch (error) {
    if (!/more than one statement/i.test(String(error && error.message))) throw error;
    if (msg.readonly) throw new Error('You can only read this database, one statement at a time.');
    if (msg.params !== undefined || msg.many !== undefined) throw new Error('Parameters work with one statement at a time. Send the statements separately.');
    const before = totalChanges(conn);
    conn.exec(msg.sql);
    return { kind: 'script', changes: totalChanges(conn) - before, ms: Date.now() - started };
  }
  if (msg.readonly && !stmt.readonly) throw new Error('You can only read this database. Ask the user to draw a line from your session to the database to write.');
  if (msg.many !== undefined) {
    if (stmt.reader) throw new Error('"many" is for INSERT, UPDATE or DELETE statements.');
    let changes = 0;
    let last = null;
    conn.transaction(() => {
      for (const params of msg.many) { const info = stmt.run(...bind(params)); changes += info.changes; last = Number(info.lastInsertRowid); }
    })();
    return { kind: 'run', changes, last_insert_rowid: last, ms: Date.now() - started };
  }
  if (stmt.reader) {
    const columns = stmt.columns().map((column) => column.name);
    const rows = [];
    let truncated = false;
    for (const row of stmt.iterate(...bind(msg.params))) {
      if (rows.length >= msg.maxRows) { truncated = true; break; }
      rows.push(clean(row));
    }
    return { kind: 'rows', columns, rows, truncated, ms: Date.now() - started };
  }
  const info = stmt.run(...bind(msg.params));
  return { kind: 'run', changes: info.changes, last_insert_rowid: info.changes > 0 ? Number(info.lastInsertRowid) : null, ms: Date.now() - started };
}

function schema(msg) {
  const conn = handle(msg.file, true);
  const quote = (name) => '"' + String(name).replace(/"/g, '""') + '"';
  const objects = conn.prepare("SELECT type, name, sql FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const tables = objects.map((object) => {
    const columns = conn.prepare('SELECT * FROM pragma_table_xinfo(?)').all(object.name)
      .filter((column) => column.hidden === 0 || column.hidden === undefined)
      .map((column) => ({ name: column.name, type: column.type, notnull: column.notnull === 1, pk: column.pk, default: column.dflt_value }));
    const indexes = object.type === 'table'
      ? conn.prepare('SELECT * FROM pragma_index_list(?)').all(object.name).map((index) => ({
        name: index.name,
        unique: index.unique === 1,
        columns: conn.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(index.name).map((column) => column.name),
        sql: (conn.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?").get(index.name) || {}).sql || null,
      }))
      : [];
    let rows = null;
    if (object.type === 'table') { try { rows = conn.prepare('SELECT COUNT(*) AS n FROM ' + quote(object.name)).get().n; } catch {} }
    return { name: object.name, type: object.type, rows, sql: object.sql, columns, indexes };
  });
  return { tables, size_bytes: sizeOf(msg.file) };
}

parentPort.on('message', async (msg) => {
  try {
    let result;
    if (msg.op === 'query') result = query(msg);
    else if (msg.op === 'schema') result = schema(msg);
    else if (msg.op === 'create') { handle(msg.file, false); result = { size_bytes: sizeOf(msg.file) }; }
    else if (msg.op === 'backup') { await handle(msg.file, false).backup(msg.dest); result = { ok: true }; }
    else if (msg.op === 'close') { closeFile(msg.file); result = { ok: true }; }
    else throw new Error('Unknown operation ' + msg.op);
    parentPort.postMessage({ id: msg.id, result });
  } catch (error) {
    parentPort.postMessage({ id: msg.id, error: String(error && error.message || error) });
  }
});
`;

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }
let worker: Worker | null = null;
const pending = new Map<string, Pending>();

function startWorker(): Worker {
  if (worker) return worker;
  const started = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { driver: require.resolve('better-sqlite3'), maxBytes: MAX_SIZE_BYTES },
  });
  started.unref();
  started.on('message', (msg: { id: string; result?: unknown; error?: string }) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error !== undefined) entry.reject(new DatabaseError(friendlyError(msg.error)));
    else entry.resolve(msg.result);
  });
  const fail = (error: Error) => {
    if (worker !== started) return;
    worker = null;
    for (const [id, entry] of pending) { clearTimeout(entry.timer); entry.reject(new DatabaseError(`The database worker stopped: ${error.message}`, 500)); pending.delete(id); }
  };
  started.on('error', fail);
  started.on('exit', (code) => fail(new Error(`exit code ${code}`)));
  worker = started;
  return started;
}

function friendlyError(message: string): string {
  if (/database or disk is full/i.test(message)) return `The database is full (the limit is ${MAX_SIZE_BYTES / 1024 / 1024 / 1024} GB).`;
  return message;
}

function callWorker<T>(op: string, payload: Record<string, unknown>, timeoutMs = AGENT_TIMEOUT_MS): Promise<T> {
  const target = startWorker();
  const id = randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new DatabaseError(`The query took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Add an index or a LIMIT, or narrow the query.`, 408));
      // A stuck query blocks the worker, so replace it; anything waiting behind it is told to retry.
      if (worker === target) {
        worker = null;
        for (const [otherId, entry] of pending) { clearTimeout(entry.timer); entry.reject(new DatabaseError('Another slow query was stopped; please try again.', 503)); pending.delete(otherId); }
        void target.terminate();
      }
    }, timeoutMs);
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    target.postMessage({ ...payload, op, id });
  });
}

// ---------------------------------------------------------------------------
// What SQL may do
// ---------------------------------------------------------------------------

/** Pragmas that only read or tune this connection. Anything else could reach other files or break the database. */
const SAFE_PRAGMAS = new Set([
  'table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list', 'foreign_key_check',
  'integrity_check', 'quick_check', 'user_version', 'page_count', 'page_size', 'freelist_count', 'compile_options', 'function_list',
  'pragma_list', 'collation_list', 'data_version', 'optimize', 'foreign_keys', 'defer_foreign_keys', 'recursive_triggers', 'analysis_limit',
]);
const READ_ONLY_PRAGMAS = new Set(['page_size']);

export { sqlCode };

export function checkSql(sql: unknown): string {
  if (typeof sql !== 'string' || !sql.trim()) throw new DatabaseError('sql is required.');
  if (sql.length > MAX_SQL) throw new DatabaseError(`SQL can be at most ${MAX_SQL} characters.`, 413);
  const code = sqlCode(sql);
  if (/\b(ATTACH|DETACH)\b/i.test(code)) throw new DatabaseError('ATTACH and DETACH are not allowed. Each database node is one file.');
  if (/\bVACUUM\b[^;]*\bINTO\b/i.test(code)) throw new DatabaseError('VACUUM INTO is not allowed. Use the download button in the app.');
  if (/\bload_extension\s*\(/i.test(code)) throw new DatabaseError('Loading extensions is not allowed.');
  for (const match of code.matchAll(/\bPRAGMA\s+(?:(\w+)\s*\.\s*)?(\w+)\s*(=|\()?/gi)) {
    const schema = match[1]?.toLowerCase();
    const name = match[2].toLowerCase();
    if (schema && schema !== 'main' && schema !== 'temp') throw new DatabaseError(`PRAGMA ${schema}.${name} is not allowed.`);
    if (!SAFE_PRAGMAS.has(name) || (match[3] === '=' && READ_ONLY_PRAGMAS.has(name))) {
      throw new DatabaseError(`PRAGMA ${name} is not allowed here. Allowed: ${[...SAFE_PRAGMAS].join(', ')}.`);
    }
  }
  return sql;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function databaseRow(id: string): DatabaseRow | null {
  return (db().prepare('SELECT * FROM database_nodes WHERE id = ?').get(id) as DatabaseRow | undefined) ?? null;
}

function requireDatabase(id: string): DatabaseRow {
  const row = databaseRow(id);
  if (!row) throw new DatabaseError('Database not found.', 404);
  return row;
}

export function databaseName(id: string): string | null {
  return databaseRow(id)?.name ?? null;
}

function linksOf(id: string): LinkRow[] {
  return db().prepare('SELECT * FROM database_links WHERE database_id = ? ORDER BY created_at').all(id) as LinkRow[];
}

function linkOf(id: string, sessionId: string): LinkRow | null {
  return (db().prepare('SELECT * FROM database_links WHERE database_id = ? AND session_id = ?').get(id, sessionId) as LinkRow | undefined) ?? null;
}

const nameOf = (id: string | null) => (id ? getSession(id)?.name ?? 'Deleted session' : null);

function parseTables(json: string): DatabaseView['tables'] {
  try { return JSON.parse(json); } catch { return []; }
}

function remoteSummary(row: DatabaseRow): RemoteSummary | null {
  const remote = row.kind === 'remote' ? remoteDatabaseRow(row.remote_id) : null;
  if (!remote) return null;
  return {
    id: remote.id, name: remote.name, engine: remote.engine, engine_label: ENGINE_LABELS[remote.engine], host: remote.host, port: remote.port,
    database_name: remote.database_name, read_only: remote.read_only === 1,
    last_check_ok: remote.last_check_ok === null ? null : remote.last_check_ok === 1, last_check_message: remote.last_check_message,
  };
}

export function databaseView(row: DatabaseRow): DatabaseView {
  const { tables_json: tablesJson, ...rest } = row;
  return {
    ...rest,
    remote: remoteSummary(row),
    tables: parseTables(tablesJson),
    links: linksOf(row.id).map((link) => ({ ...link, session_name: nameOf(link.session_id)! })),
    queries: db().prepare('SELECT * FROM database_queries WHERE database_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(row.id, VIEW_QUERIES) as QueryLogRow[],
  };
}

export function listDatabases(): DatabaseView[] {
  return (db().prepare('SELECT * FROM database_nodes ORDER BY created_at').all() as DatabaseRow[]).map(databaseView);
}

export function getDatabase(id: string): DatabaseView {
  return databaseView(requireDatabase(id));
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw new DatabaseError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new DatabaseError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new DatabaseError(`${label} is required.`);
  if (trimmed.length > max) throw new DatabaseError(`${label} can be at most ${max} characters.`, 413);
  return trimmed;
}

function maxRows(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_ROWS;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_ROWS) {
    throw new DatabaseError(`maxRows must be a whole number from 1 to ${MAX_ROWS}.`);
  }
  return value;
}

function sqlValue(value: unknown): boolean {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

function params(value: unknown, label = 'params'): unknown {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (!value.every(sqlValue)) throw new DatabaseError(`${label} can hold only text, numbers, true/false and null.`);
    return value.map((item) => (typeof item === 'boolean' ? (item ? 1 : 0) : item));
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.every(([, item]) => sqlValue(item))) throw new DatabaseError(`${label} can hold only text, numbers, true/false and null.`);
    return Object.fromEntries(entries.map(([key, item]) => [key.replace(/^[:@$]/, ''), typeof item === 'boolean' ? (item ? 1 : 0) : item]));
  }
  throw new DatabaseError(`${label} must be a list of values or an object of named values.`);
}

function manyParams(value: unknown): unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw new DatabaseError('many must be a non-empty list of parameter lists.');
  if (value.length > MAX_MANY) throw new DatabaseError(`many can hold at most ${MAX_MANY} rows at once.`, 413);
  return value.map((entry, index) => params(entry, `many[${index}]`));
}

// ---------------------------------------------------------------------------
// Databases and links
// ---------------------------------------------------------------------------

function remoteId(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !remoteDatabaseRow(value)) throw new DatabaseError('Choose a remote database from Machines.', 404);
  return value;
}

export async function createDatabase(input: {
  name: unknown; description?: unknown; tabId?: unknown; posX?: unknown; posY?: unknown; createdBySessionId?: string | null;
  /** Makes a remote node; null makes one that still needs a connection (from a space file). */
  remoteId?: unknown;
}): Promise<DatabaseRow> {
  const name = text(input.name, 'Name', 120);
  const description = text(input.description, 'Description', 4000, false);
  let tabId: string | null = null;
  if (input.tabId !== undefined && input.tabId !== null) {
    if (typeof input.tabId !== 'string' || !db().prepare('SELECT 1 FROM tabs WHERE id = ?').get(input.tabId)) {
      throw new DatabaseError('Choose an existing project.');
    }
    tabId = input.tabId;
  }
  const count = (db().prepare('SELECT COUNT(*) AS n FROM database_nodes WHERE tab_id IS ?').get(tabId) as { n: number }).n;
  if (count >= MAX_DATABASES_PER_TAB) throw new DatabaseError(`A project can have at most ${MAX_DATABASES_PER_TAB} databases.`, 409);
  const position = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const remote = input.remoteId !== undefined;
  const connection = remote ? remoteId(input.remoteId) : null;
  const id = randomUUID();
  let size = 0;
  if (!remote) {
    fs.mkdirSync(databasesDir(), { recursive: true });
    ownsDatabasesDir(databasesDir(), unknownDatabaseFiles(databasesDir()).length);
    size = (await callWorker<{ size_bytes: number }>('create', { file: fileOf(id) })).size_bytes;
  }
  const timestamp = now();
  db().prepare(`
    INSERT INTO database_nodes (id, tab_id, kind, remote_id, name, description, position_x, position_y, size_bytes, created_by_session_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, tabId, remote ? 'remote' : 'local', connection, name, description, position(input.posX), position(input.posY), size, input.createdBySessionId ?? null, timestamp, timestamp);
  changed();
  return databaseRow(id)!;
}

export function updateDatabase(id: string, patch: Record<string, unknown>): DatabaseRow {
  const row = requireDatabase(id);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => { sets.push(`${column} = ?`); values.push(value); };
  if (patch.remoteId !== undefined) {
    if (row.kind !== 'remote') throw new DatabaseError('Only a remote database node can change its connection.');
    const next = remoteId(patch.remoteId);
    if (next !== row.remote_id) {
      set('remote_id', next);
      set('tables_json', '[]');
      set('table_count', 0);
      set('row_count', 0);
    }
  }
  if (patch.name !== undefined) set('name', text(patch.name, 'Name', 120));
  if (patch.description !== undefined) set('description', text(patch.description, 'Description', 4000, false));
  for (const [key, column] of [['posX', 'position_x'], ['posY', 'position_y']] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== 'number' || !Number.isFinite(patch[key])) throw new DatabaseError('Position must be a number.');
      set(column, patch[key]);
    }
  }
  for (const field of ['card_size', 'card_color'] as const) {
    if (patch[field] === undefined) continue;
    const result = cardStyleValue(field, patch[field]);
    if ('error' in result) throw new DatabaseError(result.error);
    set(field, result.value);
  }
  if (sets.length > 0) {
    if (sets.some((entry) => !/^(card_|position_)/.test(entry))) set('updated_at', now());
    db().prepare(`UPDATE database_nodes SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    changed();
  }
  return databaseRow(id)!;
}

function removeFiles(id: string): void {
  const file = fileOf(id);
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
}

export async function deleteDatabase(id: string): Promise<void> {
  const row = requireDatabase(id);
  db().prepare('DELETE FROM database_nodes WHERE id = ?').run(id);
  changed();
  if (row.kind === 'remote') return;
  try { await callWorker('close', { file: fileOf(id) }); } catch { /* the worker may have restarted; the file is closed then */ }
  removeFiles(id);
}

export function setDatabaseLink(id: string, sessionId: unknown, access: unknown): LinkRow {
  const row = requireDatabase(id);
  if (access !== 'read' && access !== 'write') throw new DatabaseError('access must be read or write.');
  if (typeof sessionId !== 'string') throw new DatabaseError('sessionId is required.');
  const session = getSession(sessionId);
  if (!session) throw new DatabaseError('Session not found.', 404);
  if (session.kind === 'document') throw new DatabaseError('Documents cannot use a database.', 409);
  if (row.tab_id && session.tab_id !== row.tab_id) throw new DatabaseError('The session must be in the same project as the database.');
  const existing = linkOf(id, sessionId);
  if (existing?.access === access) return existing;
  if (existing) db().prepare('UPDATE database_links SET access = ? WHERE database_id = ? AND session_id = ?').run(access, id, sessionId);
  else db().prepare('INSERT INTO database_links (database_id, session_id, access, created_at) VALUES (?, ?, ?, ?)').run(id, sessionId, access, now());
  changed();
  return linkOf(id, sessionId)!;
}

export function removeDatabaseLink(id: string, sessionId: string): void {
  requireDatabase(id);
  const result = db().prepare('DELETE FROM database_links WHERE database_id = ? AND session_id = ?').run(id, sessionId);
  if (result.changes === 0) throw new DatabaseError('Link not found.', 404);
  changed();
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const refreshTimers = new Map<string, NodeJS.Timeout>();

/** Update the table list and sizes shown on the card, a moment after writes. */
function scheduleRefresh(id: string): void {
  if (refreshTimers.has(id)) return;
  const timer = setTimeout(() => {
    refreshTimers.delete(id);
    void readSchema(id).catch(() => {});
  }, 500);
  timer.unref?.();
  refreshTimers.set(id, timer);
}

/** The connection of a remote node, ready to use; errors in the words of database nodes. */
function connectionOf(row: DatabaseRow): RemoteDatabaseRow {
  const remote = remoteDatabaseRow(row.remote_id);
  if (!remote) throw new DatabaseError(`"${row.name}" is not connected to a remote database. Choose one in its panel (the user defines them in Machines).`, 409);
  return remote;
}

async function onRemote<T>(remote: RemoteDatabaseRow, work: () => Promise<T>): Promise<T> {
  try {
    return await withRemoteSlot(remote.id, work);
  } catch (error) {
    if (error instanceof RemoteDbError || error instanceof RemoteDatabaseError) throw new DatabaseError(error.message, error.status);
    throw error;
  }
}

export async function readSchema(id: string, timeoutMs = AGENT_TIMEOUT_MS): Promise<SchemaInfo> {
  const row = requireDatabase(id);
  let info: SchemaInfo;
  if (row.kind === 'remote') {
    const remote = connectionOf(row);
    const tables = await onRemote(remote, async () => readRemoteSchema(await remoteTarget(remote), Math.max(timeoutMs, REMOTE_AGENT_TIMEOUT_MS)));
    info = { tables, size_bytes: 0 };
  } else {
    info = await callWorker<SchemaInfo>('schema', { file: fileOf(id) }, timeoutMs);
  }
  if (!databaseRow(id)) throw new DatabaseError('Database not found.', 404);
  const tables = info.tables.map(({ name, type, rows }) => ({ name, type, rows }));
  const rows = info.tables.reduce((sum, table) => sum + (table.rows ?? 0), 0);
  const before = databaseRow(id)!;
  const tablesJson = JSON.stringify(tables);
  if (before.tables_json !== tablesJson || before.size_bytes !== info.size_bytes || before.row_count !== rows) {
    db().prepare('UPDATE database_nodes SET table_count = ?, row_count = ?, size_bytes = ?, tables_json = ? WHERE id = ?')
      .run(info.tables.filter((table) => table.type === 'table').length, rows, info.size_bytes, tablesJson, id);
    changed();
  }
  return info;
}

function summarize(result: QueryResult): string {
  if (result.kind === 'rows') return `${result.rows.length}${result.truncated ? '+' : ''} row${result.rows.length === 1 ? '' : 's'}`;
  return `${result.changes} change${result.changes === 1 ? '' : 's'}`;
}

function logQuery(id: string, by: { name: string; sessionId: string | null }, sql: string, ok: boolean, summary: string, ms: number): void {
  if (!databaseRow(id)) return;
  const timestamp = now();
  db().transaction(() => {
    db().prepare(`
      INSERT INTO database_queries (id, database_id, by_name, by_session_id, sql, ok, summary, ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), id, by.name, by.sessionId, sql.length > 2000 ? `${sql.slice(0, 1999)}…` : sql, ok ? 1 : 0, summary.slice(0, 500), ms, timestamp);
    db().prepare(`
      DELETE FROM database_queries WHERE database_id = ? AND id NOT IN (
        SELECT id FROM database_queries WHERE database_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)
    `).run(id, id, KEEP_QUERIES);
    db().prepare('UPDATE database_nodes SET last_query_at = ?, last_query_by = ?, updated_at = ? WHERE id = ?').run(timestamp, by.name, timestamp, id);
  })();
  changed();
}

/** Read if the link says read or the connection is read-only. */
export function effectiveAccess(row: DatabaseRow, access: DatabaseAccess): DatabaseAccess {
  if (row.kind !== 'remote') return access;
  return remoteDatabaseRow(row.remote_id)?.read_only === 0 ? access : 'read';
}

async function runRemote(row: DatabaseRow, input: Record<string, unknown>, by: { name: string; sessionId: string | null; access: DatabaseAccess; timeoutMs?: number }): Promise<QueryResult> {
  const sql = input.sql;
  if (typeof sql !== 'string' || !sql.trim()) throw new DatabaseError('sql is required.');
  if (sql.length > MAX_SQL) throw new DatabaseError(`SQL can be at most ${MAX_SQL} characters.`, 413);
  if (input.many !== undefined) throw new DatabaseError('many is not available for remote databases. Send one statement with params, or use a multi-row INSERT.');
  const remote = connectionOf(row);
  const query = {
    sql, params: params(input.params), maxRows: maxRows(input.maxRows),
    readOnly: effectiveAccess(row, by.access) === 'read', timeoutMs: Math.max(by.timeoutMs ?? AGENT_TIMEOUT_MS, REMOTE_AGENT_TIMEOUT_MS),
  };
  const started = Date.now();
  try {
    const result = await onRemote(remote, async () => runRemoteQuery(await remoteTarget(remote), query));
    logQuery(row.id, by, sql, true, summarize(result), result.ms);
    return result;
  } catch (error) {
    logQuery(row.id, by, sql, false, error instanceof Error ? error.message : String(error), Date.now() - started);
    throw error;
  }
}

export async function runQuery(id: string, input: Record<string, unknown>, by: { name: string; sessionId: string | null; access: DatabaseAccess; timeoutMs?: number }): Promise<QueryResult> {
  const row = requireDatabase(id);
  if (row.kind === 'remote') return runRemote(row, input, by);
  const sql = checkSql(input.sql);
  const payload = {
    file: fileOf(id), sql, readonly: by.access === 'read',
    params: params(input.params), many: manyParams(input.many), maxRows: maxRows(input.maxRows),
  };
  if (payload.params !== undefined && payload.many !== undefined) throw new DatabaseError('Send params or many, not both.');
  const started = Date.now();
  try {
    const result = await callWorker<QueryResult>('query', payload, by.timeoutMs ?? AGENT_TIMEOUT_MS);
    logQuery(id, by, sql, true, summarize(result), result.ms);
    if (result.kind !== 'rows') scheduleRefresh(id);
    return result;
  } catch (error) {
    logQuery(id, by, sql, false, error instanceof Error ? error.message : String(error), Date.now() - started);
    throw error;
  }
}

/** A consistent copy of the database file, for download. */
export async function backupDatabase(id: string): Promise<string> {
  const row = requireDatabase(id);
  if (row.kind === 'remote') throw new DatabaseError('A remote database lives on its own server; there is no file to download.', 409);
  const dest = path.join(os.tmpdir(), `ai-space-db-${id}-${Date.now()}.sqlite`);
  await callWorker('backup', { file: fileOf(id), dest }, USER_TIMEOUT_MS);
  return dest;
}

const OWNER_FILE = '.owner';

function ownDbPath(): string {
  const file = getDbPath();
  try { return fs.realpathSync(file); } catch { return path.resolve(file); }
}

/**
 * Whether this AI Space owns the databases folder. Another AI Space (a second
 * install or a test copy) can point at the same folder with its own app
 * database; its files must never be removed from here. The folder is claimed
 * only when every file in it already belongs to this app database.
 */
function ownsDatabasesDir(dir: string, unknownFiles: number): boolean {
  const marker = path.join(dir, OWNER_FILE);
  let owner = '';
  try { owner = fs.readFileSync(marker, 'utf8').trim(); } catch {}
  const me = ownDbPath();
  if (owner === me) return true;
  if (owner && fs.existsSync(owner)) return false;
  if (unknownFiles > 0) return false;
  fs.writeFileSync(marker, `${me}\n`);
  return true;
}

function unknownDatabaseFiles(dir: string): string[] {
  const known = new Set((db().prepare('SELECT id FROM database_nodes').all() as { id: string }[]).map((row) => row.id));
  return fs.readdirSync(dir).filter((entry) => {
    const match = /^([0-9a-f-]{36})\.sqlite(?:-wal|-shm|-journal)?$/.exec(entry);
    return match !== null && !known.has(match[1]);
  });
}

/** Remove database files whose node is gone (for example, its project was deleted). */
export function sweepDatabaseFiles(): number {
  const dir = databasesDir();
  if (!fs.existsSync(dir)) return 0;
  const unknown = unknownDatabaseFiles(dir);
  if (!ownsDatabasesDir(dir, unknown.length)) {
    if (unknown.length > 0) console.warn(`[databases] ${dir} is used by another AI Space; leaving its ${unknown.length} file(s) alone.`);
    return 0;
  }
  for (const entry of unknown) fs.rmSync(path.join(dir, entry), { force: true });
  return unknown.length;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof DatabaseError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function param(req: Request, name: string): string {
  const raw = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Browser routes: the user can do everything, with a longer time limit. */
export function databasesRouter() {
  const router = Router();
  router.get('/', handle((_req, res) => res.json(listDatabases())));
  router.post('/', handle(async (req, res) => {
    const { name, description, tabId, posX, posY, remoteId } = req.body ?? {};
    if (remoteId !== undefined && (typeof remoteId !== 'string' || !remoteId)) throw new DatabaseError('Choose a remote database from Machines.');
    res.status(201).json(databaseView(await createDatabase({ name, description, tabId, posX, posY, ...(remoteId ? { remoteId } : {}) })));
  }));
  router.get('/:id', handle((req, res) => res.json(getDatabase(param(req, 'id')))));
  router.patch('/:id', handle((req, res) => res.json(databaseView(updateDatabase(param(req, 'id'), req.body ?? {})))));
  router.delete('/:id', handle(async (req, res) => { await deleteDatabase(param(req, 'id')); res.json({ ok: true }); }));
  router.post('/:id/links', handle((req, res) => {
    setDatabaseLink(param(req, 'id'), req.body?.sessionId, req.body?.access);
    res.status(201).json(getDatabase(param(req, 'id')));
  }));
  router.delete('/:id/links/:sessionId', handle((req, res) => {
    removeDatabaseLink(param(req, 'id'), param(req, 'sessionId'));
    res.json(getDatabase(param(req, 'id')));
  }));
  router.get('/:id/schema', handle(async (req, res) => res.json(await readSchema(param(req, 'id'), USER_TIMEOUT_MS))));
  router.post('/:id/query', handle(async (req, res) => {
    res.json(await runQuery(param(req, 'id'), req.body ?? {}, { name: 'You', sessionId: null, access: 'write', timeoutMs: USER_TIMEOUT_MS }));
  }));
  router.get('/:id/download', handle(async (req, res) => {
    const row = requireDatabase(param(req, 'id'));
    const file = await backupDatabase(row.id);
    const safe = row.name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'database';
    res.download(file, `${safe}.sqlite`, () => fs.rm(file, { force: true }, () => {}));
  }));
  return router;
}

const DIALECTS: Record<RemoteEngine, string> = { postgres: 'PostgreSQL', mysql: 'MySQL', sqlserver: 'SQL Server (T-SQL)' };

function agentDatabaseView(row: DatabaseRow, me: string) {
  const view = databaseView(row);
  const link = view.links.find((entry) => entry.session_id === me)?.access ?? null;
  return {
    id: view.id, name: view.name, description: view.description,
    kind: view.kind,
    dialect: view.kind === 'remote' ? (view.remote ? DIALECTS[view.remote.engine] : null) : 'SQLite',
    ...(view.kind === 'remote' ? { connected: !!view.remote, connection_read_only: view.remote ? view.remote.read_only : null } : {}),
    your_access: link ? effectiveAccess(row, link) : null,
    tables: view.tables, size_bytes: view.size_bytes,
    writers: view.links.filter((link) => link.access === 'write').map((link) => link.session_name),
    readers: view.links.filter((link) => link.access === 'read').map((link) => link.session_name),
  };
}

/** Agent routes (session token). Agents see and query only databases they are linked to. */
export function agentDatabasesRouter(
  canManage: (ownerId: string, nodeId: string) => boolean,
  onGraphEvent: (event: GraphEvent) => void = () => {},
) {
  const router = Router();
  router.use((req, res, next) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') return res.status(401).json({ error: 'A valid AI Space session token is required.' });
    res.locals.databaseSessionId = session.id;
    next();
  });
  const me = (res: Response): string => res.locals.databaseSessionId;
  const linked = (id: string, sessionId: string): { row: DatabaseRow; access: DatabaseAccess } => {
    const row = /^[0-9a-f-]{36}$/.test(id) ? databaseRow(id) : null;
    const link = row ? linkOf(id, sessionId) : null;
    if (!row || !link) throw new DatabaseError('Database not found, or you are not linked to it.', 404);
    return { row, access: link.access };
  };
  router.get('/', handle((_req, res) => {
    const rows = db().prepare(
      'SELECT d.* FROM database_nodes d JOIN database_links l ON l.database_id = d.id WHERE l.session_id = ? ORDER BY d.created_at'
    ).all(me(res)) as DatabaseRow[];
    res.json({ databases: rows.map((row) => agentDatabaseView(row, me(res))) });
  }));
  router.post('/', handle(async (req, res) => {
    const self = getSession(me(res))!;
    const { name, description, writers, readers } = req.body ?? {};
    const ids = (value: unknown, label: string): string[] => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.length > 20 || !value.every((id) => typeof id === 'string')) throw new DatabaseError(`${label} must be a list of up to 20 session ids.`);
      return value as string[];
    };
    const writerIds = ids(writers, 'writers');
    const readerIds = ids(readers, 'readers');
    for (const id of [...writerIds, ...readerIds]) {
      if (id !== self.id && !canManage(self.id, id)) {
        throw new DatabaseError(`You can only link yourself and nodes you created. Ask the user to connect "${nameOf(id)}".`, 403);
      }
      if (id !== self.id && !canSessionsRelate(self.id, id)) throw new DatabaseError('A boundary separates you from that session.', 403);
    }
    const row = await createDatabase({ name, description, tabId: self.tab_id ?? undefined, createdBySessionId: self.id, ...(hooks?.positionBeside(self) ?? {}) });
    try {
      setDatabaseLink(row.id, self.id, 'write');
      for (const id of writerIds) setDatabaseLink(row.id, id, 'write');
      for (const id of readerIds) if (id !== self.id && !writerIds.includes(id)) setDatabaseLink(row.id, id, 'read');
    } catch (error) {
      await deleteDatabase(row.id);
      throw error;
    }
    try {
      onGraphEvent(recordGraphEvent({
        tab_id: self.tab_id ?? null, actor_session_id: self.id, actor_name: self.name,
        action: 'create_database', target_id: row.id, target_name: row.name,
        summary: `created database "${row.name}"`,
      }));
    } catch (error) {
      console.warn('[databases] Could not record graph event:', error);
    }
    res.status(201).json(agentDatabaseView(databaseRow(row.id)!, self.id));
  }));
  router.get('/:id', handle(async (req, res) => {
    const { row } = linked(param(req, 'id'), me(res));
    const schema = await readSchema(row.id);
    res.json({ ...agentDatabaseView(databaseRow(row.id)!, me(res)), tables: schema.tables });
  }));
  router.post('/:id/query', handle(async (req, res) => {
    const { row, access } = linked(param(req, 'id'), me(res));
    res.json(await runQuery(row.id, req.body ?? {}, { name: getSession(me(res))!.name, sessionId: me(res), access }));
  }));
  return router;
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

export function initDatabases(config: DatabaseHooks): void {
  hooks = config;
  setDatabaseProvider(listDatabases);
  setRemoteDatabaseProvider(listRemoteDatabases);
  try {
    const removed = sweepDatabaseFiles();
    if (removed > 0) console.log(`[databases] Removed ${removed} file(s) of deleted databases`);
  } catch (error) {
    console.warn('[databases] Could not sweep database files:', error);
  }
}

export async function stopDatabases(): Promise<void> {
  hooks = null;
  setDatabaseProvider(null);
  setRemoteDatabaseProvider(null);
  for (const timer of refreshTimers.values()) clearTimeout(timer);
  refreshTimers.clear();
  const current = worker;
  worker = null;
  if (current) await current.terminate();
}
