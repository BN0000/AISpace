import pg from 'pg';
import Cursor from 'pg-cursor';
import mysql from 'mysql2';
import mssql from 'mssql';
import { sqlCode } from '../../db/sql-code';

/**
 * Talks to remote database servers (PostgreSQL, MySQL, SQL Server / Azure SQL).
 * Every query opens its own connection and closes it after, so no session state
 * (like a SET that turns read-only off) can carry over to the next query.
 *
 * Read-only queries:
 * - PostgreSQL: one statement only (extended protocol), inside BEGIN READ ONLY, then ROLLBACK.
 * - MySQL: one statement only, session and transaction set READ ONLY, then ROLLBACK.
 *   (MySQL then refuses writes and DDL.)
 * - SQL Server has no read-only session, so the SQL must start with SELECT or WITH and
 *   may not use write or transaction keywords; it also runs in a transaction that is rolled back.
 * A login that can only read is still the strongest guard; the UI says so.
 */

export type RemoteEngine = 'postgres' | 'mysql' | 'sqlserver';
export type RemoteTls = 'off' | 'require' | 'verify';

export interface RemoteTarget {
  engine: RemoteEngine;
  host: string;
  port: number | null;
  database: string;
  user: string;
  password: string | null;
  /** A Microsoft Entra access token (SQL Server) instead of a password. */
  accessToken?: string | null;
  tls: RemoteTls;
}

export interface RemoteQuery {
  sql: string;
  params?: unknown;
  maxRows: number;
  readOnly: boolean;
  timeoutMs: number;
}

export type RemoteResult =
  | { kind: 'rows'; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number }
  | { kind: 'run'; changes: number; last_insert_rowid: number | null; ms: number };

export interface RemoteColumn { name: string; type: string; notnull: boolean; pk: number; default: string | null }
export interface RemoteTable { name: string; type: 'table' | 'view'; rows: number | null; sql: null; columns: RemoteColumn[]; indexes: [] }

export class RemoteDbError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const DEFAULT_PORTS: Record<RemoteEngine, number> = { postgres: 5432, mysql: 3306, sqlserver: 1433 };
export const ENGINE_LABELS: Record<RemoteEngine, string> = { postgres: 'PostgreSQL', mysql: 'MySQL', sqlserver: 'SQL Server' };
const CONNECT_TIMEOUT_MS = 15_000;
const MAX_TABLES = 500;
const MAX_CELL_CHARS = 20_000;

/** Words a read-only SQL Server query may not use. */
const SQLSERVER_WRITE_WORDS = /\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|EXEC|EXECUTE|COMMIT|ROLLBACK|SAVE|BEGIN|GRANT|REVOKE|DENY|INTO|BULK|OPENROWSET|OPENQUERY|OPENDATASOURCE|DBCC|BACKUP|RESTORE|KILL|SHUTDOWN|RECONFIGURE|WRITETEXT|UPDATETEXT|USE|SETUSER|GO)\b/i;

export function checkSqlServerReadOnly(sql: string): void {
  const code = sqlCode(sql).trim();
  if (!/^(\(\s*)*(SELECT|WITH)\b/i.test(code)) {
    throw new RemoteDbError('This SQL Server connection is read-only here: the query must start with SELECT or WITH.');
  }
  const bad = SQLSERVER_WRITE_WORDS.exec(code);
  if (bad) throw new RemoteDbError(`This SQL Server connection is read-only here, so ${bad[1].toUpperCase()} is not allowed.`);
}

function cellValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  if (Buffer.isBuffer(value)) return { blob_bytes: value.length };
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' && value.length > MAX_CELL_CHARS) return `${value.slice(0, MAX_CELL_CHARS)}…`;
  if (typeof value === 'object') {
    const text = JSON.stringify(value);
    return text && text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : value;
  }
  return value;
}

function cleanRow(row: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of columns) out[column] = cellValue(row[column]);
  return out;
}

