import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';

/**
 * The space log: one timeline of what happened in a space (project tab).
 *
 * Most of it is read from the tables AI Space already keeps (status changes,
 * agent graph changes, scheduled runs, flows, messages, group chats,
 * triggers, queues, functions, databases, reviews, captain questions).
 * The space_log_events table only stores what nothing else remembers: the
 * user's own changes, deletions and launch errors.
 *
 * Conversation text (prompts, answers, message bodies) is never put in the log.
 */

export type SpaceLogLevel = 'info' | 'important' | 'error';
export type SpaceLogCategory = 'changes' | 'sessions' | 'runs' | 'messages' | 'nodes';
export type SpaceLogActorType = 'user' | 'agent' | 'system';

export const SPACE_LOG_CATEGORIES: SpaceLogCategory[] = ['changes', 'sessions', 'runs', 'messages', 'nodes'];

export interface SpaceLogEntry {
  id: string;
  at: string;
  level: SpaceLogLevel;
  category: SpaceLogCategory;
  source: string;
  actor: { type: SpaceLogActorType; name: string; id: string | null };
  summary: string;
  detail: string | null;
  /** The session or node the entry is about, so the UI can show it on the map. */
  node_id: string | null;
  node_name: string | null;
}

export interface SpaceLogEvent {
  tab_id: string;
  kind: string;
  category: SpaceLogCategory;
  level?: SpaceLogLevel;
  actor_type?: SpaceLogActorType;
  actor_name?: string;
  target_type?: string | null;
  target_id?: string | null;
  target_name?: string | null;
  summary: string;
  detail?: string | null;
  created_at?: string;
}

const KEEP_DAYS = 90;
const KEEP_PER_TAB = 5000;
const PRUNE_EVERY = 50;
let insertsSincePrune = 0;

export function recordSpaceLog(event: SpaceLogEvent): SpaceLogEntry {
  const row = {
    id: uuid(),
    tab_id: event.tab_id,
    kind: event.kind,
    category: event.category,
    level: event.level ?? 'important',
    actor_type: event.actor_type ?? 'user',
    actor_name: event.actor_name ?? 'You',
    target_type: event.target_type ?? null,
    target_id: event.target_id ?? null,
    target_name: event.target_name ?? null,
    summary: clip(event.summary, 400),
    detail: event.detail ? clip(event.detail, 2000) : null,
    created_at: event.created_at ?? new Date().toISOString(),
  };
  getDb().prepare(
    `INSERT INTO space_log_events (id, tab_id, kind, category, level, actor_type, actor_name, target_type, target_id, target_name, summary, detail, created_at)
     VALUES (@id, @tab_id, @kind, @category, @level, @actor_type, @actor_name, @target_type, @target_id, @target_name, @summary, @detail, @created_at)`
  ).run(row);
  insertsSincePrune += 1;
  if (insertsSincePrune >= PRUNE_EVERY) pruneSpaceLog();
  return ownEntry(row as OwnRow);
}

