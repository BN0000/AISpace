import { getDb } from '../db/db';
import type { Skill } from '../instructions/skills';
import { v4 as uuid } from 'uuid';
import { CUSTOM_COLOR, CustomDefinitionError, validateCustomDefinition } from './custom-definitions';
import type { SubagentSummary } from '../cli/copilot-events';
import { DEFAULT_AGENT_POOL_IDS } from '../agents/agent-presets';

/**
 * Containers, shared memory, and sub-agent allowlists.
 *
 * A **context container** groups sessions that trust each other. Membership
 * implies mutual context access without drawing an arrow for every pair, while
 * an explicit boundary link between two members still wins — the container is a
 * default, not an override.
 *
 * A **boundary container** isolates its members as a group. Members may have
 * explicit relationships with one another, but no relationship may cross the
 * container boundary.
 *
 * **Shared memory** is scoped to context and custom containers: context links
 * expose read-only history, whereas this is a read/write scratchpad their
 * members can coordinate through. Boundary, skills, agent pool, and history
 * containers intentionally do not expose a scratchpad.
 *
 * **Skills**, **agent pool**, history, and custom containers retain their specialized
 * displays, but use the same geometric session membership as every other
 * container.
 */

export type ContainerKind = 'context' | 'boundary' | 'skills' | 'agent_pool' | 'history' | 'custom';

/** Every visual container can hold sessions. Its kind controls extra behavior. */
export const SESSION_CONTAINER_KINDS: ContainerKind[] = [
  'context',
  'boundary',
  'skills',
  'agent_pool',
  'history',
  'custom',
];

export interface Container {
  id: string;
  name: string;
  kind: ContainerKind;
  custom_definition: string;
  color: string;
  tab_id: string | null;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
  created_at: string;
  updated_at: string;
}

export interface ContainerWithMembers extends Container {
  session_ids: string[];
  skill_ids: string[];
  memory_count: number;
}

export function getAllContainers(): ContainerWithMembers[] {
  const db = getDb();
  const containers = db
    .prepare(`
      SELECT containers.*,
        (SELECT COUNT(*) FROM shared_memory WHERE container_id = containers.id) AS memory_count
      FROM containers
      ORDER BY created_at ASC
    `)
    .all() as Array<Container & { memory_count: number }>;

  return containers.map((c) => ({
    ...c,
    session_ids: (
      db.prepare('SELECT id FROM sessions WHERE container_id = ?').all(c.id) as { id: string }[]
    ).map((r) => r.id),
    skill_ids: getContainerSkillIds(c.id),
  }));
}

export function getContainer(id: string): ContainerWithMembers | null {
  return getAllContainers().find((c) => c.id === id) ?? null;
}

