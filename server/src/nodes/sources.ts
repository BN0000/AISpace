import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { getDb } from '../db/db';
import { getSession, getSessionByToken } from './sessions/sessions';
import { cardStyleValue } from './node-style';
import { messagingChanged, setSourceProvider } from '../teamwork/messaging';

/**
 * Source nodes: an external source on the map (a web page, a repository, an
 * API, or anything else with a link). A line from a source to a session tells
 * that session about it: the source shows in its instructions and in
 * GET /api/agent/sources. A source holds a link and notes, never secrets.
 */

export const SOURCE_KINDS = ['web', 'repo', 'api', 'other'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export type SourceProvider = 'github' | 'azure_devops' | null;

export class SourceError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export interface SourceRow {
  id: string;
  tab_id: string | null;
  name: string;
  kind: SourceKind;
  url: string;
  provider: SourceProvider;
  notes: string;
  position_x: number;
  position_y: number;
  card_size: string | null;
  card_color: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface LinkRow { source_id: string; session_id: string; created_at: string }

export interface SourceView extends SourceRow {
  links: (LinkRow & { session_name: string })[];
}

const MAX_SOURCES_PER_TAB = 200;
const MAX_URL = 2_000;
const MAX_NOTES = 4_000;

const db = () => getDb();
const now = () => new Date().toISOString();

let onSessionsChanged: (sessionIds: string[]) => void = () => {};

/** Called with the sessions whose instructions list a source that changed. */
export function setSourceSessionsChangedHandler(handler: (sessionIds: string[]) => void): void {
  onSessionsChanged = handler;
}

function changed(sessionIds: string[] = []): void {
  messagingChanged();
  if (sessionIds.length > 0) {
    try { onSessionsChanged(sessionIds); } catch (error) {
      console.error('[sources] Could not refresh session instructions:', error);
    }
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function sourceRow(id: string): SourceRow | null {
  return (db().prepare('SELECT * FROM source_nodes WHERE id = ?').get(id) as SourceRow | undefined) ?? null;
}

function requireSource(id: string): SourceRow {
  const row = sourceRow(id);
  if (!row) throw new SourceError('Source not found.', 404);
  return row;
}

function linksOf(id: string): LinkRow[] {
  return db().prepare('SELECT * FROM source_links WHERE source_id = ? ORDER BY created_at').all(id) as LinkRow[];
}

const linkedSessionIds = (id: string) => linksOf(id).map((link) => link.session_id);
const nameOf = (id: string) => getSession(id)?.name ?? 'Deleted session';

export function sourceView(row: SourceRow): SourceView {
  return { ...row, links: linksOf(row.id).map((link) => ({ ...link, session_name: nameOf(link.session_id) })) };
}

export function listSources(): SourceView[] {
  return (db().prepare('SELECT * FROM source_nodes ORDER BY created_at').all() as SourceRow[]).map(sourceView);
}

export function getSource(id: string): SourceView {
  return sourceView(requireSource(id));
}

/** The sources a session has a line from, oldest first. */
export function sourcesForSession(sessionId: string): SourceRow[] {
  return db().prepare(
    'SELECT s.* FROM source_nodes s JOIN source_links l ON l.source_id = s.id WHERE l.session_id = ? ORDER BY s.created_at'
  ).all(sessionId) as SourceRow[];
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw new SourceError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new SourceError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new SourceError(`${label} is required.`);
  if (trimmed.length > max) throw new SourceError(`${label} can be at most ${max} characters.`, 413);
  return trimmed;
}

function kindOf(value: unknown, fallback?: SourceKind): SourceKind {
  if (value === undefined && fallback) return fallback;
  if (typeof value !== 'string' || !(SOURCE_KINDS as readonly string[]).includes(value)) {
    throw new SourceError(`kind must be one of: ${SOURCE_KINDS.join(', ')}.`);
  }
  return value as SourceKind;
}

/** A clean http(s) link, or '' when none was given and none is needed. Sign-in details in the link are refused. */
export function checkSourceUrl(value: unknown, kind: SourceKind): string {
  const raw = text(value, 'Link', MAX_URL, false);
  if (!raw) {
    if (kind === 'other') return '';
    throw new SourceError('Link is required.');
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new SourceError('Link must be a web address, like https://example.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SourceError('Link must start with https:// or http://.');
  if (!url.hostname) throw new SourceError('Link must have a host name.');
  if (url.username || url.password) throw new SourceError('Remove the user name or password from the link. Sources never store sign-in details.');
  return url.toString();
}

/** Which code host a repository link points at. */
export function detectProvider(url: string): SourceProvider {
  if (!url) return null;
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  if (host === 'github.com' || host.endsWith('.github.com') || host.endsWith('.ghe.com')) return 'github';
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) return 'azure_devops';
  return null;
}

function tabIdOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !db().prepare('SELECT 1 FROM tabs WHERE id = ?').get(value)) {
    throw new SourceError('Choose an existing project.');
  }
  return value;
}

const position = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export function createSource(input: {
  name?: unknown; kind?: unknown; url?: unknown; notes?: unknown; tabId?: unknown; posX?: unknown; posY?: unknown;
  createdBySessionId?: string | null;
}): SourceRow {
  const kind = kindOf(input.kind ?? 'web');
  const url = checkSourceUrl(input.url, kind);
  const fallbackName = url ? new URL(url).hostname.replace(/^www\./, '') : 'Source';
  const name = text(input.name ?? '', 'Name', 120, false) || fallbackName;
  const notes = text(input.notes, 'Notes', MAX_NOTES, false);
  const tabId = tabIdOf(input.tabId);
  const count = (db().prepare('SELECT COUNT(*) AS n FROM source_nodes WHERE tab_id IS ?').get(tabId) as { n: number }).n;
  if (count >= MAX_SOURCES_PER_TAB) throw new SourceError(`A project can have at most ${MAX_SOURCES_PER_TAB} sources.`, 409);
  const id = randomUUID();
  const timestamp = now();
  db().prepare(`
    INSERT INTO source_nodes (id, tab_id, name, kind, url, provider, notes, position_x, position_y, created_by_session_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, tabId, name, kind, url, kind === 'repo' ? detectProvider(url) : null, notes,
    position(input.posX), position(input.posY), input.createdBySessionId ?? null, timestamp, timestamp);
  changed();
  return sourceRow(id)!;
}

export function updateSource(id: string, patch: Record<string, unknown>): SourceRow {
  const row = requireSource(id);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => { sets.push(`${column} = ?`); values.push(value); };
  let content = false;
  if (patch.name !== undefined) {
    const name = text(patch.name, 'Name', 120);
    if (name !== row.name) { set('name', name); content = true; }
  }
  const kind = kindOf(patch.kind, row.kind);
  if (patch.kind !== undefined || patch.url !== undefined) {
    const url = checkSourceUrl(patch.url !== undefined ? patch.url : row.url, kind);
    if (kind !== row.kind) { set('kind', kind); content = true; }
    if (url !== row.url) { set('url', url); content = true; }
    const provider = kind === 'repo' ? detectProvider(url) : null;
    if (provider !== row.provider) set('provider', provider);
  }
  if (patch.notes !== undefined) {
    const notes = text(patch.notes, 'Notes', MAX_NOTES, false);
    if (notes !== row.notes) { set('notes', notes); content = true; }
  }
  for (const [key, column] of [['posX', 'position_x'], ['posY', 'position_y']] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== 'number' || !Number.isFinite(patch[key])) throw new SourceError('Position must be a number.');
      set(column, patch[key]);
    }
  }
  for (const field of ['card_size', 'card_color'] as const) {
    if (patch[field] === undefined) continue;
    const result = cardStyleValue(field, patch[field]);
    if ('error' in result) throw new SourceError(result.error);
    set(field, result.value);
  }
  if (sets.length > 0) {
    if (content) set('updated_at', now());
    db().prepare(`UPDATE source_nodes SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    changed(content ? linkedSessionIds(id) : []);
  }
  return sourceRow(id)!;
}

export function deleteSource(id: string): void {
  requireSource(id);
  const sessions = linkedSessionIds(id);
  db().prepare('DELETE FROM source_nodes WHERE id = ?').run(id);
  changed(sessions);
}

export function setSourceLink(id: string, sessionId: unknown): LinkRow {
  const row = requireSource(id);
  if (typeof sessionId !== 'string') throw new SourceError('sessionId is required.');
  const session = getSession(sessionId);
  if (!session) throw new SourceError('Session not found.', 404);
  if (session.kind === 'document') throw new SourceError('Connect a source to a session, not a document.', 409);
  if (row.tab_id && session.tab_id !== row.tab_id) throw new SourceError('The session must be in the same project as the source.');
  const exists = db().prepare('SELECT 1 FROM source_links WHERE source_id = ? AND session_id = ?').get(id, sessionId);
  if (!exists) {
    db().prepare('INSERT INTO source_links (source_id, session_id, created_at) VALUES (?, ?, ?)').run(id, sessionId, now());
    changed([sessionId]);
  }
  return db().prepare('SELECT * FROM source_links WHERE source_id = ? AND session_id = ?').get(id, sessionId) as LinkRow;
}

export function removeSourceLink(id: string, sessionId: string): void {
  requireSource(id);
  const result = db().prepare('DELETE FROM source_links WHERE source_id = ? AND session_id = ?').run(id, sessionId);
  if (result.changes === 0) throw new SourceError('Link not found.', 404);
  changed([sessionId]);
}

// ---------------------------------------------------------------------------
// Export and import
// ---------------------------------------------------------------------------

export interface SourceSnapshot {
  key: string;
  name: string;
  kind: SourceKind;
  url: string;
  notes: string;
  position_x: number;
  position_y: number;
  card_size: string | null;
  card_color: string | null;
  /** Keys of the sessions the source has a line to. */
  session_keys: string[];
}

/** The space's sources, with session ids swapped for the caller's keys; links to sessions without a key are dropped. */
export function snapshotSources(tabId: string, keyOf: (sessionId: string) => string | undefined): SourceSnapshot[] {
  const rows = db().prepare('SELECT * FROM source_nodes WHERE tab_id = ? ORDER BY created_at').all(tabId) as SourceRow[];
  return rows.map((row, index) => ({
    key: `source-${index + 1}`,
    name: row.name,
    kind: row.kind,
    url: row.url,
    notes: row.notes,
    position_x: row.position_x,
    position_y: row.position_y,
    card_size: row.card_size,
    card_color: row.card_color,
    session_keys: linksOf(row.id).map((link) => keyOf(link.session_id)).filter((key): key is string => !!key),
  }));
}

/** Check sources read from a file; anything unsafe or malformed is dropped. */
export function parseSourceSnapshots(value: unknown): SourceSnapshot[] {
  if (!Array.isArray(value)) return [];
  const out: SourceSnapshot[] = [];
  for (const [index, item] of value.slice(0, MAX_SOURCES_PER_TAB).entries()) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    try {
      const kind = kindOf(raw.kind ?? 'web');
      const url = checkSourceUrl(raw.url, kind);
      const style = (field: 'card_size' | 'card_color') => {
        const result = cardStyleValue(field, raw[field] ?? null);
        return 'error' in result ? null : result.value;
      };
      out.push({
        key: typeof raw.key === 'string' && /^[\w-]{1,40}$/.test(raw.key) ? raw.key : `source-${index + 1}`,
        name: text(raw.name ?? '', 'Name', 120, false) || (url ? new URL(url).hostname : 'Source'),
        kind,
        url,
        notes: typeof raw.notes === 'string' ? raw.notes.slice(0, MAX_NOTES) : '',
        position_x: position(raw.position_x),
        position_y: position(raw.position_y),
        card_size: style('card_size'),
        card_color: style('card_color'),
        session_keys: Array.isArray(raw.session_keys) ? raw.session_keys.filter((key): key is string => typeof key === 'string').slice(0, 500) : [],
      });
    } catch {
      // Skip a source whose link is not allowed.
    }
  }
  return out;
}

/** Add sources to a space; session keys are turned back into ids with idOf. */
export function restoreSources(tabId: string, sources: SourceSnapshot[], idOf: (key: string) => string | undefined): void {
  if (sources.length === 0) return;
  const insert = db().prepare(`
    INSERT INTO source_nodes (id, tab_id, name, kind, url, provider, notes, position_x, position_y, card_size, card_color, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const link = db().prepare('INSERT OR IGNORE INTO source_links (source_id, session_id, created_at) VALUES (?, ?, ?)');
  const sessions = new Set<string>();
  for (const source of sources) {
    const id = randomUUID();
    const timestamp = now();
    insert.run(id, tabId, source.name, source.kind, source.url, source.kind === 'repo' ? detectProvider(source.url) : null, source.notes,
      source.position_x, source.position_y, source.card_size, source.card_color, timestamp, timestamp);
    for (const key of source.session_keys) {
      const sessionId = idOf(key);
      const session = sessionId ? getSession(sessionId) : null;
      if (!session || session.kind === 'document') continue;
      link.run(id, session.id, timestamp);
      sessions.add(session.id);
    }
  }
  changed([...sessions]);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof SourceError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function param(req: Request, name: string): string {
  const raw = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

export function sourcesRouter() {
  const router = Router();
  router.get('/', handle((_req, res) => res.json(listSources())));
  router.post('/', handle((req, res) => {
    const { name, kind, url, notes, tabId, posX, posY } = req.body ?? {};
    res.status(201).json(sourceView(createSource({ name, kind, url, notes, tabId, posX, posY })));
  }));
  router.get('/:id', handle((req, res) => res.json(getSource(param(req, 'id')))));
  router.patch('/:id', handle((req, res) => res.json(sourceView(updateSource(param(req, 'id'), req.body ?? {})))));
  router.delete('/:id', handle((req, res) => { deleteSource(param(req, 'id')); res.json({ ok: true }); }));
  router.post('/:id/links', handle((req, res) => {
    setSourceLink(param(req, 'id'), req.body?.sessionId);
    res.status(201).json(getSource(param(req, 'id')));
  }));
  router.delete('/:id/links/:sessionId', handle((req, res) => {
    removeSourceLink(param(req, 'id'), param(req, 'sessionId'));
    res.json(getSource(param(req, 'id')));
  }));
  return router;
}

export function agentSourceView(row: SourceRow) {
  return { id: row.id, name: row.name, kind: row.kind, provider: row.provider, url: row.url, notes: row.notes };
}

export function initSources(): void {
  setSourceProvider(listSources);
}

/** Agent route (session token): the sources connected to you. */
export function agentSourcesRouter() {
  const router = Router();
  router.use((req, res, next) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') return res.status(401).json({ error: 'A valid AI Space session token is required.' });
    res.locals.sourceSessionId = session.id;
    next();
  });
  router.get('/', handle((_req, res) => res.json({ sources: sourcesForSession(res.locals.sourceSessionId).map(agentSourceView) })));
  router.get('/:id', handle((req, res) => {
    const row = sourcesForSession(res.locals.sourceSessionId).find((source) => source.id === param(req, 'id'));
    if (!row) throw new SourceError('Source not found, or it is not connected to you.', 404);
    res.json(agentSourceView(row));
  }));
  return router;
}