/** Driver errors can echo connection details; never let a password through. */
function scrub(message: string, target: RemoteTarget): string {
  let text = message || 'The database returned an error.';
  for (const secret of [target.password, target.accessToken]) {
    if (secret && secret.length >= 4) text = text.split(secret).join('***');
  }
  return text.length > 2000 ? `${text.slice(0, 1999)}…` : text;
}

/** Statement time limits: PostgreSQL 57014, MySQL 3024, MariaDB 1969. */
const STATEMENT_TIMEOUT_CODES = new Set(['57014', 'ER_QUERY_TIMEOUT', 'ER_STATEMENT_TIMEOUT']);

function fail(error: unknown, target: RemoteTarget): never {
  if (error instanceof RemoteDbError) throw error;
  const raw = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code;
  let message = raw;
  if (code === 'ECONNREFUSED') message = `Could not reach ${target.host}:${target.port ?? DEFAULT_PORTS[target.engine]} (connection refused).`;
  else if (code === 'ENOTFOUND') message = `Could not find the host ${target.host}.`;
  else if ((code === 'ETIMEOUT' && (error as Error).name === 'RequestError') || STATEMENT_TIMEOUT_CODES.has(String(code)) || (error as { errno?: number })?.errno === 1969) message = 'The query took too long and was stopped.';
  else if (code === 'ETIMEDOUT' || code === 'ETIMEOUT') message = `Timed out reaching ${target.host}.`;
  throw new RemoteDbError(scrub(message, target));
}

function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  return Promise.race([
    work,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => {
        onTimeout();
        reject(new RemoteDbError(`The query took longer than ${Math.round(ms / 1000)} seconds and was stopped.`, 408));
      }, ms);
      timer.unref?.();
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function positional(params: unknown, engine: RemoteEngine): unknown[] | Record<string, unknown> | undefined {
  if (params === undefined) return undefined;
  if (Array.isArray(params)) return params;
  if (engine === 'postgres') throw new RemoteDbError('PostgreSQL takes params as a list, used as $1, $2, …');
  return params as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

function pgClient(target: RemoteTarget, timeoutMs: number): pg.Client {
  return new pg.Client({
    host: target.host, port: target.port ?? DEFAULT_PORTS.postgres, database: target.database || undefined,
    user: target.user || undefined, password: target.password ?? undefined,
    ssl: target.tls === 'off' ? false : { rejectUnauthorized: target.tls === 'verify' },
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS, statement_timeout: timeoutMs, application_name: 'AI Space',
  });
}

async function pgQuery(target: RemoteTarget, query: RemoteQuery): Promise<RemoteResult> {
  const client = pgClient(target, query.timeoutMs);
  client.on('error', () => {});
  const started = Date.now();
  const work = (async () => {
    await client.connect();
    if (query.readOnly) await client.query('BEGIN READ ONLY');
    const values = positional(query.params, 'postgres') as unknown[] | undefined;
    // A cursor always uses the extended protocol, so the SQL is exactly one statement.
    const cursor = client.query(new Cursor(query.sql, values ?? []));
    const rows = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      cursor.read(query.maxRows + 1, (error, batch) => (error ? reject(error) : resolve(batch as Record<string, unknown>[])));
    });
    const result = (cursor as unknown as { _result?: { fields?: { name: string }[]; rowCount?: number | null; command?: string } })._result;
    await new Promise<void>((resolve) => cursor.close(() => resolve()));
    if (query.readOnly) await client.query('ROLLBACK');
    const fields = result?.fields ?? [];
    if (fields.length === 0 && rows.length === 0) {
      return { kind: 'run' as const, changes: result?.rowCount ?? 0, last_insert_rowid: null, ms: Date.now() - started };
    }
    const columns = fields.length > 0 ? fields.map((field) => field.name) : Object.keys(rows[0] ?? {});
    return {
      kind: 'rows' as const, columns, rows: rows.slice(0, query.maxRows).map((row) => cleanRow(row, columns)),
      truncated: rows.length > query.maxRows, ms: Date.now() - started,
    };
  })();
  try {
    return await withTimeout(work, query.timeoutMs + CONNECT_TIMEOUT_MS, () => { void client.end().catch(() => {}); });
  } catch (error) {
    fail(error, target);
  } finally {
    void client.end().catch(() => {});
  }
}