export function createContainer(
  name: string,
  kind: ContainerKind = 'context',
  fields: Partial<Pick<Container, 'color' | 'position_x' | 'position_y' | 'width' | 'height' | 'custom_definition'>> = {},
  tabId?: string
): ContainerWithMembers {
  const custom = kind === 'custom'
    ? validateCustomDefinition({ name, definition: fields.custom_definition })
    : null;
  if (!custom && fields.custom_definition !== undefined) {
    throw new CustomDefinitionError('Only custom containers accept a custom definition.');
  }
  if (custom && fields.color !== undefined && fields.color !== CUSTOM_COLOR) {
    throw new CustomDefinitionError('Custom containers are always white.');
  }
  const db = getDb();
  const id = uuid();
  const tab =
    tabId ?? (db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string }).id;

  const create = db.transaction(() => {
    if (kind === 'agent_pool') {
      const pool = db.prepare(
        `SELECT t.agent_pool_mode,
                EXISTS(SELECT 1 FROM containers c WHERE c.tab_id = t.id AND c.kind = 'agent_pool')
                  AS has_pool
         FROM tabs t WHERE t.id = ?`
      ).get(tab) as { agent_pool_mode: 'all' | 'selected'; has_pool: number } | undefined;

      // A first visual pool on an old, implicit-full-roster project adopts the
      // focused defaults. Existing visual pools and explicit selections stay
      // exactly as the user configured them.
      if (pool?.agent_pool_mode === 'all' && pool.has_pool === 0) {
        db.prepare("UPDATE tabs SET agent_pool_mode = 'selected' WHERE id = ?").run(tab);
        const insertAgent = db.prepare(
          `INSERT OR IGNORE INTO tab_agents (tab_id, agent_id)
           SELECT ?, id FROM agents WHERE id = ?`
        );
        for (const agentId of DEFAULT_AGENT_POOL_IDS) insertAgent.run(tab, agentId);
      }
    }

    db.prepare(
      `INSERT INTO containers (id, name, kind, color, position_x, position_y, width, height, tab_id, custom_definition)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      custom?.name ?? name,
      kind,
      custom ? CUSTOM_COLOR : fields.color ??
        (kind === 'agent_pool' ? '#8b5cf6' : kind === 'boundary' ? '#ef4444' : kind === 'skills' ? '#f59e0b' : kind === 'history' ? '#06b6d4' : '#6366f1'),
      fields.position_x ?? 40,
      fields.position_y ?? 40,
      fields.width ?? 520,
      fields.height ?? 360,
      tab,
      custom?.definition ?? ''
    );
  });
  create();

  return getContainer(id)!;
}

export function updateContainer(
  id: string,
  updates: Partial<Pick<Container, 'name' | 'color' | 'position_x' | 'position_y' | 'width' | 'height' | 'custom_definition'>>
): ContainerWithMembers | null {
  const existing = getContainer(id);
  if (!existing) return null;
  if (existing.kind === 'custom') {
    const custom = validateCustomDefinition({
      name: updates.name !== undefined ? updates.name : existing.name,
      definition: updates.custom_definition !== undefined ? updates.custom_definition : existing.custom_definition,
    });
    if (updates.color !== undefined && updates.color !== CUSTOM_COLOR) {
      throw new CustomDefinitionError('Custom containers are always white.');
    }
    updates = { ...updates, name: custom.name, custom_definition: custom.definition };
  } else if (updates.custom_definition !== undefined) {
    throw new CustomDefinitionError('Only custom containers accept a custom definition.');
  }
  const db = getDb();
  const fields: string[] = [];
  const values: unknown[] = [];

  for (const key of ['name', 'color', 'position_x', 'position_y', 'width', 'height', 'custom_definition'] as const) {
    if (updates[key] !== undefined) {
      fields.push(`${key} = ?`);
      values.push(updates[key]);
    }
  }
  if (fields.length === 0) return getContainer(id);

  fields.push("updated_at = datetime('now')");
  values.push(id);
  db.prepare(`UPDATE containers SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getContainer(id);
}

export function deleteContainer(id: string): boolean {
  const db = getDb();
  return db.prepare('DELETE FROM containers WHERE id = ?').run(id).changes > 0;
}

/** Move a session into any same-tab container, or out of one with null. */
export function setSessionContainer(sessionId: string, containerId: string | null): boolean {
  const db = getDb();
  if (containerId) {
    // A container only holds sessions from its own tab
    const pair = db
      .prepare(
        `SELECT c.kind, c.tab_id AS container_tab, s.tab_id AS session_tab
         FROM containers c, sessions s
         WHERE c.id = ? AND s.id = ?`
      )
      .get(containerId, sessionId) as
      | { kind: ContainerKind; container_tab: string | null; session_tab: string | null }
      | undefined;

    if (!pair || !SESSION_CONTAINER_KINDS.includes(pair.kind)) return false;
    if (pair.container_tab !== pair.session_tab) return false;
  }
  return (
    db
      .prepare("UPDATE sessions SET container_id = ?, updated_at = datetime('now') WHERE id = ?")
      .run(containerId, sessionId).changes > 0
  );
}

/** Whether a session sits inside a boundary container. */
export function isSessionIsolated(sessionId: string): boolean {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT c.kind FROM sessions s
       JOIN containers c ON c.id = s.container_id
       WHERE s.id = ?`
    )
    .get(sessionId) as { kind: ContainerKind } | undefined;
  return row?.kind === 'boundary';
}

/** The boundary container a session belongs to, if any. */
export function getIsolatingContainer(sessionId: string): ContainerWithMembers | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT c.id FROM sessions s
       JOIN containers c ON c.id = s.container_id
       WHERE s.id = ? AND c.kind = 'boundary'`
    )
    .get(sessionId) as { id: string } | undefined;
  return row ? getContainer(row.id) : null;
}

/** The container a session belongs to, if any. */
export function getSessionContainerId(sessionId: string): string | null {
  const db = getDb();
  const row = db.prepare('SELECT container_id FROM sessions WHERE id = ?').get(sessionId) as
    | { container_id: string | null }
    | undefined;
  return row?.container_id ?? null;
}

/** Sessions sharing a container with this one, excluding itself. */
export function getContainerPeers(sessionId: string): string[] {
  const containerId = getSessionContainerId(sessionId);
  if (!containerId) return [];
  const db = getDb();
  return (
    db
      .prepare('SELECT id FROM sessions WHERE container_id = ? AND id != ?')
      .all(containerId, sessionId) as { id: string }[]
  ).map((r) => r.id);
}


export function containerSupportsSharedMemory(container: Pick<Container, 'kind'>): boolean {
  return container.kind === 'context' || container.kind === 'custom';
}

// --- Per-container skills ---

export function getContainerSkillIds(containerId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT cs.skill_id FROM container_skills cs
         JOIN skills s ON s.id = cs.skill_id
         WHERE cs.container_id = ? ORDER BY s.name`
      )
      .all(containerId) as { skill_id: string }[]
  ).map((r) => r.skill_id);
}

export function getContainerSkills(containerId: string): Skill[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT sk.* FROM container_skills cs
       JOIN skills sk ON sk.id = cs.skill_id
       WHERE cs.container_id = ?
       ORDER BY sk.name`
    )
    .all(containerId) as Skill[];
}

