import { getDb } from '../db/db';
import { v4 as uuid } from 'uuid';
import { getIsolatingContainer } from './containers';
import { CustomDefinitionError, validateCustomDefinition } from './custom-definitions';

export type ContextLinkType = 'full_history' | 'summary' | 'boundary' | 'worktree' | 'custom';

export interface ContextLink {
  id: string;
  source_session_id: string;
  target_session_id: string;
  link_type: ContextLinkType;
  custom_name: string;
  custom_definition: string;
  source_copilot_session_id: string | null;
  max_turn_index: number | null;
  is_fork_origin: number;
  created_at: string;
}

export function getAllContextLinks(): ContextLink[] {
  const db = getDb();
  return db.prepare('SELECT * FROM context_links ORDER BY created_at DESC').all() as ContextLink[];
}

export interface CreateLinkResult {
  link: ContextLink;
  created: boolean;
}

/**
 * Boundary containers isolate a group from the outside, not members from one
 * another. A relationship is valid when neither endpoint is isolated or both
 * endpoints belong to the same boundary container.
 */
export function canSessionsRelate(sourceId: string, targetId: string): boolean {
  const sourceBoundary = getIsolatingContainer(sourceId);
  const targetBoundary = getIsolatingContainer(targetId);
  if (!sourceBoundary && !targetBoundary) return true;
  return sourceBoundary?.id === targetBoundary?.id;
}

/**
 * Create one relationship type between a directed pair of sessions.
 * Repeating the exact relationship is idempotent; other types coexist.
 */
