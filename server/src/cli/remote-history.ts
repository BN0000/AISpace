import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { getDbPath } from '../db/db';

/**
 * Copilot saves a conversation on the machine that runs it. For sessions on
 * remote machines the runner sends the conversation back, and AI Space keeps
 * it here with the same tables as Copilot's own session store, so every
 * history reader can use one set of queries for both.
 */

export const REMOTE_TEXT_LIMIT = 20_000;
export const REMOTE_TURNS_PER_UPLOAD = 200;

let handle: Database.Database | null = null;
let handlePath = '';

function historyPath(): string {
  return process.env.CLI_MANAGER_REMOTE_HISTORY_PATH
    || path.join(path.dirname(getDbPath()), 'remote-history.db');
}

/** `create` is false for readers, so reading never leaves an empty file behind. */
export function getRemoteHistoryDb(create = false): Database.Database | null {
  const file = historyPath();
  if (handle?.open && handlePath === file) return handle;
  if (!create && !fs.existsSync(file)) return null;
  try {
    handle = new Database(file);
    handlePath = file;
    handle.pragma('journal_mode = WAL');
    handle.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        cwd TEXT,
        repository TEXT,
        branch TEXT,
        summary TEXT,
        machine_id TEXT,
        ai_session_id TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        user_message TEXT,
        assistant_response TEXT,
        timestamp TEXT DEFAULT (datetime('now')),
        UNIQUE(session_id, turn_index)
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        checkpoint_number INTEGER NOT NULL,
        title TEXT,
        overview TEXT,
        work_done TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE(session_id, checkpoint_number)
      );
    `);
    return handle;
  } catch {
    handle = null;
    return null;
  }
}

export function closeRemoteHistoryDb(): void {
  if (handle?.open) handle.close();
  handle = null;
}

/** The synced copy that holds this Copilot session, if any. */
export function remoteHistoryFor(copilotSessionId: string): Database.Database | null {
  const db = getRemoteHistoryDb();
  if (!db) return null;
  try {
    return db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(copilotSessionId) ? db : null;
  } catch {
    return null;
  }
}

export function getRemoteHistorySignature(): string {
  const file = historyPath();
  return [file, `${file}-wal`].map((name) => {
    try {
      const stat = fs.statSync(name);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return 'missing';
    }
  }).join('|');
}

export interface RemoteHistoryUpload {
  reset: boolean;
  title: string | null;
  cwd: string | null;
  checkpoint: { number: number; title: string | null; overview: string | null; work_done: string | null } | null;
  turns: { index: number; user: string | null; assistant: string | null; timestamp: string | null }[];
}

const text = (value: unknown, limit = REMOTE_TEXT_LIMIT): string | null =>
  typeof value === 'string' ? value.slice(0, limit) : null;

/** Throws a message meant for the runner when the upload is malformed. */
export function parseRemoteHistoryUpload(body: unknown): RemoteHistoryUpload {
  const input = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const turns = input.turns === undefined ? [] : input.turns;
  if (!Array.isArray(turns) || turns.length > REMOTE_TURNS_PER_UPLOAD) {
    throw new Error(`turns must be a list of at most ${REMOTE_TURNS_PER_UPLOAD} turns.`);
  }
  const parsedTurns = turns.map((turn) => {
    const item = turn && typeof turn === 'object' ? turn as Record<string, unknown> : {};
    const index = item.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 1_000_000) {
      throw new Error('Every turn needs a whole-number index.');
    }
    return { index, user: text(item.user), assistant: text(item.assistant), timestamp: text(item.timestamp, 40) };
  });
  let checkpoint: RemoteHistoryUpload['checkpoint'] = null;
  if (input.checkpoint && typeof input.checkpoint === 'object') {
    const value = input.checkpoint as Record<string, unknown>;
    if (typeof value.number === 'number' && Number.isInteger(value.number) && value.number >= 0) {
      checkpoint = {
        number: value.number, title: text(value.title, 300),
        overview: text(value.overview), work_done: text(value.work_done),
      };
    }
  }
  return { reset: input.reset === true, title: text(input.title, 300), cwd: text(input.cwd, 1000), checkpoint, turns: parsedTurns };
}

export function saveRemoteHistory(
  copilotSessionId: string, owner: { machineId: string; sessionId: string }, upload: RemoteHistoryUpload
): void {
  const db = getRemoteHistoryDb(true);
  if (!db) throw new Error('AI Space could not open its copy of remote conversations.');
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO sessions (id, cwd, summary, machine_id, ai_session_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        cwd = COALESCE(excluded.cwd, sessions.cwd),
        summary = COALESCE(excluded.summary, sessions.summary),
        machine_id = excluded.machine_id,
        ai_session_id = excluded.ai_session_id,
        updated_at = excluded.updated_at
    `).run(copilotSessionId, upload.cwd, upload.title, owner.machineId, owner.sessionId, now, now);
    if (upload.reset) {
      db.prepare('DELETE FROM turns WHERE session_id = ?').run(copilotSessionId);
      db.prepare('DELETE FROM checkpoints WHERE session_id = ?').run(copilotSessionId);
    }
    const saveTurn = db.prepare(`
      INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id, turn_index) DO UPDATE SET
        user_message = excluded.user_message,
        assistant_response = excluded.assistant_response,
        timestamp = excluded.timestamp
    `);
    for (const turn of upload.turns) saveTurn.run(copilotSessionId, turn.index, turn.user, turn.assistant, turn.timestamp ?? now);
    if (upload.checkpoint) {
      db.prepare(`
        INSERT INTO checkpoints (session_id, checkpoint_number, title, overview, work_done)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(session_id, checkpoint_number) DO UPDATE SET
          title = excluded.title, overview = excluded.overview, work_done = excluded.work_done
      `).run(copilotSessionId, upload.checkpoint.number, upload.checkpoint.title,
        upload.checkpoint.overview, upload.checkpoint.work_done);
    }
  })();
}
