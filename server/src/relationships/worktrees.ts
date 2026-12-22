import { getDb } from '../db/db';
import { canSessionsRelate } from './context';

export const WORKTREE_LINK_TYPE = 'worktree' as const;

export interface WorktreeLinkLike {
  source_session_id: string;
  target_session_id: string;
  link_type: string;
}

export interface WorktreeSession {
  id: string;
  name: string;
}

export interface WorktreeRepo {
  id: string;
  name: string;
  repo_path: string;
  source: 'local' | 'ado' | 'github';
  remote_url: string | null;
}

export interface SharedWorktreeChoice {
  status: 'resolved' | 'no_local_repo' | 'ambiguous_local_repos';
  worktreePath: string | null;
  repo: WorktreeRepo | null;
  localRepos: WorktreeRepo[];
  detail: string;
}

export interface SessionWorktreeResolution extends SharedWorktreeChoice {
  sessionId: string;
  linked: boolean;
  groupSessionIds: string[];
  sessions: WorktreeSession[];
}

export function getWorktreeGroupSessionIds(
  sessionId: string,
  links: WorktreeLinkLike[]
): string[] {
  const adjacency = new Map<string, Set<string>>();
  const ensure = (id: string) => {
    if (!adjacency.has(id)) adjacency.set(id, new Set());
    return adjacency.get(id)!;
  };

  ensure(sessionId);
  for (const link of links) {
    if (link.link_type !== WORKTREE_LINK_TYPE) continue;
    ensure(link.source_session_id).add(link.target_session_id);
    ensure(link.target_session_id).add(link.source_session_id);
  }

  const seen = new Set<string>();
  const stack = [sessionId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of adjacency.get(current) ?? []) stack.push(next);
  }

  return [...seen].sort();
}

export function chooseSharedWorktree(repos: WorktreeRepo[]): SharedWorktreeChoice {
  const localRepos = new Map<string, WorktreeRepo>();
  for (const repo of repos) {
    if (repo.source !== 'local' || !repo.repo_path.trim()) continue;
    if (!localRepos.has(repo.repo_path)) localRepos.set(repo.repo_path, repo);
  }

  const candidates = [...localRepos.values()].sort((a, b) =>
    a.repo_path.localeCompare(b.repo_path)
  );

  if (candidates.length === 0) {
    return {
      status: 'no_local_repo',
      worktreePath: null,
      repo: null,
      localRepos: [],
      detail: 'No local repository is attached to this worktree-linked group.',
    };
  }

  if (candidates.length > 1) {
    return {
      status: 'ambiguous_local_repos',
      worktreePath: null,
      repo: null,
      localRepos: candidates,
      detail: 'More than one local repository is attached; choose one before sharing a worktree.',
    };
  }

  return {
    status: 'resolved',
    worktreePath: candidates[0].repo_path,
    repo: candidates[0],
    localRepos: candidates,
    detail: 'Resolved from the group’s single attached local repository.',
  };
}

export function getWorktreeForSession(sessionId: string): SessionWorktreeResolution {
  const db = getDb();
  const links = db
    .prepare(
      `SELECT source_session_id, target_session_id, link_type
       FROM context_links
       WHERE link_type = ?`
    )
    .all(WORKTREE_LINK_TYPE) as WorktreeLinkLike[];

  const groupSessionIds = getWorktreeGroupSessionIds(
    sessionId,
    links.filter((link) => canSessionsRelate(link.source_session_id, link.target_session_id))
  );
  const linked = groupSessionIds.length > 1;
  const sessions = getSessions(groupSessionIds);

  if (!linked) {
    return {
      sessionId,
      linked: false,
      groupSessionIds,
      sessions,
      status: 'no_local_repo',
      worktreePath: null,
      repo: null,
      localRepos: [],
      detail: 'This session is not connected by any worktree-sharing link.',
    };
  }

  return {
    sessionId,
    linked,
    groupSessionIds,
    sessions,
    ...chooseSharedWorktree(getReposForSessions(groupSessionIds)),
  };
}

function getSessions(ids: string[]): WorktreeSession[] {
  if (ids.length === 0) return [];
  const db = getDb();
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT id, name FROM sessions WHERE id IN (${placeholders}) ORDER BY name`)
    .all(...ids) as WorktreeSession[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is WorktreeSession => !!row);
}

function getReposForSessions(sessionIds: string[]): WorktreeRepo[] {
  if (sessionIds.length === 0) return [];
  const db = getDb();
  const placeholders = sessionIds.map(() => '?').join(', ');
  return db
    .prepare(
      `SELECT DISTINCT r.id, r.name, r.repo_path, r.source, r.remote_url
       FROM sessions s
       JOIN tab_repos tr ON tr.tab_id = s.tab_id
       JOIN repos r ON r.id = tr.repo_id
       WHERE s.id IN (${placeholders})
       ORDER BY r.name, r.repo_path`
    )
    .all(...sessionIds) as WorktreeRepo[];
}
