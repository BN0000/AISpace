import type { Session, ContextLink, Container, Agent, SubagentSummary } from '../../types';
import { isSessionContainer } from '../../types';
import type { SessionFilters, SessionGrouping } from '../state/store';

/**
 * Filtering and grouping for the sessions panel.
 *
 * Kept free of React so the behaviour can be tested directly.
 */

export interface SessionGroup {
  key: string;
  label: string;
  /** Rendered as the group's accent where one is meaningful. */
  color?: string;
  sessions: Session[];
}

function containerArea(container: Container): number {
  return container.width * container.height;
}

/** Return the smallest visual container enclosing a canvas point. */
export function containerAt(
  containers: Container[],
  x: number,
  y: number
): Container | null {
  let best: Container | null = null;

  for (const container of containers) {
    if (!isSessionContainer(container)) continue;
    const contains =
      x >= container.position_x &&
      x <= container.position_x + container.width &&
      y >= container.position_y &&
      y <= container.position_y + container.height;
    if (
      contains &&
      (!best ||
        containerArea(container) < containerArea(best) ||
        (containerArea(container) === containerArea(best) &&
          container.id.localeCompare(best.id) > 0))
    ) {
      best = container;
    }
  }

  return best;
}

export function filterSessions(
  sessions: Session[],
  filters: SessionFilters,
  subagents: Record<string, SubagentSummary>
): Session[] {
  const needle = filters.search.trim().toLowerCase();

  return sessions.filter((session) => {
    if (needle && !session.name.toLowerCase().includes(needle)) return false;

    if (filters.statuses.length > 0 && !filters.statuses.includes(session.status)) return false;

    if (filters.containerId !== null) {
      // The sentinel selects sessions that belong to no container at all
      if (filters.containerId === '__none__') {
        if (session.container_id) return false;
      } else if (session.container_id !== filters.containerId) {
        return false;
      }
    }

    if (filters.agentId !== null) {
      if (!session.agents.some((a) => a.agent_id === filters.agentId)) return false;
    }

    if (filters.liveOnly && !subagents[session.id]?.live) return false;

    return true;
  });
}

export const UNIVERSE_PAGE_SIZE = 25;

/**
 * Every session in every space, most recently used first. The container filter
 * is ignored because containers belong to one space.
 */
export function universeSessions(
  sessions: Session[],
  filters: SessionFilters,
  subagents: Record<string, SubagentSummary>
): Session[] {
  const time = (value: string | undefined) => Date.parse(value ?? '') || 0;
  return filterSessions(
    sessions.filter((session) => session.kind !== 'document'),
    { ...filters, containerId: null },
    subagents
  ).sort((a, b) =>
    time(b.updated_at) - time(a.updated_at) || time(b.created_at) - time(a.created_at) || a.name.localeCompare(b.name)
  );
}

/** One page of a list. The page is kept in range when the list shrinks. */
export function pageOf<T>(items: T[], page: number, size: number): { items: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const at = Math.min(Math.max(0, Math.floor(page)), pages - 1);
  return { items: items.slice(at * size, at * size + size), page: at, pages };
}

/**
 * Cluster sessions that are reachable from one another through context links.
 *
 * Links are followed in both directions: two sessions sharing context are
 * related regardless of which way the arrow points. Boundaries are still edges —
 * an explicit "these two must not share" is a statement about the pair, so they
 * belong to the same cluster in the outline.
 */
export function relationClusters(sessions: Session[], links: ContextLink[]): Session[][] {
  const present = new Set(sessions.map((s) => s.id));
  const parent = new Map<string, string>();

  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    // Path compression keeps repeated lookups cheap
    let cursor = id;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor) ?? root;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };

  for (const s of sessions) parent.set(s.id, s.id);

  for (const link of links) {
    if (!present.has(link.source_session_id) || !present.has(link.target_session_id)) continue;
    const a = find(link.source_session_id);
    const b = find(link.target_session_id);
    if (a !== b) parent.set(a, b);
  }

  const clusters = new Map<string, Session[]>();
  for (const session of sessions) {
    const root = find(session.id);
    const bucket = clusters.get(root);
    if (bucket) bucket.push(session);
    else clusters.set(root, [session]);
  }

  // Largest clusters first; lone sessions sink to the bottom
  return [...clusters.values()].sort((a, b) => b.length - a.length);
}

const STATUS_LABELS: Record<string, string> = {
  running: 'Running',
  waiting: 'Waiting for you',
  idle: 'Idle',
};

const STATUS_COLORS: Record<string, string> = {
  running: '#22c55e',
  waiting: '#eab308',
  idle: '#6b7280',
};

export function groupSessions(
  sessions: Session[],
  grouping: SessionGrouping,
  ctx: { containers: Container[]; agents: Agent[]; links: ContextLink[] }
): SessionGroup[] {
  if (grouping === 'none') {
    return [{ key: 'all', label: `${sessions.length} session${sessions.length === 1 ? '' : 's'}`, sessions }];
  }

  if (grouping === 'status') {
    return (['running', 'waiting', 'idle'] as const)
      .map((status) => ({
        key: status,
        label: STATUS_LABELS[status],
        color: STATUS_COLORS[status],
        sessions: sessions.filter((s) => s.status === status),
      }))
      .filter((g) => g.sessions.length > 0);
  }

  if (grouping === 'container') {
    const groups: SessionGroup[] = ctx.containers
      .filter(isSessionContainer)
      .map((c) => ({
        key: c.id,
        label: c.name,
        color: c.color,
        sessions: sessions.filter((s) => s.container_id === c.id),
      }))
      .filter((g) => g.sessions.length > 0);

    const loose = sessions.filter((s) => !s.container_id);
    if (loose.length > 0) groups.push({ key: '__none__', label: 'No container', sessions: loose });
    return groups;
  }

  if (grouping === 'agent') {
    const groups: SessionGroup[] = ctx.agents
      .map((a) => ({
        key: a.id,
        label: a.name,
        color: a.color,
        sessions: sessions.filter((s) => s.agents.some((sa) => sa.agent_id === a.id)),
      }))
      .filter((g) => g.sessions.length > 0);

    const unassigned = sessions.filter((s) => s.agents.length === 0);
    if (unassigned.length > 0) {
      groups.push({ key: '__unassigned__', label: 'No agent', sessions: unassigned });
    }
    return groups;
  }

  // relations
  const clusters = relationClusters(sessions, ctx.links);
  const connected = clusters.filter((c) => c.length > 1);
  const isolated = clusters.filter((c) => c.length === 1).flat();

  const groups: SessionGroup[] = connected.map((cluster, i) => ({
    key: `cluster-${cluster[0].id}`,
    label: `Cluster ${i + 1} · ${cluster.length} linked`,
    sessions: cluster,
  }));

  if (isolated.length > 0) {
    groups.push({ key: '__isolated__', label: 'Unconnected', sessions: isolated });
  }
  return groups;
}