/** Replace the skills a skills container offers. Unknown ids are ignored. */
export function setContainerSkills(containerId: string, skillIds: string[]): string[] {
  const existing = getContainer(containerId);
  if (!existing || existing.kind !== 'skills') return [];
  const db = getDb();
  const run = db.transaction(() => {
    db.prepare('DELETE FROM container_skills WHERE container_id = ?').run(containerId);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO container_skills (container_id, skill_id) VALUES (?, ?)'
    );
    for (const skillId of new Set(skillIds)) {
      if (db.prepare('SELECT 1 FROM skills WHERE id = ?').get(skillId)) insert.run(containerId, skillId);
    }
  });
  run();
  return getContainerSkillIds(containerId);
}

export function getSkillsForContainerSession(sessionId: string): Skill[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT sk.* FROM sessions sess
       JOIN containers c ON c.id = sess.container_id AND c.kind = 'skills'
       JOIN container_skills cs ON cs.container_id = c.id
       JOIN skills sk ON sk.id = cs.skill_id
       WHERE sess.id = ?
       ORDER BY sk.name`
    )
    .all(sessionId) as Skill[];
}

export function getSessionIdsUsingContainerSkill(skillId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT s.id FROM sessions s
         JOIN containers c ON c.id = s.container_id AND c.kind = 'skills'
         JOIN container_skills cs ON cs.container_id = c.id
         WHERE cs.skill_id = ?`
      )
      .all(skillId) as { id: string }[]
  ).map((r) => r.id);
}

// --- Shared memory ---

export interface MemoryEntry {
  id: string;
  container_id: string;
  key: string;
  value: string;
  author_session_id: string | null;
  created_at: string;
  updated_at: string;
}

export function getSharedMemory(containerId: string): MemoryEntry[] {
  const db = getDb();
  return db
    .prepare('SELECT * FROM shared_memory WHERE container_id = ? ORDER BY updated_at DESC')
    .all(containerId) as MemoryEntry[];
}

/** Write or overwrite a key in a container's shared memory. */
export function setSharedMemory(
  containerId: string,
  key: string,
  value: string,
  authorSessionId: string | null
): MemoryEntry {
  const db = getDb();
  db.prepare(
    `INSERT INTO shared_memory (id, container_id, key, value, author_session_id)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(container_id, key) DO UPDATE SET
       value = excluded.value,
       author_session_id = excluded.author_session_id,
       updated_at = datetime('now')`
  ).run(uuid(), containerId, key, value, authorSessionId);

  return db
    .prepare('SELECT * FROM shared_memory WHERE container_id = ? AND key = ?')
    .get(containerId, key) as MemoryEntry;
}

export function deleteSharedMemory(containerId: string, key: string): boolean {
  const db = getDb();
  return (
    db
      .prepare('DELETE FROM shared_memory WHERE container_id = ? AND key = ?')
      .run(containerId, key).changes > 0
  );
}

// --- Sub-agent allowlist ---

/** Allowed sub-agent types for a session. An empty list means no restriction. */
export function getAllowedSubagents(sessionId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare('SELECT agent_type FROM allowed_subagents WHERE session_id = ? ORDER BY agent_type')
      .all(sessionId) as { agent_type: string }[]
  ).map((r) => r.agent_type);
}

export function setAllowedSubagents(sessionId: string, agentTypes: string[]): string[] {
  const db = getDb();
  const replace = db.transaction(() => {
    db.prepare('DELETE FROM allowed_subagents WHERE session_id = ?').run(sessionId);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO allowed_subagents (session_id, agent_type) VALUES (?, ?)'
    );
    for (const type of agentTypes) {
      const trimmed = type.trim();
      if (trimmed) insert.run(sessionId, trimmed);
    }
  });
  replace();
  return getAllowedSubagents(sessionId);
}

/**
 * Sub-agent types used that the allowlist does not permit.
 *
 * AI Space cannot intercept Copilot's tool calls, so an allowlist is policy
 * plus audit rather than prevention: the allowed types are written into the
 * session's instructions, and anything else that actually ran is reported here.
 */
export function findAllowlistViolations(allowed: string[], usedAgentTypes: string[]): string[] {
  if (allowed.length === 0) return [];
  const permitted = new Set(allowed);
  return [...new Set(usedAgentTypes.filter((t) => !permitted.has(t)))];
}

export function withSubagentPolicy(sessionId: string, summary: SubagentSummary) {
  const allowed = getAllowedSubagents(sessionId);
  return {
    ...summary,
    allowed,
    violations: findAllowlistViolations(allowed, summary.subagents.map((agent) => agent.agentType)),
  };
}