async function pgSchema(target: RemoteTarget, timeoutMs: number): Promise<RemoteTable[]> {
  const sql = (text: string) => pgQuery(target, { sql: text, maxRows: 20_000, readOnly: true, timeoutMs });
  const tables = await sql(`
    SELECT table_schema AS s, table_name AS n, table_type AS t FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg\\_%'
    ORDER BY (table_schema = 'public') DESC, table_schema, table_name LIMIT ${MAX_TABLES}`);
  const columns = await sql(`
    SELECT c.table_schema AS s, c.table_name AS n, c.column_name AS c, c.data_type AS t, c.is_nullable AS nullable, c.column_default AS d,
      EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k
        ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name
        WHERE tc.constraint_type = 'PRIMARY KEY' AND k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name) AS pk
    FROM information_schema.columns c
    WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.table_schema NOT LIKE 'pg\\_%'
    ORDER BY c.table_schema, c.table_name, c.ordinal_position`);
  const counts = await sql(`
    SELECT n.nspname AS s, c.relname AS n, c.reltuples::bigint AS r FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')`);
  return buildTables(
    rowsOf(tables).map((row) => ({ schema: String(row.s), name: String(row.n), view: String(row.t) === 'VIEW' })),
    rowsOf(columns).map((row) => ({ schema: String(row.s), name: String(row.n), column: String(row.c), type: String(row.t), notnull: row.nullable === 'NO', pk: row.pk === true, def: row.d === null ? null : String(row.d) })),
    rowsOf(counts).map((row) => ({ schema: String(row.s), name: String(row.n), rows: Number(row.r) })),
    'public',
  );
}

// ---------------------------------------------------------------------------
// MySQL
// ---------------------------------------------------------------------------

function mysqlConnection(target: RemoteTarget, named: boolean): mysql.Connection {
  return mysql.createConnection({
    host: target.host, port: target.port ?? DEFAULT_PORTS.mysql, database: target.database || undefined,
    user: target.user || undefined, password: target.password ?? undefined,
    ssl: target.tls === 'off' ? undefined : { rejectUnauthorized: target.tls === 'verify' },
    connectTimeout: CONNECT_TIMEOUT_MS, multipleStatements: false, namedPlaceholders: named,
    dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
  });
}

function mysqlRun(connection: mysql.Connection, sql: string): Promise<void> {
  return new Promise((resolve, reject) => connection.query(sql, (error) => (error ? reject(error) : resolve())));
}