export function createContextLink(
  sourceId: string,
  targetId: string,
  linkType: ContextLink['link_type'] = 'full_history',
  customDefinition?: unknown
): CreateLinkResult {
  if (linkType === 'worktree' && getDb().prepare("SELECT 1 FROM sessions WHERE id IN (?, ?) AND kind = 'document'").get(sourceId, targetId)) {
    throw new CustomDefinitionError('Markdown documents share content, not Git worktrees. Use a History, Summary, or Custom relationship.');
  }
  if (linkType !== 'custom' && customDefinition !== undefined) {
    throw new CustomDefinitionError('Only custom relationships accept a custom definition.');
  }
  const custom = linkType === 'custom'
    ? validateCustomDefinition(customDefinition)
    : { name: '', definition: '' };
  const db = getDb();
  const existing = db.prepare(`
    SELECT * FROM context_links
    WHERE source_session_id = ? AND target_session_id = ? AND link_type = ? AND custom_name = ?
  `).get(sourceId, targetId, linkType, custom.name) as ContextLink | undefined;
  if (existing) {
    if (existing.custom_definition !== custom.definition) {
      throw new CustomDefinitionError('A custom relationship with this name already connects these sessions. Edit it or choose another name.', 409);
    }
    return { link: existing, created: false };
  }

  const id = uuid();
  db.prepare(
    'INSERT INTO context_links (id, source_session_id, target_session_id, link_type, custom_name, custom_definition) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, sourceId, targetId, linkType, custom.name, custom.definition);

  return {
    link: db.prepare('SELECT * FROM context_links WHERE id = ?').get(id) as ContextLink,
    created: true,
  };
}

export function updateCustomContextLink(id: string, value: unknown): ContextLink | null {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM context_links WHERE id = ?').get(id) as ContextLink | undefined;
  if (!existing) return null;
  if (existing.link_type !== 'custom') {
    throw new CustomDefinitionError('Only custom relationships have an editable definition.');
  }
  const custom = validateCustomDefinition(value);
  const duplicate = db.prepare(
    `SELECT id FROM context_links WHERE source_session_id = ? AND target_session_id = ?
     AND link_type = 'custom' AND custom_name = ? AND id != ?`
  ).get(existing.source_session_id, existing.target_session_id, custom.name, id);
  if (duplicate) throw new CustomDefinitionError('Another custom relationship on this pair already uses that name.', 409);
  db.prepare('UPDATE context_links SET custom_name = ?, custom_definition = ? WHERE id = ?')
    .run(custom.name, custom.definition, id);
  return db.prepare('SELECT * FROM context_links WHERE id = ?').get(id) as ContextLink;
}

export function deleteContextLink(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM context_links WHERE id = ?').run(id);
  return result.changes > 0;
}

export interface IncomingLink extends ContextLink {
  source_kind?: 'session' | 'document';
  source_name: string;
  copilot_session_id: string | null;
  container_id?: string | null;
}

/** Sharing links pointing at this session, excluding boundaries. */
export function getIncomingLinks(targetSessionId: string): IncomingLink[] {
  const db = getDb();
  return (db
    .prepare(
      `SELECT cl.*,
              s.name AS source_name, s.kind AS source_kind,
              CASE
                WHEN cl.is_fork_origin = 1 THEN cl.source_copilot_session_id
                ELSE s.copilot_session_id
              END AS copilot_session_id
       FROM context_links cl
       JOIN sessions s ON cl.source_session_id = s.id
       WHERE cl.target_session_id = ? AND cl.link_type IN ('full_history', 'summary', 'custom')
         AND NOT EXISTS (
           SELECT 1 FROM context_links deny
           WHERE deny.target_session_id = cl.target_session_id
             AND deny.source_session_id = cl.source_session_id
             AND deny.link_type = 'boundary'
         )
       ORDER BY cl.created_at DESC`
    )
    .all(targetSessionId) as IncomingLink[])
    .filter((link) => canSessionsRelate(link.source_session_id, targetSessionId));
}

/**
 * Boundary enforcement.
 *
 * A requesting session may read a Copilot session's transcript when it owns
 * that transcript, when a history or summary link grants it, or when both
 * sessions sit in the same context container. A pair may now carry several
 * relationships at once, so a boundary drawn alongside a history link still
 * denies: the deny is checked against the pair rather than assumed to have
 * replaced the grant. An explicit boundary also wins over container
 * membership, so a container is a default and not an override.
 */
export function canAccessCopilotSession(
  requesterSessionId: string,
  copilotSessionId: string
): boolean {
  const db = getDb();

  const own = db
    .prepare('SELECT 1 FROM sessions WHERE id = ? AND copilot_session_id = ?')
    .get(requesterSessionId, copilotSessionId);
  if (own) return true;

  const granted = getIncomingLinks(requesterSessionId)
    .some((link) => link.copilot_session_id === copilotSessionId);
  if (granted) return true;

  // Same context container, unless an explicit boundary separates the pair
  const sharedContainer = db
    .prepare(
      `SELECT peer.id AS peer_id
       FROM sessions me
       JOIN sessions peer
         ON peer.container_id = me.container_id
        AND peer.id != me.id
       JOIN containers c ON c.id = me.container_id
       WHERE me.id = ?
         AND me.container_id IS NOT NULL
         AND c.kind IN ('context', 'custom', 'history')
         AND peer.copilot_session_id = ?`
    )
    .get(requesterSessionId, copilotSessionId) as { peer_id: string } | undefined;

  if (!sharedContainer) return false;

  const blocked = db
    .prepare(
      `SELECT 1 FROM context_links
       WHERE source_session_id = ? AND target_session_id = ? AND link_type = 'boundary'`
    )
    .get(sharedContainer.peer_id, requesterSessionId);

  return !blocked;
}

/** Turn cutoff imposed by a fork-origin link, if one grants this access. */
export function getForkHistoryLimit(
  requesterSessionId: string,
  copilotSessionId: string
): number | null {
  const db = getDb();
  const row = db.prepare(
    `SELECT MIN(max_turn_index) AS max_turn_index
     FROM context_links
     WHERE target_session_id = ?
       AND is_fork_origin = 1
       AND source_copilot_session_id = ?`
  ).get(requesterSessionId, copilotSessionId) as { max_turn_index: number | null };
  return row.max_turn_index;
}

/**
 * Sources that share context implicitly through a container.
 *
 * Context, history, and custom containers imply sharing. Pairs joined by an explicit link are
 * skipped: that link already describes the relationship, including an explicit
 * boundary.
 */
export function getContainerSources(targetSessionId: string): IncomingLink[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT peer.id AS source_session_id,
              peer.name AS source_name, peer.kind AS source_kind,
              peer.copilot_session_id,
              CASE
                WHEN c.kind = 'custom' THEN 'custom'
                WHEN c.kind = 'history' THEN 'full_history'
                ELSE 'summary'
              END AS link_type,
              CASE WHEN c.kind = 'custom' THEN c.name ELSE '' END AS custom_name,
              c.custom_definition,
              NULL AS source_copilot_session_id,
              NULL AS max_turn_index,
              0 AS is_fork_origin,
              'container:' || me.container_id AS id,
              me.container_id AS container_id,
              peer.created_at AS created_at,
              ? AS target_session_id
       FROM sessions me
       JOIN sessions peer
         ON peer.container_id = me.container_id
        AND peer.id != me.id
       JOIN containers c ON c.id = me.container_id
       WHERE me.id = ?
         AND me.container_id IS NOT NULL
         AND c.kind IN ('context', 'custom', 'history')
         AND NOT EXISTS (
           SELECT 1 FROM context_links cl
           WHERE cl.source_session_id = peer.id
             AND cl.target_session_id = me.id
         )
       ORDER BY peer.created_at DESC`
    )
    .all(targetSessionId, targetSessionId) as IncomingLink[];
}
