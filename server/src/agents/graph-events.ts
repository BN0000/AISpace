import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';

/**
 * Graph changes made by agents (workers created, forks, links, containers,
 * documents, group chats), so the user can see them on the timeline and in
 * notifications. Plain moves on the map are not recorded.
 */

export interface GraphEvent {
  id: string;
  tab_id: string | null;
  actor_session_id: string;
  actor_name: string;
  action: string;
  target_id: string | null;
  target_name: string | null;
  summary: string;
  created_at: string;
}

const KEEP_DAYS = 30;
const KEEP_PER_TAB = 500;

export function recordGraphEvent(event: Omit<GraphEvent, 'id' | 'created_at'> & { created_at?: string }): GraphEvent {
  const db = getDb();
  const row: GraphEvent = {
    id: uuid(),
    created_at: event.created_at ?? new Date().toISOString(),
    tab_id: event.tab_id,
    actor_session_id: event.actor_session_id,
    actor_name: event.actor_name,
    action: event.action,
    target_id: event.target_id,
    target_name: event.target_name,
    summary: event.summary,
  };
  db.prepare(
    `INSERT INTO agent_graph_events (id, tab_id, actor_session_id, actor_name, action, target_id, target_name, summary, created_at)
     VALUES (@id, @tab_id, @actor_session_id, @actor_name, @action, @target_id, @target_name, @summary, @created_at)`
  ).run(row);
  pruneGraphEvents(row.tab_id);
  return row;
}

function pruneGraphEvents(tabId: string | null): void {
  const db = getDb();
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
  db.prepare('DELETE FROM agent_graph_events WHERE created_at < ?').run(cutoff);
  db.prepare(
    `DELETE FROM agent_graph_events WHERE tab_id IS ? AND id NOT IN (
       SELECT id FROM agent_graph_events WHERE tab_id IS ? ORDER BY created_at DESC LIMIT ?
     )`
  ).run(tabId, tabId, KEEP_PER_TAB);
}

export function listGraphEvents(tabId?: string | null, limit = KEEP_PER_TAB): GraphEvent[] {
  const db = getDb();
  const rows = tabId
    ? db.prepare('SELECT * FROM agent_graph_events WHERE tab_id = ? ORDER BY created_at DESC LIMIT ?').all(tabId, limit)
    : db.prepare('SELECT * FROM agent_graph_events ORDER BY created_at DESC LIMIT ?').all(limit);
  return (rows as GraphEvent[]).reverse();
}

interface NodeInfo { id: string; name: string; machine_id?: string | null }

/** What the cognition action is about to change, read before it runs. */
export interface CognitionActionBefore {
  node?: NodeInfo | null;
  containerName?: string | null;
  link?: { source: string; target: string; type: string } | null;
}

/** A one-line description of a cognition action, or null when it is only a move. */
export function describeCognitionAction(
  input: Record<string, unknown>,
  result: unknown,
  before: CognitionActionBefore,
  details: { started: boolean; linkCreated: boolean; containerName?: string | null; sourceName?: string; targetName?: string; machineName?: string | null },
): { action: string; target_id: string | null; target_name: string | null; summary: string } | null {
  const out = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
  const id = typeof out.id === 'string' ? out.id : null;
  const name = typeof out.name === 'string' ? out.name : null;
  const started = details.started ? ' and started it' : '';
  switch (input.action) {
    case 'create_session':
      return { action: 'create_session', target_id: id, target_name: name, summary: `created worker "${name}"${started}` };
    case 'fork_self':
      return { action: 'fork_self', target_id: id, target_name: name, summary: `forked itself into "${name}"${started}` };
    case 'create_container':
      return { action: 'create_container', target_id: id, target_name: name, summary: `created container "${name}"` };
    case 'update_node': {
      const node = before.node;
      if (!node) return null;
      const parts: string[] = [];
      if (typeof input.name === 'string' && name && name !== node.name) parts.push(`renamed "${node.name}" to "${name}"`);
      if (input.machineId !== undefined && (input.machineId ?? null) !== (node.machine_id ?? null)) {
        parts.push(`moved "${name ?? node.name}" to ${details.machineName ? `machine "${details.machineName}"` : 'this computer'}`);
      }
      if (parts.length === 0) return null;
      return { action: 'update_node', target_id: node.id, target_name: name ?? node.name, summary: parts.join(' and ') };
    }
    case 'update_container': {
      if (typeof input.name !== 'string' || !before.containerName || name === before.containerName) return null;
      return { action: 'update_container', target_id: id, target_name: name, summary: `renamed container "${before.containerName}" to "${name}"` };
    }
    case 'set_container': {
      const node = before.node;
      if (!node) return null;
      const summary = input.containerId === null
        ? `took "${node.name}" out of its container`
        : `put "${node.name}" in container "${details.containerName ?? 'container'}"`;
      return { action: 'set_container', target_id: node.id, target_name: node.name, summary };
    }
    case 'create_relationship': {
      if (!details.linkCreated) return null;
      const type = typeof input.type === 'string' ? input.type.replace('_', ' ') : 'link';
      return {
        action: 'create_relationship',
        target_id: typeof input.targetId === 'string' ? input.targetId : null,
        target_name: details.targetName ?? null,
        summary: `linked "${details.sourceName}" → "${details.targetName}" (${type})`,
      };
    }
    case 'remove_relationship': {
      const link = before.link;
      if (!link) return null;
      return { action: 'remove_relationship', target_id: null, target_name: link.target, summary: `removed the link "${link.source}" → "${link.target}"` };
    }
    default:
      return null;
  }
}
