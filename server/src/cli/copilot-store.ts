import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { getRemoteHistorySignature, remoteHistoryFor } from './remote-history';
import { claudeHistoryStore } from './claude-history';

const COPILOT_DIR =
  process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
const STORE_DB_PATH = process.env.COPILOT_SESSION_STORE_PATH || path.join(COPILOT_DIR, 'session-store.db');
const SESSION_STATE_DIR = path.join(COPILOT_DIR, 'session-state');

export interface CopilotSession {
  id: string;
  summary: string | null;
  cwd: string | null;
  repository: string | null;
  branch: string | null;
  created_at: string;
  updated_at: string;
}

export interface CopilotTurn {
  turn_index: number;
  user_message: string | null;
  assistant_response: string | null;
  timestamp: string;
}

function getStoreDb(): Database.Database | null {
  try {
    if (!fs.existsSync(STORE_DB_PATH)) return null;
    return new Database(STORE_DB_PATH, { readonly: true });
  } catch {
    return null;
  }
}

interface StoreHandle { db: Database.Database; release(): void }

/**
 * The store that holds this Copilot session: Copilot's own store here, or
 * AI Space's synced copy when the session ran on a remote machine.
 */
function storeFor(sessionId: string): StoreHandle | null {
  const local = getStoreDb();
  if (local) {
    try {
      if (local.prepare('SELECT 1 FROM sessions WHERE id = ?').get(sessionId)) {
        return { db: local, release: () => local.close() };
      }
    } catch { /* fall through to the synced copy */ }
    local.close();
  }
  const remote = remoteHistoryFor(sessionId);
  if (remote) return { db: remote, release: () => {} };
  // Claude Code sessions keep their history in their own transcript files.
  const claude = claudeHistoryStore(sessionId);
  return claude ? { db: claude, release: () => {} } : null;
}

export interface ConversationStoreSnapshot {
  status: 'available' | 'pending' | 'unavailable';
  reason: string | null;
  totalTurns: number;
  turns: CopilotTurn[];
}

/** Conversation-only snapshot; history sharing and fork readers stay persisted-only. */
export function readConversationStore(sessionId: string): ConversationStoreSnapshot {
  const unavailable: ConversationStoreSnapshot = {
    status: 'unavailable', reason: 'Copilot saved turns are not readable right now.',
    totalTurns: 0, turns: [],
  };
  const store = storeFor(sessionId);
  if (!store) {
    return isStoreAvailable() ? {
      status: 'pending', reason: 'Copilot has not indexed this linked conversation in its saved history.',
      totalTurns: 0, turns: [],
    } : unavailable;
  }
  const { db } = store;
  try {
    return db.transaction((): ConversationStoreSnapshot => {
      const { count } = db.prepare('SELECT COUNT(*) AS count FROM turns WHERE session_id = ?')
        .get(sessionId) as { count: number };
      const turns = db.prepare(`
        SELECT turn_index, user_message, assistant_response, timestamp FROM (
          SELECT turn_index, user_message, assistant_response, timestamp
          FROM turns WHERE session_id = ? ORDER BY turn_index DESC LIMIT 500
        ) ORDER BY turn_index ASC
      `).all(sessionId) as CopilotTurn[];
      return { status: 'available', reason: null, totalTurns: count, turns };
    })();
  } catch {
    return unavailable;
  } finally {
    store.release();
  }
}