/** Drops entries older than 90 days, entries of deleted spaces, and the oldest beyond 5,000 per space. */
export function pruneSpaceLog(now = Date.now()): number {
  insertsSincePrune = 0;
  const db = getDb();
  const cutoff = new Date(now - KEEP_DAYS * 86_400_000).toISOString();
  let removed = db.prepare('DELETE FROM space_log_events WHERE created_at < ?').run(cutoff).changes;
  removed += db.prepare('DELETE FROM space_log_events WHERE tab_id NOT IN (SELECT id FROM tabs)').run().changes;
  removed += db.prepare(
    `DELETE FROM space_log_events WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY tab_id ORDER BY created_at DESC) AS n FROM space_log_events
       ) WHERE n > ?
     )`
  ).run(KEEP_PER_TAB).changes;
  return removed;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface SpaceLogQuery {
  before?: string | null;
  limit?: number;
  /** 'important' keeps important entries and errors; 'errors' only errors. */
  level?: 'all' | 'important' | 'errors';
  category?: SpaceLogCategory | null;
  /** Only entries about, or made by, this session or node. */
  node?: string | null;
  q?: string | null;
  /** Leave out sessions the user keeps private (boundary containers), for agents. */
  hidePrivate?: boolean;
}

export interface SpaceLogPage {
  entries: SpaceLogEntry[];
  /** Pass as `before` for older entries; null when there are no more. */
  next: string | null;
}

type Source = {
  name: string;
  category: SpaceLogCategory;
  /** False when the source only makes info entries, so "important" can skip it. */
  important: boolean;
  read: (tabId: string, before: string, limit: number) => SpaceLogEntry[];
};

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const quote = (name: string | null | undefined, fallback = 'a deleted node') => (name ? `"${name}"` : fallback);
const rows = <T>(sql: string, ...args: unknown[]) => getDb().prepare(sql).all(...args) as T[];

interface OwnRow {
  id: string; tab_id: string; kind: string; category: SpaceLogCategory; level: SpaceLogLevel;
  actor_type: SpaceLogActorType; actor_name: string; target_type: string | null; target_id: string | null;
  target_name: string | null; summary: string; detail: string | null; created_at: string;
}

function ownEntry(row: OwnRow): SpaceLogEntry {
  return {
    id: `log:${row.id}`, at: row.created_at, level: row.level, category: row.category, source: row.kind,
    actor: { type: row.actor_type, name: row.actor_name, id: null },
    summary: row.summary, detail: row.detail, node_id: row.target_id, node_name: row.target_name,
  };
}

const SOURCES: Source[] = [
  {
    name: 'space_log', category: 'changes', important: true,
    read: (tabId, before, limit) => rows<OwnRow>(
      'SELECT * FROM space_log_events WHERE tab_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?', tabId, before, limit,
    ).map(ownEntry),
  },
  {
    name: 'agent_change', category: 'changes', important: true,
    read: (tabId, before, limit) => rows<{
      id: string; actor_session_id: string; actor_name: string; target_id: string | null; target_name: string | null; summary: string; created_at: string;
    }>('SELECT * FROM agent_graph_events WHERE tab_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?', tabId, before, limit)
      .map((row) => ({
        id: `graph:${row.id}`, at: row.created_at, level: 'important', category: 'changes', source: 'agent_change',
        actor: { type: 'agent', name: row.actor_name, id: row.actor_session_id },
        summary: row.summary, detail: null, node_id: row.target_id ?? row.actor_session_id, node_name: row.target_name ?? row.actor_name,
      })),
  },
  {
    name: 'status', category: 'sessions', important: true,
    read: (tabId, before, limit) => rows<{ id: string; session_id: string; name: string; kind: string; title: string; state: string | null; occurred_at: string }>(
      `SELECT e.id, e.session_id, s.name, e.kind, e.title, e.state, e.occurred_at
       FROM session_activity_events e JOIN sessions s ON s.id = e.session_id
       WHERE s.tab_id = ? AND e.occurred_at < ?
         AND (e.kind = 'status' OR (e.kind = 'process' AND e.title NOT IN ('Subagent started', 'Subagent completed', 'Subagent configured')))
       ORDER BY e.occurred_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => {
      const failed = row.state === 'failed';
      const summary = row.kind === 'status'
        ? `${quote(row.name)} is now ${row.state ?? 'idle'}`
        : `${quote(row.name)}: ${row.title.charAt(0).toLowerCase()}${row.title.slice(1)}`;
      return {
        id: `activity:${row.id}`, at: row.occurred_at, level: failed ? 'error' : 'info', category: 'sessions', source: row.kind,
        actor: { type: 'system', name: 'AI Space', id: null }, summary, detail: null, node_id: row.session_id, node_name: row.name,
      } satisfies SpaceLogEntry;
    }),
  },
  {
    name: 'scheduled_run', category: 'runs', important: true,
    read: (tabId, before, limit) => rows<{
      id: string; agent_id: string; name: string; trigger: string; status: string; at: string; error: string | null;
    }>(
      `SELECT r.id, r.agent_id, a.name, r.trigger, r.status, COALESCE(r.finished_at, r.started_at) AS at, r.error
       FROM scheduled_agent_runs r JOIN scheduled_agents a ON a.id = r.agent_id
       WHERE a.tab_id = ? AND COALESCE(r.finished_at, r.started_at) < ? ORDER BY at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => {
      const how = row.trigger === 'manual' ? 'run started by you' : 'scheduled run';
      const what = row.status === 'running' ? 'is running' : row.status === 'succeeded' ? 'finished' : row.status === 'cancelled' ? 'was stopped' : 'failed';
      return {
        id: `run:${row.id}`, at: row.at, level: row.status === 'failed' ? 'error' : 'important', category: 'runs', source: 'scheduled_run',
        actor: { type: 'agent', name: row.name, id: row.agent_id },
        summary: `Scheduled agent ${quote(row.name)} ${what} (${how})`, detail: row.error, node_id: row.agent_id, node_name: row.name,
      } satisfies SpaceLogEntry;
    }),
  },
  {
    name: 'flow_run', category: 'runs', important: true,
    read: (tabId, before, limit) => rows<{ id: string; flow_id: string; flow_name: string; status: string; at: string }>(
      `SELECT id, flow_id, flow_name, status, COALESCE(completed_at, started_at) AS at FROM agent_flow_runs
       WHERE tab_id = ? AND COALESCE(completed_at, started_at) < ? ORDER BY at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `flow:${row.id}`, at: row.at, level: row.status === 'failed' ? 'error' : 'important', category: 'runs', source: 'flow_run',
      actor: { type: 'system', name: 'AI Space', id: null },
      summary: `Flow ${quote(row.flow_name)} ${row.status === 'running' ? 'is running' : row.status}`, detail: null, node_id: null, node_name: null,
    })),
  },
  {
    name: 'review', category: 'runs', important: true,
    read: (tabId, before, limit) => rows<{ id: string; session_id: string; name: string; action: string; state: string; at: string; error: string | null }>(
      `SELECT r.id, v.session_id, s.name, r.action, r.state, COALESCE(r.finished_at, r.started_at) AS at, r.error
       FROM session_review_runs r JOIN session_reviews v ON v.id = r.review_id JOIN sessions s ON s.id = v.session_id
       WHERE s.tab_id = ? AND COALESCE(r.finished_at, r.started_at) < ? ORDER BY at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `review:${row.id}`, at: row.at, level: row.state === 'failed' ? 'error' : 'important', category: 'runs', source: 'review',
      actor: { type: 'agent', name: 'Reviewer', id: null },
      summary: `Review ${row.action === 'comments' ? 'comments' : 'revision'} for ${quote(row.name)} ${row.state}`,
      detail: row.error, node_id: row.session_id, node_name: row.name,
    })),
  },
  {
    name: 'captain', category: 'runs', important: true,
    read: (tabId, before, limit) => rows<{ id: string; session_id: string; status: string; error: string | null; created_at: string }>(
      `SELECT c.id, c.session_id, c.status, c.error, c.created_at FROM captain_turns c JOIN sessions s ON s.id = c.session_id
       WHERE s.tab_id = ? AND c.created_at < ? ORDER BY c.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `captain:${row.id}`, at: row.created_at, level: row.status === 'failed' ? 'error' : 'info', category: 'runs', source: 'captain',
      actor: { type: 'user', name: 'You', id: null },
      summary: `You asked the Captain a question${row.status === 'failed' ? ' (it failed)' : row.status === 'running' ? ' (answering)' : ''}`,
      detail: row.error, node_id: row.session_id, node_name: 'Captain',
    })),
  },
  {
    name: 'message', category: 'messages', important: true,
    read: (tabId, before, limit) => rows<{
      id: string; from_session_id: string | null; to_session_id: string | null; from_name: string | null; to_name: string | null;
      status: string; error: string | null; source_kind: string | null; created_at: string;
    }>(
      `SELECT m.id, m.from_session_id, m.to_session_id, f.name AS from_name, t.name AS to_name, m.status, m.error, m.source_kind, m.created_at
       FROM session_messages m LEFT JOIN sessions f ON f.id = m.from_session_id LEFT JOIN sessions t ON t.id = m.to_session_id
       WHERE m.tab_id = ? AND m.hub_id IS NULL AND m.created_at < ? ORDER BY m.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => {
      const from = row.from_name ?? (row.from_session_id ? 'a deleted session' : row.source_kind === 'user' || !row.source_kind ? 'You' : row.source_kind);
      return {
        id: `message:${row.id}`, at: row.created_at, level: row.status === 'failed' ? 'error' : 'info', category: 'messages', source: 'message',
        actor: { type: row.from_session_id ? 'agent' : 'user', name: from, id: row.from_session_id },
        summary: `${from} sent a message to ${quote(row.to_name, 'a deleted session')} (${row.status})`,
        detail: row.error, node_id: row.to_session_id, node_name: row.to_name,
      } satisfies SpaceLogEntry;
    }),
  },
  {
    name: 'delivery', category: 'messages', important: true,
    read: (tabId, before, limit) => rows<{ id: string; session_id: string; name: string; error: string | null; at: string }>(
      `SELECT d.id, d.session_id, s.name, d.error, COALESCE(d.completed_at, d.started_at) AS at
       FROM message_deliveries d JOIN sessions s ON s.id = d.session_id
       WHERE s.tab_id = ? AND d.status = 'failed' AND COALESCE(d.completed_at, d.started_at) < ? ORDER BY at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `delivery:${row.id}`, at: row.at, level: 'error', category: 'messages', source: 'delivery',
      actor: { type: 'system', name: 'AI Space', id: null },
      summary: `${quote(row.name)} could not read its messages`, detail: row.error, node_id: row.session_id, node_name: row.name,
    })),
  },
  {
    name: 'group_chat', category: 'messages', important: true,
    read: (tabId, before, limit) => rows<{ id: string; hub_id: string; hub_name: string; author_session_id: string | null; author_name: string; kind: string; body: string; created_at: string }>(
      `SELECT p.id, p.hub_id, h.name AS hub_name, p.author_session_id, p.author_name, p.kind, p.body, p.created_at
       FROM hub_posts p JOIN message_hubs h ON h.id = p.hub_id
       WHERE h.tab_id = ? AND p.kind IN ('message', 'decision', 'done') AND p.created_at < ? ORDER BY p.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => {
      const summary = row.kind === 'decision'
        ? `${row.author_name} pinned a decision in ${quote(row.hub_name)}: ${clip(row.body.replace(/\s+/g, ' '), 160)}`
        : row.kind === 'done'
          ? `${row.author_name} said ${quote(row.hub_name)} is done`
          : `${row.author_name} posted in ${quote(row.hub_name)}`;
      return {
        id: `post:${row.id}`, at: row.created_at, level: row.kind === 'message' ? 'info' : 'important', category: 'messages', source: 'group_chat',
        actor: { type: row.author_session_id ? 'agent' : 'user', name: row.author_name, id: row.author_session_id },
        summary, detail: null, node_id: row.hub_id, node_name: row.hub_name,
      } satisfies SpaceLogEntry;
    }),
  },
  {
    name: 'trigger', category: 'nodes', important: true,
    read: (tabId, before, limit) => rows<{ id: string; trigger_id: string; name: string; summary: string; status: string; note: string | null; created_at: string }>(
      `SELECT e.id, e.trigger_id, t.name, e.summary, e.status, e.note, e.created_at FROM trigger_events e JOIN triggers t ON t.id = e.trigger_id
       WHERE t.tab_id = ? AND e.created_at < ? ORDER BY e.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `trigger:${row.id}`, at: row.created_at, level: row.status === 'sent' ? 'important' : 'info', category: 'nodes', source: 'trigger',
      actor: { type: 'system', name: row.name, id: row.trigger_id },
      summary: `Trigger ${quote(row.name)} ${row.status === 'sent' ? 'fired' : 'skipped an event'}: ${clip(row.summary, 160)}`,
      detail: row.note, node_id: row.trigger_id, node_name: row.name,
    })),
  },
  {
    name: 'queue_added', category: 'nodes', important: false,
    read: (tabId, before, limit) => rows<{ id: string; queue_id: string; queue_name: string; title: string; added_by: string | null; created_at: string }>(
      `SELECT i.id, i.queue_id, q.name AS queue_name, i.title, i.added_by, i.created_at FROM queue_items i JOIN work_queues q ON q.id = i.queue_id
       WHERE q.tab_id = ? AND i.created_at < ? ORDER BY i.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `queue-add:${row.id}`, at: row.created_at, level: 'info', category: 'nodes', source: 'queue',
      actor: { type: row.added_by && row.added_by !== 'You' ? 'agent' : 'user', name: row.added_by ?? 'You', id: null },
      summary: `${row.added_by ?? 'You'} added "${clip(row.title, 120)}" to queue ${quote(row.queue_name)}`, detail: null,
      node_id: row.queue_id, node_name: row.queue_name,
    })),
  },
  {
    name: 'queue_finished', category: 'nodes', important: true,
    read: (tabId, before, limit) => rows<{ id: string; queue_id: string; queue_name: string; title: string; status: string; owner: string | null; error: string | null; finished_at: string }>(
      `SELECT i.id, i.queue_id, q.name AS queue_name, i.title, i.status, s.name AS owner, i.error, i.finished_at
       FROM queue_items i JOIN work_queues q ON q.id = i.queue_id LEFT JOIN sessions s ON s.id = i.owner_session_id
       WHERE q.tab_id = ? AND i.status IN ('done', 'failed') AND i.finished_at IS NOT NULL AND i.finished_at < ?
       ORDER BY i.finished_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `queue-done:${row.id}`, at: row.finished_at, level: row.status === 'failed' ? 'error' : 'info', category: 'nodes', source: 'queue',
      actor: { type: 'agent', name: row.owner ?? 'A worker', id: null },
      summary: `"${clip(row.title, 120)}" in queue ${quote(row.queue_name)} ${row.status === 'failed' ? 'failed' : 'is done'}`,
      detail: row.error, node_id: row.queue_id, node_name: row.queue_name,
    })),
  },
  {
    name: 'function_call', category: 'nodes', important: true,
    read: (tabId, before, limit) => rows<{ id: string; function_id: string; name: string; by_name: string | null; by_session_id: string | null; ok: number; error: string | null; created_at: string }>(
      `SELECT c.id, c.function_id, f.name, c.by_name, c.by_session_id, c.ok, c.error, c.created_at FROM function_calls c JOIN function_nodes f ON f.id = c.function_id
       WHERE f.tab_id = ? AND c.created_at < ? ORDER BY c.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `function:${row.id}`, at: row.created_at, level: row.ok ? 'info' : 'error', category: 'nodes', source: 'function',
      actor: { type: row.by_session_id ? 'agent' : 'user', name: row.by_name ?? 'You', id: row.by_session_id },
      summary: `${row.by_name ?? 'You'} called function ${quote(row.name)}${row.ok ? '' : ' (failed)'}`,
      detail: row.error, node_id: row.function_id, node_name: row.name,
    })),
  },
  {
    name: 'database_query', category: 'nodes', important: true,
    read: (tabId, before, limit) => rows<{ id: string; database_id: string; name: string; by_name: string | null; by_session_id: string | null; ok: number; summary: string | null; created_at: string }>(
      `SELECT q.id, q.database_id, d.name, q.by_name, q.by_session_id, q.ok, q.summary, q.created_at FROM database_queries q JOIN database_nodes d ON d.id = q.database_id
       WHERE d.tab_id = ? AND q.created_at < ? ORDER BY q.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `query:${row.id}`, at: row.created_at, level: row.ok ? 'info' : 'error', category: 'nodes', source: 'database',
      actor: { type: row.by_session_id ? 'agent' : 'user', name: row.by_name ?? 'You', id: row.by_session_id },
      summary: `${row.by_name ?? 'You'} queried database ${quote(row.name)}${row.ok ? '' : ' (failed)'}`,
      detail: row.summary, node_id: row.database_id, node_name: row.name,
    })),
  },
];

const PAGE = 300;
const MAX_ROUNDS = 20;
const ISO = (column: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;

// Creations from before the log existed: sessions, documents and the space
// itself remember when they were made. Ones the log already has are skipped.
SOURCES.push(
  {
    name: 'node_created', category: 'changes', important: true,
    read: (tabId, before, limit) => rows<{ id: string; name: string; kind: string; at: string }>(
      `SELECT s.id, s.name, s.kind, ${ISO('s.created_at')} AS at FROM sessions s
       WHERE s.tab_id = ? AND ${ISO('s.created_at')} < ?
         AND NOT EXISTS (SELECT 1 FROM space_log_events l WHERE l.target_id = s.id AND l.kind IN ('session_created', 'document_created', 'session_forked'))
         AND NOT EXISTS (SELECT 1 FROM agent_graph_events g WHERE g.target_id = s.id AND g.action IN ('create_session', 'fork_self', 'create_document'))
       ORDER BY s.created_at DESC LIMIT ?`, tabId, before, limit,
    ).map((row) => ({
      id: `created:${row.id}`, at: row.at, level: 'important', category: 'changes', source: 'created',
      actor: { type: 'system', name: 'AI Space', id: null },
      summary: `${row.kind === 'document' ? 'Document' : 'Session'} ${quote(row.name)} was created`, detail: null, node_id: row.id, node_name: row.name,
    })),
  },
  {
    name: 'space_created', category: 'changes', important: true,
    read: (tabId, before) => rows<{ at: string }>(
      `SELECT ${ISO('t.created_at')} AS at FROM tabs t WHERE t.id = ? AND ${ISO('t.created_at')} < ?
         AND NOT EXISTS (SELECT 1 FROM space_log_events l WHERE l.tab_id = t.id AND l.kind IN ('space_created', 'space_copied'))`, tabId, before,
    ).map((row) => ({
      id: `space-created:${tabId}`, at: row.at, level: 'important', category: 'changes', source: 'created',
      actor: { type: 'system', name: 'AI Space', id: null }, summary: 'This space was created', detail: null, node_id: null, node_name: null,
    })),
  },
);

function matches(entry: SpaceLogEntry, query: SpaceLogQuery, terms: string[], hidden: Set<string>): boolean {
  if (query.level === 'important' && entry.level === 'info') return false;
  if (query.level === 'errors' && entry.level !== 'error') return false;
  if (query.category && entry.category !== query.category) return false;
  if (query.node && entry.node_id !== query.node && entry.actor.id !== query.node) return false;
  if (hidden.size > 0 && ((entry.node_id && hidden.has(entry.node_id)) || (entry.actor.id && hidden.has(entry.actor.id)))) return false;
  if (terms.length > 0) {
    const text = `${entry.summary}\n${entry.detail ?? ''}\n${entry.actor.name}\n${entry.node_name ?? ''}`.toLowerCase();
    if (!terms.every((term) => text.includes(term))) return false;
  }
  return true;
}

function privateNodes(tabId: string): Set<string> {
  return new Set(rows<{ id: string }>(
    `SELECT s.id FROM sessions s JOIN containers c ON c.id = s.container_id WHERE s.tab_id = ? AND c.kind = 'boundary'`, tabId,
  ).map((row) => row.id));
}

/**
 * A page of the space's log, newest first. A page never ends in the middle of
 * entries that share one timestamp, so `before: next` misses nothing.
 */
export function readSpaceLog(tabId: string, query: SpaceLogQuery = {}, bounds: { maxLimit?: number; maxRounds?: number } = {}): SpaceLogPage {
  const limit = Math.max(1, Math.min(Math.floor(query.limit ?? 100), bounds.maxLimit ?? 1000));
  const maxRounds = bounds.maxRounds ?? MAX_ROUNDS;
  const terms = (query.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const hidden = query.hidePrivate ? privateNodes(tabId) : new Set<string>();
  const sources = SOURCES.filter((source) =>
    (!query.category || source.category === query.category || (source.name === 'space_log'))
    && (query.level !== 'important' && query.level !== 'errors' || source.important));
  const entries: SpaceLogEntry[] = [];
  let cursor = query.before || '9999';
  for (let round = 0; round < maxRounds; round += 1) {
    // A source that filled its page may have more rows at its oldest
    // timestamp, so only entries newer than that are known to be complete.
    let watermark = '';
    const merged: SpaceLogEntry[] = [];
    for (const source of sources) {
      try {
        const got = source.read(tabId, cursor, PAGE);
        merged.push(...got);
        if (got.length >= PAGE && got[got.length - 1].at > watermark) watermark = got[got.length - 1].at;
      } catch (error: any) {
        console.error(`[space-log] Could not read ${source.name}:`, error?.message ?? error);
      }
    }
    if (merged.length === 0) return { entries, next: null };
    merged.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1));
    let batch = watermark ? merged.filter((entry) => entry.at > watermark) : merged;
    // More than a page of rows in one instant: take what we have and move on.
    if (batch.length === 0) batch = merged.filter((entry) => entry.at === watermark);
    for (let i = 0; i < batch.length; i += 1) {
      const entry = batch[i];
      if (!matches(entry, query, terms, hidden)) continue;
      entries.push(entry);
      if (entries.length >= limit) {
        for (let j = i + 1; j < batch.length && batch[j].at === entry.at; j += 1) {
          if (matches(batch[j], query, terms, hidden)) entries.push(batch[j]);
        }
        return { entries, next: entry.at };
      }
    }
    if (!watermark) return { entries, next: null };
    cursor = batch[batch.length - 1].at;
  }
  return { entries, next: cursor };
}

/** Reads ?before=&limit=&level=&type=&node=&q= from a request's query string. */
export function parseSpaceLogQuery(raw: Record<string, unknown>): SpaceLogQuery {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const level = text(raw.level);
  const category = text(raw.type) ?? text(raw.category);
  const limit = Number(text(raw.limit));
  return {
    before: text(raw.before),
    limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
    level: level === 'important' || level === 'errors' ? level : 'all',
    category: category && (SPACE_LOG_CATEGORIES as string[]).includes(category) ? category as SpaceLogCategory : null,
    node: text(raw.node) ?? text(raw.session),
    q: text(raw.q)?.slice(0, 200) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const EXPORT_MAX = 5000;

export function exportSpaceLog(tabId: string, tabName: string, format: 'md' | 'jsonl', query: SpaceLogQuery = {}): string {
  const { entries, next } = readSpaceLog(tabId, { ...query, before: null, limit: EXPORT_MAX }, { maxLimit: EXPORT_MAX, maxRounds: 400 });
  if (format === 'jsonl') return entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : '');
  const filters = [
    query.level && query.level !== 'all' ? `level: ${query.level}` : null,
    query.category ? `type: ${query.category}` : null,
    query.q ? `search: "${query.q}"` : null,
  ].filter(Boolean);
  const lines = [
    `# Space log: ${tabName}`,
    '',
    `Exported ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC. ${entries.length} entries, newest first.${filters.length ? ` Filter: ${filters.join(', ')}.` : ''}${next ? ' Older entries were left out.' : ''}`,
    '',
  ];
  let day = '';
  for (const entry of entries) {
    const entryDay = entry.at.slice(0, 10);
    if (entryDay !== day) {
      day = entryDay;
      lines.push(`## ${day}`, '');
    }
    const mark = entry.level === 'error' ? ' **error**' : entry.level === 'important' ? '' : ' _(detail)_';
    lines.push(`- ${entry.at.slice(11, 16)} · ${entry.summary.replace(/\n/g, ' ')}${mark}`);
    if (entry.detail) lines.push(`  - ${entry.detail.replace(/\s+/g, ' ')}`);
  }
  return lines.join('\n') + '\n';
}
