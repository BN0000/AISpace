import { randomUUID } from 'crypto';
import { getDb } from '../../db/db';

/**
 * Document folders keep a busy map tidy: Markdown documents filed in a folder
 * are drawn inside the folder card instead of as their own cards. This is only
 * about the map. Links, context sharing and access stay exactly as they are.
 *
 * A folder can belong to a session and collect new documents from it, so a
 * session that writes many documents fills its folder instead of the map.
 */

export const MAX_FOLDER_NAME = 80;
export const MAX_FOLDERS_PER_SPACE = 100;
/** Width and a typical height of the folder card, to place things beside it. */
export const FOLDER_CARD = { width: 260, height: 220 };

export interface DocFolder {
  id: string;
  tab_id: string | null;
  name: string;
  owner_session_id: string | null;
  owner_name: string | null;
  auto_file: boolean;
  position_x: number;
  position_y: number;
  /** Documents in the folder, oldest first. Only ones still on the folder's space. */
  document_ids: string[];
  created_at: string;
  updated_at: string;
}

interface FolderRow {
  id: string;
  tab_id: string | null;
  name: string;
  owner_session_id: string | null;
  auto_file: number;
  position_x: number;
  position_y: number;
  created_at: string;
  updated_at: string;
}

interface DocRow { id: string; kind: string | null; tab_id: string | null; position_x: number; position_y: number }

export class DocFolderError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const now = () => new Date().toISOString();

function cleanName(value: unknown): string {
  if (typeof value !== 'string') throw new DocFolderError('Give the folder a name.');
  const name = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw new DocFolderError('Give the folder a name.');
  return name.length > MAX_FOLDER_NAME ? name.slice(0, MAX_FOLDER_NAME).trim() : name;
}

function cleanNumber(value: unknown, label: string): number {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || Math.abs(number) > 1e7) {
    throw new DocFolderError(`${label} must be a number.`);
  }
  return Math.round(number);
}

function folderRow(id: string): FolderRow | null {
  return (getDb().prepare('SELECT * FROM doc_folders WHERE id = ?').get(id) as FolderRow | undefined) ?? null;
}

function requireFolder(id: string): FolderRow {
  const row = folderRow(id);
  if (!row) throw new DocFolderError('Folder not found.', 404);
  return row;
}

function documentRow(id: string): DocRow | null {
  return (getDb().prepare('SELECT id, kind, tab_id, position_x, position_y FROM sessions WHERE id = ?').get(id) as DocRow | undefined) ?? null;
}