/** Metadata only: a later SQLite projection commit need not append another event. */
export function getCopilotStoreSignature(): string {
  return [STORE_DB_PATH, `${STORE_DB_PATH}-wal`].map((file) => {
    try {
      const stat = fs.statSync(file);
      return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch {
      return 'missing';
    }
  }).join('|') + `|${getRemoteHistorySignature()}`;
}

/** List all Copilot CLI sessions */
export function listCopilotSessions(limit = 50): CopilotSession[] {
  const db = getStoreDb();
  if (!db) return [];
  try {
    return db.prepare(
      'SELECT id, summary, cwd, repository, branch, created_at, updated_at FROM sessions ORDER BY created_at DESC LIMIT ?'
    ).all(limit) as CopilotSession[];
  } finally {
    db.close();
  }
}

/** When Copilot last touched each of these sessions (its own `updated_at`). */
export function getCopilotSessionsUpdatedAt(sessionIds: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  if (sessionIds.length === 0) return found;
  const db = getStoreDb();
  if (!db) return found;
  try {
    const query = db.prepare('SELECT id, updated_at FROM sessions WHERE id = ?');
    for (const id of sessionIds) {
      const row = query.get(id) as { id: string; updated_at: string | null } | undefined;
      if (row?.updated_at) found.set(row.id, row.updated_at);
    }
  } catch {
    // An unreadable store only means we fall back to AI Space's own dates.
  } finally {
    db.close();
  }
  return found;
}

/** Get one Copilot CLI session's metadata. */
export function getCopilotSession(sessionId: string): CopilotSession | null {
  const db = getStoreDb();
  if (!db) return null;
  try {
    return (
      db
        .prepare('SELECT id, summary, cwd, repository, branch, created_at, updated_at FROM sessions WHERE id = ?')
        .get(sessionId) as CopilotSession | undefined
    ) ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** Get Copilot sessions recorded for one exact working directory. */
export function getCopilotSessionsByCwd(cwd: string): CopilotSession[] {
  const db = getStoreDb();
  if (!db) return [];
  try {
    return db.prepare(
      `SELECT id, summary, cwd, repository, branch, created_at, updated_at
       FROM sessions WHERE cwd = ? ORDER BY created_at ASC`
    ).all(cwd) as CopilotSession[];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/** Whether a Copilot session id exists in the store or in the synced copy of remote sessions. */
export function copilotSessionExists(sessionId: string): boolean {
  const store = storeFor(sessionId);
  store?.release();
  return !!store;
}

/** Whether the Copilot session store is present and readable at all. */
export function isStoreAvailable(): boolean {
  const db = getStoreDb();
  if (!db) return false;
  db.close();
  return true;
}

/** Get turns (conversation history) for a Copilot session */
export function getCopilotSessionTurns(
  sessionId: string,
  limit = 100,
  maxTurnIndex?: number | null,
  newest = false
): CopilotTurn[] {
  const store = storeFor(sessionId);
  if (!store) return [];
  const { db } = store;
  try {
    if (newest) {
      const cutoff =
        maxTurnIndex !== undefined && maxTurnIndex !== null
          ? 'AND turn_index <= ?'
          : '';
      const params =
        maxTurnIndex !== undefined && maxTurnIndex !== null
          ? [sessionId, maxTurnIndex, limit]
          : [sessionId, limit];
      return db.prepare(
        `SELECT turn_index, user_message, assistant_response, timestamp
         FROM (
           SELECT turn_index, user_message, assistant_response, timestamp
           FROM turns
           WHERE session_id = ? ${cutoff}
           ORDER BY turn_index DESC LIMIT ?
         )
         ORDER BY turn_index ASC`
      ).all(...params) as CopilotTurn[];
    }
    if (maxTurnIndex !== undefined && maxTurnIndex !== null) {
      return db.prepare(
        `SELECT turn_index, user_message, assistant_response, timestamp
         FROM turns
         WHERE session_id = ? AND turn_index <= ?
         ORDER BY turn_index ASC LIMIT ?`
      ).all(sessionId, maxTurnIndex, limit) as CopilotTurn[];
    }
    return db.prepare(
      `SELECT turn_index, user_message, assistant_response, timestamp
       FROM turns WHERE session_id = ? ORDER BY turn_index ASC LIMIT ?`
    ).all(sessionId, limit) as CopilotTurn[];
  } finally {
    store.release();
  }
}

export function getCopilotSessionTurnCount(
  sessionId: string,
  maxTurnIndex?: number | null
): number {
  const store = storeFor(sessionId);
  if (!store) return 0;
  const { db } = store;
  try {
    const hasCutoff = maxTurnIndex !== undefined && maxTurnIndex !== null;
    const row = db.prepare(
      `SELECT COUNT(*) AS count FROM turns
       WHERE session_id = ?${hasCutoff ? ' AND turn_index <= ?' : ''}`
    ).get(...(hasCutoff ? [sessionId, maxTurnIndex] : [sessionId])) as { count: number };
    return row.count;
  } finally {
    store.release();
  }
}

/** Last turn present when a manager session is forked. */
export function getCopilotSessionMaxTurnIndex(sessionId: string): number | null {
  const store = storeFor(sessionId);
  if (!store) return null;
  const { db } = store;
  try {
    const row = db.prepare(
      'SELECT MAX(turn_index) AS max_turn_index FROM turns WHERE session_id = ?'
    ).get(sessionId) as { max_turn_index: number | null };
    return row.max_turn_index;
  } finally {
    store.release();
  }
}

/**
 * Condense a Copilot session for a summary link.
 *
 * A checkpoint is the best source, but most sessions never write one — in
 * practice roughly half. Falling back only when there is no session title at
 * all left those links carrying nothing but the title, so the opening requests
 * are always folded in when no checkpoint exists. That keeps a summary link
 * genuinely informative while staying far smaller than the transcript.
 */
export function getCopilotSessionSummary(sessionId: string): string {
  const store = storeFor(sessionId);
  if (!store) return '';
  const { db } = store;
  try {
    const session = db.prepare('SELECT summary FROM sessions WHERE id = ?').get(sessionId) as { summary: string | null } | undefined;

    const checkpoint = db.prepare(
      'SELECT overview, work_done FROM checkpoints WHERE session_id = ? ORDER BY checkpoint_number DESC LIMIT 1'
    ).get(sessionId) as { overview: string | null; work_done: string | null } | undefined;

    const parts: string[] = [];
    if (session?.summary) parts.push(`Session: ${session.summary}`);
    if (checkpoint?.overview) parts.push(`Overview: ${checkpoint.overview}`);
    if (checkpoint?.work_done) parts.push(`Work done: ${checkpoint.work_done}`);

    const hasCheckpoint = !!(checkpoint?.overview || checkpoint?.work_done);
    if (!hasCheckpoint) {
      const turns = db.prepare(
        `SELECT user_message FROM turns
         WHERE session_id = ? AND user_message IS NOT NULL AND TRIM(user_message) != ''
         ORDER BY turn_index ASC LIMIT 5`
      ).all(sessionId) as { user_message: string }[];

      const asked = turns
        .map((t) => t.user_message.replace(/\s+/g, ' ').trim().slice(0, 200))
        .filter(Boolean);

      if (asked.length > 0) {
        parts.push('What was asked:\n' + asked.map((a) => `- ${a}`).join('\n'));
      }

      const { c } = db.prepare(
        'SELECT COUNT(*) AS c FROM turns WHERE session_id = ?'
      ).get(sessionId) as { c: number };
      if (c > asked.length) parts.push(`(${c} turns in total)`);
    }

    return parts.join('\n') || 'No summary available';
  } finally {
    store.release();
  }
}

/** Get the list of active Copilot session directories (for mapping) */
export function getActiveCopilotSessionIds(): string[] {
  try {
    if (!fs.existsSync(SESSION_STATE_DIR)) return [];
    return fs.readdirSync(SESSION_STATE_DIR).filter(name =>
      fs.existsSync(path.join(SESSION_STATE_DIR, name, 'session.db'))
    );
  } catch {
    return [];
  }
}

/**
 * Find the Copilot session started in a given directory.
 *
 * AI Space gives every session its own workspace directory and launches
 * Copilot inside it, so the recorded cwd identifies which Copilot session
 * belongs to which canvas session. The newest match wins, because reopening a
 * terminal for the same session starts a fresh Copilot session in the same
 * directory.
 */
export function findCopilotSessionIdByCwd(cwd: string): string | null {
  const db = getStoreDb();
  if (!db) return null;
  try {
    const row = db
      .prepare(
        'SELECT id FROM sessions WHERE cwd = ? ORDER BY created_at DESC LIMIT 1'
      )
      .get(cwd) as { id: string } | undefined;
    return row?.id ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export interface TurnMatch {
  turn_index: number;
  timestamp: string;
  /** Who said the matching text first: the user or the assistant. */
  role: 'user' | 'assistant';
  snippet: string;
  terms: string[];
}

export interface TurnSearchResult {
  /** Turns that mention each term. */
  hits: Record<string, number>;
  matches: TurnMatch[];
}

function snippetAround(text: string, term: string, radius = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(term);
  if (at < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + term.length + radius);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/** Case-insensitive search of one conversation's turns; null when the conversation is not readable. */
export function searchCopilotSessionTurns(sessionId: string, terms: readonly string[], maxMatches = 3): TurnSearchResult | null {
  const wanted = [...new Set(terms.map((term) => term.toLowerCase()).filter(Boolean))];
  const store = storeFor(sessionId);
  if (!store) return null;
  const { db } = store;
  try {
    const hits: Record<string, number> = {};
    const count = db.prepare(`
      SELECT COUNT(*) AS c FROM turns WHERE session_id = ?
        AND (instr(lower(COALESCE(user_message, '')), ?) > 0 OR instr(lower(COALESCE(assistant_response, '')), ?) > 0)
    `);
    for (const term of wanted) hits[term] = (count.get(sessionId, term, term) as { c: number }).c;
    const found = wanted.filter((term) => hits[term] > 0);
    if (found.length === 0) return { hits, matches: [] };
    const any = found.map(() => `(instr(lower(COALESCE(user_message, '')), ?) > 0 OR instr(lower(COALESCE(assistant_response, '')), ?) > 0)`).join(' OR ');
    const rows = db.prepare(`
      SELECT turn_index, timestamp, user_message, assistant_response FROM turns
      WHERE session_id = ? AND (${any}) ORDER BY turn_index DESC LIMIT 200
    `).all(sessionId, ...found.flatMap((term) => [term, term])) as CopilotTurn[];
    const matches = rows.map((row) => {
      const user = (row.user_message ?? '').toLowerCase();
      const assistant = (row.assistant_response ?? '').toLowerCase();
      const inTurn = found.filter((term) => user.includes(term) || assistant.includes(term));
      const first = inTurn[0];
      const role: TurnMatch['role'] = user.includes(first) ? 'user' : 'assistant';
      return {
        turn_index: row.turn_index,
        timestamp: row.timestamp,
        role,
        snippet: snippetAround((role === 'user' ? row.user_message : row.assistant_response) ?? '', first),
        terms: inTurn,
      };
    }).sort((a, b) => b.terms.length - a.terms.length || b.turn_index - a.turn_index).slice(0, maxMatches);
    return { hits, matches };
  } catch {
    return null;
  } finally {
    store.release();
  }
}