async function mysqlQuery(target: RemoteTarget, query: RemoteQuery): Promise<RemoteResult> {
  const params = positional(query.params, 'mysql');
  const connection = mysqlConnection(target, !!params && !Array.isArray(params));
  connection.on('error', () => {});
  const started = Date.now();
  const work = (async () => {
    await new Promise<void>((resolve, reject) => connection.connect((error) => (error ? reject(error) : resolve())));
    // MariaDB names the time limit differently (seconds, not milliseconds).
    const version = await new Promise<string>((resolve, reject) => connection.query('SELECT VERSION() AS v', (error, rows) => (error ? reject(error) : resolve(String((rows as { v?: unknown }[])[0]?.v ?? '')))));
    await mysqlRun(connection, /mariadb/i.test(version)
      ? `SET SESSION max_statement_time = ${Math.max(0.001, query.timeoutMs / 1000)}`
      : `SET SESSION max_execution_time = ${Math.max(1, Math.round(query.timeoutMs))}`);
    if (query.readOnly) {
      await mysqlRun(connection, 'SET SESSION TRANSACTION READ ONLY');
      await mysqlRun(connection, 'START TRANSACTION READ ONLY');
    }
    const result = await new Promise<RemoteResult>((resolve, reject) => {
      let columns: string[] | null = null;
      const rows: Record<string, unknown>[] = [];
      let ok: { affectedRows?: number; insertId?: number } | null = null;
      let stopped = false;
      const call = connection.query({ sql: query.sql, ...(params === undefined ? {} : { values: params as never }) });
      call.on('error', (error: Error) => { if (!stopped) reject(error); });
      call.on('fields', (fields: { name: string }[]) => { if (!columns && fields) columns = fields.map((field) => field.name); });
      call.on('result', (row: Record<string, unknown>) => {
        if (stopped) return;
        if (row && (row.constructor?.name === 'ResultSetHeader' || ('affectedRows' in row && 'insertId' in row && !columns))) {
          ok = row as { affectedRows?: number; insertId?: number };
          return;
        }
        rows.push(row);
        if (rows.length > query.maxRows) {
          stopped = true;
          connection.destroy();
          resolve({ kind: 'rows', columns: columns ?? Object.keys(rows[0]), rows: rows.slice(0, query.maxRows).map((r) => cleanRow(r, columns ?? Object.keys(rows[0]))), truncated: true, ms: Date.now() - started });
        }
      });
      call.on('end', () => {
        if (stopped) return;
        if (columns) resolve({ kind: 'rows', columns, rows: rows.map((r) => cleanRow(r, columns!)), truncated: false, ms: Date.now() - started });
        else resolve({ kind: 'run', changes: ok?.affectedRows ?? 0, last_insert_rowid: ok?.insertId ? Number(ok.insertId) : null, ms: Date.now() - started });
      });
    });
    if (query.readOnly) await mysqlRun(connection, 'ROLLBACK').catch(() => {});
    return result;
  })();
  try {
    return await withTimeout(work, query.timeoutMs + CONNECT_TIMEOUT_MS, () => connection.destroy());
  } catch (error) {
    fail(error, target);
  } finally {
    connection.destroy();
  }
}

async function mysqlSchema(target: RemoteTarget, timeoutMs: number): Promise<RemoteTable[]> {
  const sql = (text: string) => mysqlQuery(target, { sql: text, maxRows: 20_000, readOnly: true, timeoutMs });
  const tables = await sql(`
    SELECT TABLE_SCHEMA AS s, TABLE_NAME AS n, TABLE_TYPE AS t, TABLE_ROWS AS r FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME LIMIT ${MAX_TABLES}`);
  const columns = await sql(`
    SELECT TABLE_SCHEMA AS s, TABLE_NAME AS n, COLUMN_NAME AS c, COLUMN_TYPE AS t, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS d, COLUMN_KEY AS k
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION`);
  const tableRows = rowsOf(tables);
  return buildTables(
    tableRows.map((row) => ({ schema: String(row.s), name: String(row.n), view: String(row.t) === 'VIEW' })),
    rowsOf(columns).map((row) => ({ schema: String(row.s), name: String(row.n), column: String(row.c), type: String(row.t), notnull: row.nullable === 'NO', pk: row.k === 'PRI', def: row.d === null ? null : String(row.d) })),
    tableRows.filter((row) => row.r !== null).map((row) => ({ schema: String(row.s), name: String(row.n), rows: Number(row.r) })),
    tableRows[0] ? String(tableRows[0].s) : '',
  );
}

// ---------------------------------------------------------------------------
// SQL Server / Azure SQL
// ---------------------------------------------------------------------------

function mssqlConfig(target: RemoteTarget, timeoutMs: number): mssql.config {
  const base: mssql.config = {
    server: target.host, port: target.port ?? DEFAULT_PORTS.sqlserver, database: target.database || undefined,
    options: { encrypt: target.tls !== 'off', trustServerCertificate: target.tls !== 'verify', appName: 'AI Space' },
    connectionTimeout: CONNECT_TIMEOUT_MS, requestTimeout: timeoutMs, pool: { max: 1, min: 0 },
  };
  if (target.accessToken) {
    return { ...base, authentication: { type: 'azure-active-directory-access-token', options: { token: target.accessToken } } } as mssql.config;
  }
  return { ...base, user: target.user || undefined, password: target.password ?? undefined };
}

function sqlServerType(value: unknown): mssql.ISqlTypeFactory | mssql.ISqlType {
  if (typeof value === 'number') return Number.isInteger(value) ? mssql.BigInt : mssql.Float;
  if (typeof value === 'boolean') return mssql.Bit;
  return mssql.NVarChar(mssql.MAX);
}

