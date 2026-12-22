import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { getDb } from '../../db/db';
import { messagingChanged } from '../../teamwork/messaging';
import { deleteSecret, getSecret, secretStoreLabel, setSecret } from '../../system/secrets';
import {
  checkRemote, DEFAULT_PORTS, ENGINE_LABELS, RemoteDbError, type RemoteEngine, type RemoteTarget, type RemoteTls,
} from './remote-db-engines';

/**
 * Remote databases: connections to database servers that already exist (PostgreSQL,
 * MySQL, SQL Server / Azure SQL). The user defines them once in the Machines panel;
 * remote database nodes on a map then use them. AI Space never creates or deletes
 * these databases. Passwords live in the secret store (macOS Keychain), never in the
 * app database, and no route returns them.
 */

export type RemoteAuth = 'password' | 'env' | 'entra' | 'none';

export interface RemoteDatabaseRow {
  id: string;
  name: string;
  engine: RemoteEngine;
  host: string;
  port: number | null;
  database_name: string;
  username: string;
  auth: RemoteAuth;
  env_var: string | null;
  tls: RemoteTls;
  read_only: number;
  has_secret: number;
  last_check_at: string | null;
  last_check_ok: number | null;
  last_check_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface RemoteDatabaseView extends Omit<RemoteDatabaseRow, 'read_only' | 'has_secret' | 'last_check_ok'> {
  engine_label: string;
  read_only: boolean;
  has_password: boolean;
  last_check_ok: boolean | null;
  secret_store: string;
  node_count: number;
}

const ENGINES: RemoteEngine[] = ['postgres', 'mysql', 'sqlserver'];
const AUTHS: RemoteAuth[] = ['password', 'env', 'entra', 'none'];
const TLS_MODES: RemoteTls[] = ['off', 'require', 'verify'];
const MAX_CONNECTIONS = 100;
const MAX_RUNNING_PER_CONNECTION = 4;

const db = () => getDb();
const now = () => new Date().toISOString();
const secretKey = (id: string) => `remote-db-${id}`;

export class RemoteDatabaseError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

function row(id: string): RemoteDatabaseRow | null {
  return (db().prepare('SELECT * FROM remote_databases WHERE id = ?').get(id) as RemoteDatabaseRow | undefined) ?? null;
}

export function remoteDatabaseRow(id: string | null | undefined): RemoteDatabaseRow | null {
  return id ? row(id) : null;
}

function requireRow(id: string): RemoteDatabaseRow {
  const found = row(id);
  if (!found) throw new RemoteDatabaseError('Remote database not found.', 404);
  return found;
}

export function remoteDatabaseView(value: RemoteDatabaseRow): RemoteDatabaseView {
  const nodes = (db().prepare('SELECT COUNT(*) AS n FROM database_nodes WHERE remote_id = ?').get(value.id) as { n: number }).n;
  const { read_only: readOnly, has_secret: hasSecret, last_check_ok: checkOk, ...rest } = value;
  return {
    ...rest, engine_label: ENGINE_LABELS[value.engine], read_only: readOnly === 1, has_password: hasSecret === 1,
    last_check_ok: checkOk === null ? null : checkOk === 1, secret_store: secretStoreLabel(), node_count: nodes,
  };
}

export function listRemoteDatabases(): RemoteDatabaseView[] {
  return (db().prepare('SELECT * FROM remote_databases ORDER BY name COLLATE NOCASE').all() as RemoteDatabaseRow[]).map(remoteDatabaseView);
}

/** Matches a connection by name, for space files from another computer. */
export function findRemoteDatabaseByName(name: string, engine?: string): RemoteDatabaseRow | null {
  const rows = db().prepare('SELECT * FROM remote_databases WHERE name = ? COLLATE NOCASE').all(name) as RemoteDatabaseRow[];
  return rows.find((candidate) => !engine || candidate.engine === engine) ?? null;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function text(value: unknown, label: string, max: number, required: boolean): string {
  if (value === undefined || value === null) {
    if (required) throw new RemoteDatabaseError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new RemoteDatabaseError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new RemoteDatabaseError(`${label} is required.`);
  if (trimmed.length > max) throw new RemoteDatabaseError(`${label} can be at most ${max} characters.`);
  return trimmed;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new RemoteDatabaseError(`${label} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

function host(value: unknown): string {
  const result = text(value, 'Host', 255, true);
  if (!/^[A-Za-z0-9._\-:[\]]+$/.test(result)) throw new RemoteDatabaseError('Host must be a server name or IP address, like db.example.com.');
  return result;
}

function port(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 65535) throw new RemoteDatabaseError('Port must be a number from 1 to 65535.');
  return number;
}

function envVar(value: unknown): string {
  const result = text(value, 'Environment variable', 120, true);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(result)) throw new RemoteDatabaseError('Environment variable must be a name like PG_PASSWORD.');
  return result;
}

function uniqueName(name: string, exceptId: string | null): void {
  const clash = db().prepare('SELECT id FROM remote_databases WHERE name = ? COLLATE NOCASE AND id IS NOT ?').get(name, exceptId);
  if (clash) throw new RemoteDatabaseError(`There is already a remote database named "${name}".`, 409);
}

function checkAuth(engine: RemoteEngine, auth: RemoteAuth, username: string): void {
  if (auth === 'entra' && engine === 'mysql') throw new RemoteDatabaseError('Microsoft Entra sign-in is supported here for SQL Server and PostgreSQL.');
  if ((auth === 'password' || auth === 'env') && !username) throw new RemoteDatabaseError('User name is required.');
  if (auth === 'entra' && engine === 'postgres' && !username) throw new RemoteDatabaseError('User name is required (your Entra user or group name).');
}

// ---------------------------------------------------------------------------
// Create, update, delete
// ---------------------------------------------------------------------------

export async function createRemoteDatabase(input: Record<string, unknown>): Promise<RemoteDatabaseRow> {
  const count = (db().prepare('SELECT COUNT(*) AS n FROM remote_databases').get() as { n: number }).n;
  if (count >= MAX_CONNECTIONS) throw new RemoteDatabaseError(`You can have at most ${MAX_CONNECTIONS} remote databases.`, 409);
  const name = text(input.name, 'Name', 80, true);
  uniqueName(name, null);
  const engine = oneOf(input.engine, ENGINES, 'Engine');
  const auth = input.auth === undefined ? 'password' : oneOf(input.auth, AUTHS, 'Sign-in');
  const username = text(input.username, 'User name', 128, false);
  checkAuth(engine, auth, username);
  const password = auth === 'password' ? text(input.password, 'Password', 1024, false) : '';
  if (auth === 'password' && !password) throw new RemoteDatabaseError('Password is required.');
  const env = auth === 'env' ? envVar(input.envVar) : null;
  const tls = input.tls === undefined ? 'verify' : oneOf(input.tls, TLS_MODES, 'Encryption');
  const where = { host: host(input.host), port: port(input.port), database: text(input.database, 'Database', 128, false) };
  // Everything is checked before the secret is stored, so a bad form leaves nothing behind.
  const id = randomUUID();
  if (password) await setSecret(secretKey(id), password);
  const timestamp = now();
  try {
    uniqueName(name, null);
    db().prepare(`
      INSERT INTO remote_databases (id, name, engine, host, port, database_name, username, auth, env_var, tls, read_only, has_secret, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, engine, where.host, where.port, where.database, username, auth, env, tls,
      input.readOnly === false ? 0 : 1, password ? 1 : 0, timestamp, timestamp);
  } catch (error) {
    if (password) await deleteSecret(secretKey(id)).catch(() => {});
    throw error;
  }
  messagingChanged();
  return row(id)!;
}

export async function updateRemoteDatabase(id: string, patch: Record<string, unknown>): Promise<RemoteDatabaseRow> {
  const before = requireRow(id);
  const name = patch.name === undefined ? before.name : text(patch.name, 'Name', 80, true);
  if (name !== before.name) uniqueName(name, id);
  const engine = patch.engine === undefined ? before.engine : oneOf(patch.engine, ENGINES, 'Engine');
  const auth = patch.auth === undefined ? before.auth : oneOf(patch.auth, AUTHS, 'Sign-in');
  const username = patch.username === undefined ? before.username : text(patch.username, 'User name', 128, false);
  checkAuth(engine, auth, username);
  const password = auth === 'password' && patch.password !== undefined ? text(patch.password, 'Password', 1024, false) : '';
  const hasSecret = auth === 'password' ? (password ? 1 : before.has_secret) : 0;
  if (auth === 'password' && !hasSecret) throw new RemoteDatabaseError('Password is required.');
  const env = auth === 'env' ? envVar(patch.envVar === undefined ? before.env_var : patch.envVar) : null;
  const target = {
    host: patch.host === undefined ? before.host : host(patch.host),
    port: patch.port === undefined ? before.port : port(patch.port),
    database: patch.database === undefined ? before.database_name : text(patch.database, 'Database', 128, false),
    tls: patch.tls === undefined ? before.tls : oneOf(patch.tls, TLS_MODES, 'Encryption'),
  };
  // Only touch the stored password once the whole change is valid.
  if (password) await setSecret(secretKey(id), password);
  const readOnly = patch.readOnly === undefined ? before.read_only : (patch.readOnly === false ? 0 : 1);
  const connectionChanged = engine !== before.engine || target.host !== before.host || target.port !== before.port
    || target.database !== before.database_name || username !== before.username || auth !== before.auth || !!password || target.tls !== before.tls || env !== before.env_var;
  db().prepare(`
    UPDATE remote_databases SET name = ?, engine = ?, host = ?, port = ?, database_name = ?, username = ?, auth = ?, env_var = ?, tls = ?,
      read_only = ?, has_secret = ?, updated_at = ?${connectionChanged ? ', last_check_at = NULL, last_check_ok = NULL, last_check_message = NULL' : ''}
    WHERE id = ?
  `).run(name, engine, target.host, target.port, target.database, username, auth, env, target.tls, readOnly, hasSecret, now(), id);
  if (!hasSecret && before.has_secret) await deleteSecret(secretKey(id)).catch(() => {});
  messagingChanged();
  return row(id)!;
}

/** Nodes that used it stay on their maps, waiting for another connection. */
export async function deleteRemoteDatabase(id: string): Promise<void> {
  const before = requireRow(id);
  db().transaction(() => {
    db().prepare('UPDATE database_nodes SET remote_id = NULL WHERE remote_id = ?').run(id);
    db().prepare('DELETE FROM remote_databases WHERE id = ?').run(id);
  })();
  if (before.has_secret) await deleteSecret(secretKey(id)).catch(() => {});
  messagingChanged();
}

// ---------------------------------------------------------------------------
// Connecting
// ---------------------------------------------------------------------------

type TokenCredential = { getToken(scope: string): Promise<{ token: string } | null> };
let credential: TokenCredential | null = null;

async function entraToken(engine: RemoteEngine): Promise<string> {
  const scope = engine === 'sqlserver' ? 'https://database.windows.net/.default' : 'https://ossrdbms-aad.database.windows.net/.default';
  try {
    if (!credential) {
      const { DefaultAzureCredential } = await import('@azure/identity');
      credential = new DefaultAzureCredential();
    }
    const token = await credential.getToken(scope);
    if (!token?.token) throw new Error('no token');
    return token.token;
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new RemoteDatabaseError(`Could not get a Microsoft Entra token. Sign in with "az login" on this computer and try again. (${detail.slice(0, 300)})`, 401);
  }
}

/** Everything needed to connect, with the password read from the secret store. Stays on the server. */
export async function remoteTarget(value: RemoteDatabaseRow): Promise<RemoteTarget> {
  let password: string | null = null;
  let accessToken: string | null = null;
  if (value.auth === 'password') {
    password = await getSecret(secretKey(value.id));
    if (password === null) throw new RemoteDatabaseError(`The password for "${value.name}" is missing from ${secretStoreLabel()}. Edit the remote database in Machines and enter it again.`, 409);
  } else if (value.auth === 'env') {
    password = value.env_var ? process.env[value.env_var] ?? null : null;
    if (password === null) throw new RemoteDatabaseError(`The environment variable ${value.env_var} is not set for AI Space.`, 409);
  } else if (value.auth === 'entra') {
    const token = await entraToken(value.engine);
    if (value.engine === 'sqlserver') accessToken = token;
    else password = token;
  }
  return {
    engine: value.engine, host: value.host, port: value.port, database: value.database_name, user: value.username,
    password, accessToken, tls: value.tls,
  };
}

const running = new Map<string, number>();

/** At most a few queries at a time per connection, so agents cannot flood a server. */
export async function withRemoteSlot<T>(id: string, work: () => Promise<T>): Promise<T> {
  const count = running.get(id) ?? 0;
  if (count >= MAX_RUNNING_PER_CONNECTION) {
    throw new RemoteDatabaseError(`This remote database already has ${MAX_RUNNING_PER_CONNECTION} queries running. Try again in a moment.`, 429);
  }
  running.set(id, count + 1);
  try {
    return await work();
  } finally {
    const left = (running.get(id) ?? 1) - 1;
    if (left <= 0) running.delete(id);
    else running.set(id, left);
  }
}

export async function checkRemoteDatabase(id: string): Promise<RemoteDatabaseView & { check: { ok: boolean; message: string; ms: number | null } }> {
  const value = requireRow(id);
  let ok = false;
  let message: string;
  let ms: number | null = null;
  try {
    const result = await withRemoteSlot(id, async () => checkRemote(await remoteTarget(value)));
    ok = true;
    ms = result.ms;
    message = result.version ? `Connected · ${result.version}` : 'Connected';
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  if (row(id)) {
    db().prepare('UPDATE remote_databases SET last_check_at = ?, last_check_ok = ?, last_check_message = ? WHERE id = ?').run(now(), ok ? 1 : 0, message.slice(0, 500), id);
    messagingChanged();
  }
  return { ...remoteDatabaseView(requireRow(id)), check: { ok, message, ms } };
}

export { DEFAULT_PORTS, ENGINE_LABELS, RemoteDbError };

// ---------------------------------------------------------------------------
// HTTP (browser only; agents use remote databases through database nodes)
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof RemoteDatabaseError || error instanceof RemoteDbError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function param(req: Request): string {
  const raw = (req.params as Record<string, string | string[]>).id;
  return Array.isArray(raw) ? raw[0] : raw;
}

export function remoteDatabasesRouter() {
  const router = Router();
  router.get('/', handle((_req, res) => res.json({ remoteDatabases: listRemoteDatabases(), secretStore: secretStoreLabel(), defaultPorts: DEFAULT_PORTS })));
  router.post('/', handle(async (req, res) => res.status(201).json(remoteDatabaseView(await createRemoteDatabase(req.body ?? {})))));
  router.patch('/:id', handle(async (req, res) => res.json(remoteDatabaseView(await updateRemoteDatabase(param(req), req.body ?? {})))));
  router.delete('/:id', handle(async (req, res) => { await deleteRemoteDatabase(param(req)); res.json({ ok: true }); }));
  router.post('/:id/check', handle(async (req, res) => res.json(await checkRemoteDatabase(param(req)))));
  return router;
}
