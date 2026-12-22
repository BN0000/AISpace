import { getDb } from '../db/db';
import { createSession, getSession, getSessionToken, type SessionWithAgents } from '../nodes/sessions/sessions';

/**
 * A scheduled agent that belongs to a space gets a hidden session: its
 * identity. Lines drawn from the agent's card on the map are stored as that
 * session's links (database, document, function, queue, group chat, session
 * and messaging links), so the existing access rules apply unchanged, and each
 * run uses the identity's token to reach them. A general agent has none.
 */

/** The identity session of a space agent, or null. */
export function identitySessionId(agentId: string): string | null {
  const row = getDb().prepare('SELECT id FROM sessions WHERE scheduled_agent_id = ? LIMIT 1').get(agentId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** The scheduled agent a session stands for, or null for an ordinary session. */
export function agentForSession(sessionId: string): string | null {
  const row = getDb().prepare('SELECT scheduled_agent_id FROM sessions WHERE id = ?').get(sessionId) as { scheduled_agent_id: string | null } | undefined;
  return row?.scheduled_agent_id ?? null;
}

export function isAgentIdentity(session: Pick<SessionWithAgents, 'scheduled_agent_id'> | null | undefined): boolean {
  return !!session?.scheduled_agent_id;
}

/** The token a run of this agent uses for the AI Space agent API, or null for a general agent. */
export function agentIdentityToken(agentId: string): string | null {
  const id = identitySessionId(agentId);
  return id ? getSessionToken(id) : null;
}

export interface IdentityChanges { created: SessionWithAgents[]; renamed: SessionWithAgents[]; removed: string[] }

/**
 * Give every space agent exactly one identity in its own space, keep its name
 * in step, and remove identities whose agent is gone, general, or moved to
 * another space (a move starts fresh: links never cross spaces).
 * `remove` deletes a session with the usual cleanup.
 */
export function reconcileAgentIdentities(remove: (sessionId: string) => void): IdentityChanges {
  const db = getDb();
  const agents = db.prepare(`
    SELECT a.id, a.name, a.tab_id, a.position_x, a.position_y FROM scheduled_agents a JOIN tabs t ON t.id = a.tab_id
  `).all() as { id: string; name: string; tab_id: string; position_x: number | null; position_y: number | null }[];
  const byAgent = new Map(agents.map((agent) => [agent.id, agent]));
  const identities = db.prepare('SELECT id, name, tab_id, scheduled_agent_id, position_x, position_y FROM sessions WHERE scheduled_agent_id IS NOT NULL ORDER BY created_at')
    .all() as { id: string; name: string; tab_id: string | null; scheduled_agent_id: string; position_x: number; position_y: number }[];
  const changes: IdentityChanges = { created: [], renamed: [], removed: [] };
  const kept = new Set<string>();
  for (const identity of identities) {
    const agent = byAgent.get(identity.scheduled_agent_id);
    if (!agent || agent.tab_id !== identity.tab_id || kept.has(agent.id)) {
      remove(identity.id);
      changes.removed.push(identity.id);
      continue;
    }
    kept.add(agent.id);
    // Sit on the agent's card, so nodes an agent creates appear beside it.
    if (identity.position_x !== (agent.position_x ?? 0) || identity.position_y !== (agent.position_y ?? 0)) {
      db.prepare('UPDATE sessions SET position_x = ?, position_y = ? WHERE id = ?').run(agent.position_x ?? 0, agent.position_y ?? 0, identity.id);
    }
    if (identity.name !== agent.name) {
      db.prepare("UPDATE sessions SET name = ?, updated_at = datetime('now') WHERE id = ?").run(agent.name, identity.id);
      changes.renamed.push(getSession(identity.id)!);
    }
  }
  for (const agent of agents) {
    if (kept.has(agent.id)) continue;
    // Background-safe permissions: identities never open a terminal; the agent's own setting governs its runs.
    const session = createSession({ name: agent.name, tabId: agent.tab_id, posX: agent.position_x ?? 0, posY: agent.position_y ?? 0, permissionMode: 'workspace_tools_network', noAskUser: true });
    db.prepare('UPDATE sessions SET scheduled_agent_id = ? WHERE id = ?').run(agent.id, session.id);
    changes.created.push(getSession(session.id)!);
  }
  return changes;
}