async function mssqlQuery(target: RemoteTarget, query: RemoteQuery): Promise<RemoteResult> {
  if (query.readOnly) checkSqlServerReadOnly(query.sql);
  const params = positional(query.params, 'sqlserver');
  const pool = new mssql.ConnectionPool(mssqlConfig(target, query.timeoutMs));
  pool.on('error', () => {});
  const started = Date.now();
  let request: mssql.Request | null = null;
  const work = (async () => {
    await pool.connect();
    let transaction: mssql.Transaction | null = null;
    if (query.readOnly) {
      transaction = new mssql.Transaction(pool);
      await transaction.begin();
    }
    request = transaction ? new mssql.Request(transaction) : new mssql.Request(pool);
    if (Array.isArray(params)) params.forEach((value, index) => request!.input(`p${index + 1}`, sqlServerType(value) as unknown as mssql.ISqlType, value));
    else if (params) for (const [key, value] of Object.entries(params)) request.input(key.replace(/^@/, ''), sqlServerType(value) as unknown as mssql.ISqlType, value);
    // Settle only on 'done' (the driver sends it after errors and cancels too), and always roll back,
    // so the read-only transaction gives its connection back and the pool can close.
    try {
      return await new Promise<RemoteResult>((resolve, reject) => {
        const req = request!;
        req.stream = true;
        let columns: string[] | null = null;
        let sets = 0;
        const rows: Record<string, unknown>[] = [];
        let changes = 0;
        let stopped = false;
        let failure: unknown = null;
        req.on('recordset', (meta: Record<string, { name: string; index: number }>) => {
          sets++;
          if (sets === 1) columns = Object.values(meta).sort((a, b) => a.index - b.index).map((column) => column.name);
        });
        req.on('row', (row: Record<string, unknown>) => {
          if (stopped || sets !== 1) return;
          rows.push(row);
          if (rows.length > query.maxRows) {
            stopped = true;
            req.cancel();
          }
        });
        req.on('rowsaffected', (count: number) => { changes += count; });
        req.on('error', (error: Error) => { if (!stopped && !failure) failure = error; });
        req.on('done', () => {
          if (failure) reject(failure);
          else if (stopped) resolve({ kind: 'rows', columns: columns!, rows: rows.slice(0, query.maxRows).map((r) => cleanRow(r, columns!)), truncated: true, ms: Date.now() - started });
          else if (columns) resolve({ kind: 'rows', columns, rows: rows.map((r) => cleanRow(r, columns!)), truncated: false, ms: Date.now() - started });
          else resolve({ kind: 'run', changes, last_insert_rowid: null, ms: Date.now() - started });
        });
        if (params !== undefined) void req.query(query.sql);
        else void req.batch(query.sql);
      });
    } finally {
      if (transaction) await transaction.rollback().catch(() => {});
    }
  })();
  try {
    return await withTimeout(work, query.timeoutMs + CONNECT_TIMEOUT_MS, () => { (request as mssql.Request | null)?.cancel(); void pool.close().catch(() => {}); });
  } catch (error) {
    fail(error, target);
  } finally {
    void pool.close().catch(() => {});
  }
}