function view(row: FolderRow, items: Map<string, string[]>, names: Map<string, string>): DocFolder {
  return {
    id: row.id,
    tab_id: row.tab_id,
    name: row.name,
    owner_session_id: row.owner_session_id,
    owner_name: row.owner_session_id ? names.get(row.owner_session_id) ?? null : null,
    auto_file: row.auto_file === 1 && !!row.owner_session_id,
    position_x: row.position_x,
    position_y: row.position_y,
    document_ids: items.get(row.id) ?? [],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function folderItems(folderId?: string): Map<string, string[]> {
  // A document moved to another space leaves its folder behind on the map.
  const rows = getDb().prepare(`
    SELECT i.folder_id, i.document_id FROM doc_folder_items i
    JOIN doc_folders f ON f.id = i.folder_id
    JOIN sessions s ON s.id = i.document_id
    WHERE s.kind = 'document' AND s.tab_id IS f.tab_id ${folderId ? 'AND i.folder_id = ?' : ''}
    ORDER BY i.added_at, i.rowid
  `).all(...(folderId ? [folderId] : [])) as { folder_id: string; document_id: string }[];
  const items = new Map<string, string[]>();
  for (const row of rows) {
    const list = items.get(row.folder_id) ?? [];
    list.push(row.document_id);
    items.set(row.folder_id, list);
  }
  return items;
}

function ownerNames(rows: FolderRow[]): Map<string, string> {
  const ids = [...new Set(rows.map((row) => row.owner_session_id).filter((id): id is string => !!id))];
  if (!ids.length) return new Map();
  const found = getDb().prepare(`SELECT id, name FROM sessions WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { id: string; name: string }[];
  return new Map(found.map((row) => [row.id, row.name]));
}

export function listDocFolders(): DocFolder[] {
  const rows = getDb().prepare('SELECT * FROM doc_folders ORDER BY created_at, id').all() as FolderRow[];
  const items = folderItems();
  const names = ownerNames(rows);
  return rows.map((row) => view(row, items, names));
}

export function getDocFolder(id: string): DocFolder {
  const row = requireFolder(id);
  return view(row, folderItems(id), ownerNames([row]));
}

/** Ids of documents the map draws inside a folder, not as their own cards. */
export function filedDocumentIds(): Set<string> {
  return new Set([...folderItems().values()].flat());
}

export function folderOfDocument(documentId: string): string | null {
  const row = getDb().prepare('SELECT folder_id FROM doc_folder_items WHERE document_id = ?').get(documentId) as { folder_id: string } | undefined;
  return row?.folder_id ?? null;
}

function assertTab(tabId: unknown): string | null {
  if (tabId === null || tabId === undefined || tabId === '') return null;
  if (typeof tabId !== 'string' || !getDb().prepare('SELECT 1 FROM tabs WHERE id = ?').get(tabId)) {
    throw new DocFolderError('Space not found.', 404);
  }
  return tabId;
}

function assertOwner(sessionId: unknown, tabId: string | null): string | null {
  if (sessionId === null || sessionId === undefined || sessionId === '') return null;
  const row = typeof sessionId === 'string' ? documentRow(sessionId) : null;
  if (!row || row.kind === 'document') throw new DocFolderError('The owner must be a session.', 404);
  if (row.tab_id !== tabId) throw new DocFolderError('The owner must be on the same space as the folder.');
  return row.id;
}

export interface NewDocFolder {
  name?: unknown;
  tabId?: unknown;
  posX?: unknown;
  posY?: unknown;
  ownerSessionId?: unknown;
  autoFile?: unknown;
  documentIds?: unknown;
}

export function createDocFolder(input: NewDocFolder): DocFolder {
  const db = getDb();
  const tabId = assertTab(input.tabId);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM doc_folders WHERE tab_id IS ?').get(tabId) as { n: number }).n;
  if (count >= MAX_FOLDERS_PER_SPACE) throw new DocFolderError(`A space can have up to ${MAX_FOLDERS_PER_SPACE} folders.`);
  const name = input.name === undefined ? `Folder ${count + 1}` : cleanName(input.name);
  const owner = assertOwner(input.ownerSessionId, tabId);
  const id = randomUUID();
  const at = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO doc_folders (id, tab_id, name, owner_session_id, auto_file, position_x, position_y, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, tabId, name, owner, owner && input.autoFile !== false ? 1 : 0,
      input.posX === undefined ? 0 : cleanNumber(input.posX, 'posX'),
      input.posY === undefined ? 0 : cleanNumber(input.posY, 'posY'), at, at,
    );
    if (input.documentIds !== undefined) fileInto(id, input.documentIds);
  })();
  return getDocFolder(id);
}

export function updateDocFolder(id: string, patch: Record<string, unknown>): DocFolder {
  const row = requireFolder(id);
  const next = { ...row };
  if (patch.name !== undefined) next.name = cleanName(patch.name);
  if (patch.posX !== undefined) next.position_x = cleanNumber(patch.posX, 'posX');
  if (patch.posY !== undefined) next.position_y = cleanNumber(patch.posY, 'posY');
  if (patch.autoFile !== undefined) {
    if (typeof patch.autoFile !== 'boolean') throw new DocFolderError('autoFile must be true or false.');
    if (patch.autoFile && !row.owner_session_id) throw new DocFolderError('Only a folder that belongs to a session can collect new documents.');
    next.auto_file = patch.autoFile ? 1 : 0;
  }
  getDb().prepare(`UPDATE doc_folders SET name = ?, position_x = ?, position_y = ?, auto_file = ?, updated_at = ? WHERE id = ?`)
    .run(next.name, next.position_x, next.position_y, next.auto_file, now(), id);
  return getDocFolder(id);
}

/**
 * Deleting a folder never deletes documents: they go back on the map, laid out
 * in a small grid where the folder stood.
 */
export function deleteDocFolder(id: string): { documentIds: string[] } {
  const folder = getDocFolder(id);
  const db = getDb();
  const place = db.prepare("UPDATE sessions SET position_x = ?, position_y = ?, updated_at = datetime('now') WHERE id = ?");
  db.transaction(() => {
    folder.document_ids.forEach((documentId, index) => {
      place.run(folder.position_x + (index % 3) * 280, folder.position_y + Math.floor(index / 3) * 170, documentId);
    });
    db.prepare('DELETE FROM doc_folders WHERE id = ?').run(id);
  })();
  return { documentIds: folder.document_ids };
}

function fileInto(folderId: string, documentIds: unknown): string[] {
  const folder = requireFolder(folderId);
  if (!Array.isArray(documentIds) || documentIds.some((value) => typeof value !== 'string')) {
    throw new DocFolderError('documentIds must be a list of document ids.');
  }
  const ids = [...new Set(documentIds as string[])];
  for (const documentId of ids) {
    const doc = documentRow(documentId);
    if (!doc || doc.kind !== 'document') throw new DocFolderError('Only Markdown documents can go in a folder.', 404);
    if (doc.tab_id !== folder.tab_id) throw new DocFolderError('The document and the folder must be on the same space.');
  }
  const db = getDb();
  const insert = db.prepare(`INSERT INTO doc_folder_items (document_id, folder_id, added_at) VALUES (?, ?, ?)
    ON CONFLICT(document_id) DO UPDATE SET folder_id = excluded.folder_id, added_at = excluded.added_at
    WHERE doc_folder_items.folder_id != excluded.folder_id`);
  const at = now();
  for (const documentId of ids) insert.run(documentId, folderId, at);
  if (ids.length) db.prepare('UPDATE doc_folders SET updated_at = ? WHERE id = ?').run(at, folderId);
  return ids;
}

/** Put documents in a folder. A document can be in one folder at a time, so this moves it. */
export function fileDocuments(folderId: string, documentIds: unknown): DocFolder {
  getDb().transaction(() => fileInto(folderId, documentIds))();
  return getDocFolder(folderId);
}

/**
 * Take a document out of its folder and stand it beside the folder, so it shows
 * up where the user is looking. Returns the new spot.
 */
export function takeOutDocument(documentId: string): { folderId: string; position: { x: number; y: number } } {
  const db = getDb();
  const folderId = folderOfDocument(documentId);
  if (!folderId || !filedDocumentIds().has(documentId)) throw new DocFolderError('That document is not in a folder.', 404);
  const folder = requireFolder(folderId);
  const filed = filedDocumentIds();
  const peers = (db.prepare('SELECT id, kind, tab_id, position_x, position_y FROM sessions WHERE tab_id IS ? AND id != ?')
    .all(folder.tab_id, documentId) as DocRow[]).filter((peer) => !filed.has(peer.id));
  const x = folder.position_x + FOLDER_CARD.width + 60;
  let y = folder.position_y;
  for (let i = 0; i < 50 && peers.some((peer) => Math.abs(peer.position_x - x) < 240 && Math.abs(peer.position_y - y) < 150); i++) y += 170;
  db.transaction(() => {
    db.prepare('DELETE FROM doc_folder_items WHERE document_id = ?').run(documentId);
    db.prepare("UPDATE sessions SET position_x = ?, position_y = ?, updated_at = datetime('now') WHERE id = ?").run(x, y, documentId);
    db.prepare('UPDATE doc_folders SET updated_at = ? WHERE id = ?').run(now(), folderId);
  })();
  return { folderId, position: { x, y } };
}

/** Documents a session is joined to by a relationship (boundaries do not count). */
export function documentsOfSession(sessionId: string): string[] {
  const rows = getDb().prepare(`
    SELECT DISTINCT s.id, s.created_at, s.rowid AS seq FROM context_links l
    JOIN sessions s ON s.id = CASE WHEN l.source_session_id = ? THEN l.target_session_id ELSE l.source_session_id END
    JOIN sessions me ON me.id = ?
    WHERE (l.source_session_id = ? OR l.target_session_id = ?) AND l.link_type != 'boundary'
      AND s.kind = 'document' AND s.tab_id IS me.tab_id
    ORDER BY s.created_at, seq
  `).all(sessionId, sessionId, sessionId, sessionId) as { id: string }[];
  return rows.map((row) => row.id);
}

/**
 * Gather a session's documents into its folder, making the folder beside the
 * session first if it has none on this space. New documents from the session
 * land there too.
 */
export function gatherSessionDocuments(sessionId: string): { folder: DocFolder; created: boolean; filed: number } {
  const session = documentRow(sessionId);
  if (!session || session.kind === 'document') throw new DocFolderError('Session not found.', 404);
  const db = getDb();
  const name = (db.prepare('SELECT name FROM sessions WHERE id = ?').get(sessionId) as { name: string }).name;
  const filed = filedDocumentIds();
  const loose = documentsOfSession(sessionId).filter((id) => !filed.has(id));
  const existing = db.prepare('SELECT id FROM doc_folders WHERE owner_session_id = ? AND tab_id IS ? ORDER BY created_at LIMIT 1')
    .get(sessionId, session.tab_id) as { id: string } | undefined;
  if (existing) {
    db.transaction(() => {
      db.prepare('UPDATE doc_folders SET auto_file = 1, updated_at = ? WHERE id = ?').run(now(), existing.id);
      fileInto(existing.id, loose);
    })();
    return { folder: getDocFolder(existing.id), created: false, filed: loose.length };
  }
  const folder = createDocFolder({
    name: `${name} docs`, tabId: session.tab_id, ownerSessionId: sessionId, autoFile: true,
    posX: session.position_x + 340, posY: session.position_y + 200, documentIds: loose,
  });
  return { folder, created: true, filed: loose.length };
}

/**
 * A new document written by a session goes in that session's collecting folder,
 * if it has one on the same space. Returns the folder id, or null.
 */
export function autoFileDocument(sessionId: string, documentId: string): string | null {
  const doc = documentRow(documentId);
  if (!doc || doc.kind !== 'document') return null;
  const folder = getDb().prepare(`SELECT id FROM doc_folders WHERE owner_session_id = ? AND auto_file = 1 AND tab_id IS ?
    ORDER BY created_at LIMIT 1`).get(sessionId, doc.tab_id) as { id: string } | undefined;
  if (!folder) return null;
  getDb().transaction(() => fileInto(folder.id, [documentId]))();
  return folder.id;
}

/** A folder as stored in a project template or a space file: nodes by key, not id. */
export interface FolderSnapshot {
  name: string;
  owner_key: string | null;
  auto_file: boolean;
  position_x: number;
  position_y: number;
  document_keys: string[];
}

/** Folders of a space for a template or file. Only folders and documents the key map knows are kept. */
export function snapshotDocFolders(tabId: string, keyOf: (nodeId: string) => string | undefined): FolderSnapshot[] {
  return listDocFolders().filter((folder) => folder.tab_id === tabId).map((folder) => ({
    name: folder.name,
    owner_key: folder.owner_session_id ? keyOf(folder.owner_session_id) ?? null : null,
    auto_file: folder.auto_file,
    position_x: folder.position_x,
    position_y: folder.position_y,
    document_keys: folder.document_ids.map((id) => keyOf(id)).filter((key): key is string => !!key),
  }));
}

/** Read folders from untrusted JSON. Anything malformed is dropped; old files have none. */
export function parseFolderSnapshots(value: unknown): FolderSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_FOLDERS_PER_SPACE).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    let name: string;
    try { name = cleanName(item.name); } catch { return []; }
    const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e7 ? Math.round(v) : 0);
    const keys = Array.isArray(item.document_keys)
      ? [...new Set(item.document_keys.filter((key): key is string => typeof key === 'string' && key.length > 0 && key.length <= 200))]
      : [];
    return [{
      name,
      owner_key: typeof item.owner_key === 'string' && item.owner_key ? item.owner_key : null,
      auto_file: item.auto_file === true,
      position_x: number(item.position_x),
      position_y: number(item.position_y),
      document_keys: keys,
    }];
  });
}

/**
 * Make folders on a new space from snapshots. Keys that do not map to a node on
 * that space, or map to the wrong kind, are skipped. Returns how many were made.
 * Call inside the caller's transaction.
 */
export function restoreDocFolders(tabId: string, folders: readonly FolderSnapshot[], idOf: (key: string) => string | undefined): number {
  const db = getDb();
  const insert = db.prepare(`INSERT INTO doc_folders (id, tab_id, name, owner_session_id, auto_file, position_x, position_y, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const file = db.prepare('INSERT OR IGNORE INTO doc_folder_items (document_id, folder_id, added_at) VALUES (?, ?, ?)');
  const kindOf = db.prepare('SELECT kind, tab_id FROM sessions WHERE id = ?');
  const onSpace = (id: string | undefined, document: boolean): string | null => {
    if (!id) return null;
    const row = kindOf.get(id) as { kind: string | null; tab_id: string | null } | undefined;
    if (!row || row.tab_id !== tabId || (row.kind === 'document') !== document) return null;
    return id;
  };
  let made = 0;
  for (const folder of folders.slice(0, MAX_FOLDERS_PER_SPACE)) {
    const id = randomUUID();
    const at = now();
    const owner = folder.owner_key ? onSpace(idOf(folder.owner_key), false) : null;
    insert.run(id, tabId, folder.name, owner, owner && folder.auto_file ? 1 : 0, folder.position_x, folder.position_y, at, at);
    for (const key of folder.document_keys) {
      const documentId = onSpace(idOf(key), true);
      if (documentId) file.run(documentId, id, at);
    }
    made++;
  }
  return made;
}