async function mssqlSchema(target: RemoteTarget, timeoutMs: number): Promise<RemoteTable[]> {
  const sql = (text: string) => mssqlQuery(target, { sql: text, maxRows: 20_000, readOnly: true, timeoutMs });
  const tables = await sql(`
    SELECT TOP ${MAX_TABLES} TABLE_SCHEMA AS s, TABLE_NAME AS n, TABLE_TYPE AS t FROM INFORMATION_SCHEMA.TABLES
    ORDER BY CASE WHEN TABLE_SCHEMA = 'dbo' THEN 0 ELSE 1 END, TABLE_SCHEMA, TABLE_NAME`);
  const columns = await sql(`
    SELECT c.TABLE_SCHEMA AS s, c.TABLE_NAME AS n, c.COLUMN_NAME AS c, c.DATA_TYPE AS t, c.IS_NULLABLE AS nullable, c.COLUMN_DEFAULT AS d,
      CASE WHEN k.COLUMN_NAME IS NULL THEN 0 ELSE 1 END AS pk
    FROM INFORMATION_SCHEMA.COLUMNS c
    LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc ON tc.TABLE_SCHEMA = c.TABLE_SCHEMA AND tc.TABLE_NAME = c.TABLE_NAME AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
    LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON k.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME
    ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION`);
  const counts = await sql(`
    SELECT s.name AS s, t.name AS n, SUM(p.rows) AS r FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
    JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) GROUP BY s.name, t.name`);
  return buildTables(
    rowsOf(tables).map((row) => ({ schema: String(row.s), name: String(row.n), view: String(row.t) === 'VIEW' })),
    rowsOf(columns).map((row) => ({ schema: String(row.s), name: String(row.n), column: String(row.c), type: String(row.t), notnull: row.nullable === 'NO', pk: Number(row.pk) === 1, def: row.d === null ? null : String(row.d) })),
    rowsOf(counts).map((row) => ({ schema: String(row.s), name: String(row.n), rows: Number(row.r) })),
    'dbo',
  );
}

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

function rowsOf(result: RemoteResult): Record<string, unknown>[] {
  return result.kind === 'rows' ? result.rows : [];
}

function buildTables(
  tables: { schema: string; name: string; view: boolean }[],
  columns: { schema: string; name: string; column: string; type: string; notnull: boolean; pk: boolean; def: string | null }[],
  counts: { schema: string; name: string; rows: number }[],
  defaultSchema: string,
): RemoteTable[] {
  const key = (schema: string, name: string) => `${schema}\u0000${name}`;
  const byTable = new Map<string, RemoteColumn[]>();
  for (const column of columns) {
    const list = byTable.get(key(column.schema, column.name)) ?? [];
    list.push({ name: column.column, type: column.type, notnull: column.notnull, pk: column.pk ? 1 : 0, default: column.def });
    byTable.set(key(column.schema, column.name), list);
  }
  const rowCounts = new Map(counts.map((count) => [key(count.schema, count.name), Number.isFinite(count.rows) && count.rows >= 0 ? count.rows : null]));
  return tables.map((table) => ({
    name: table.schema === defaultSchema ? table.name : `${table.schema}.${table.name}`,
    type: table.view ? 'view' as const : 'table' as const,
    rows: table.view ? null : rowCounts.get(key(table.schema, table.name)) ?? null,
    sql: null, columns: byTable.get(key(table.schema, table.name)) ?? [], indexes: [] as [],
  }));
}

export function runRemoteQuery(target: RemoteTarget, query: RemoteQuery): Promise<RemoteResult> {
  if (target.engine === 'postgres') return pgQuery(target, query);
  if (target.engine === 'mysql') return mysqlQuery(target, query);
  return mssqlQuery(target, query);
}

export function readRemoteSchema(target: RemoteTarget, timeoutMs: number): Promise<RemoteTable[]> {
  if (target.engine === 'postgres') return pgSchema(target, timeoutMs);
  if (target.engine === 'mysql') return mysqlSchema(target, timeoutMs);
  return mssqlSchema(target, timeoutMs);
}

const VERSION_SQL: Record<RemoteEngine, string> = {
  postgres: 'SELECT version() AS v',
  mysql: 'SELECT CONCAT(\'MySQL \', VERSION()) AS v',
  sqlserver: 'SELECT @@VERSION AS v',
};

/** Connects and reads the server version. */
export async function checkRemote(target: RemoteTarget, timeoutMs = 15_000): Promise<{ ms: number; version: string }> {
  const result = await runRemoteQuery(target, { sql: VERSION_SQL[target.engine], maxRows: 1, readOnly: true, timeoutMs });
  const version = result.kind === 'rows' && result.rows[0] ? String(Object.values(result.rows[0])[0] ?? '') : '';
  return { ms: result.ms, version: version.split('\n')[0].slice(0, 160) };
}
