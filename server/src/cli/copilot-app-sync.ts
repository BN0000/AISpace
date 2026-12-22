import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { getDb } from '../db/db';
import { isSessionLive } from './copilot-events';
import { DEFAULT_AGENT_POOL_IDS } from '../agents/agent-presets';
import {
  isClosedCopilotProjectTab,
  pruneClosedCopilotProjectTabs,
  reopenClosedCopilotProjectTab,
} from '../projects/tabs';

const DEFAULT_APP_DB_PATH = path.join(os.homedir(), '.copilot', 'data.db');
const DEFAULT_STORE_DB_PATH = path.join(os.homedir(), '.copilot', 'session-store.db');
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CopilotAppProject {
  id: string;
  name: string;
  path: string;
  position: number;
}

export interface CopilotAppChat {
  sessionId: string;
  title: string;
  projectId: string | null;
  workspaceId: string | null;
  branch: string | null;
  status: 'idle' | 'running' | 'waiting';
  updatedAt: string;
}

export interface CopilotAppSnapshot {
  available: boolean;
  projects: CopilotAppProject[];
  chats: CopilotAppChat[];
}

interface AppSessionRow {
  session_id: string;
  title: string | null;
  project_id: string | null;
  workspace_id: string | null;
  branch: string | null;
  is_running: number;
  updated_at: string;
  priority: number;
}

interface StoreSessionRow {
  summary: string | null;
  branch: string | null;
}

function openReadonly(file: string): Database.Database | null {
  if (!fs.existsSync(file)) return null;
  try {
    return new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

function readStoreMetadata(storePath: string): Map<string, StoreSessionRow> {
  const store = openReadonly(storePath);
  if (!store) return new Map();
  try {
    return new Map(
      (store.prepare('SELECT id, summary, branch FROM sessions').all() as Array<StoreSessionRow & { id: string }>)
        .map(({ id, summary, branch }) => [id, { summary, branch }])
    );
  } catch {
    return new Map();
  } finally {
    store.close();
  }
}

export function readCopilotAppSnapshot(
  appDbPath = process.env.COPILOT_APP_DB_PATH || DEFAULT_APP_DB_PATH,
  storeDbPath = process.env.COPILOT_SESSION_STORE_PATH || DEFAULT_STORE_DB_PATH
): CopilotAppSnapshot {
  const appDb = openReadonly(appDbPath);
  if (!appDb) return { available: false, projects: [], chats: [] };

  try {
    const projects = appDb.prepare(`
      SELECT id, name, main_repo_path AS path, COALESCE(tab_order, 2147483647) AS position
      FROM projects
      WHERE show_in_sidebar = 1
      ORDER BY COALESCE(tab_order, 2147483647), last_opened_at DESC
    `).all() as CopilotAppProject[];

    const rows = appDb.prepare(`
      WITH project_chats AS (
        SELECT w.session_id, w.project_id, w.id AS workspace_id, w.branch, 0 AS priority
        FROM workspaces w
        WHERE w.archived_at IS NULL AND w.session_id IS NOT NULL
        UNION ALL
        SELECT side.session_id, w.project_id, w.id, w.branch, 1
        FROM workspace_side_chats side
        JOIN workspaces w ON w.id = side.workspace_id
        WHERE w.archived_at IS NULL
        UNION ALL
        SELECT alias.session_id, w.project_id, w.id, w.branch, 2
        FROM workspace_session_aliases alias
        JOIN workspaces w ON w.id = alias.workspace_id
        WHERE w.archived_at IS NULL
        UNION ALL
        SELECT child.session_id, parent.project_id, parent.workspace_id, parent.branch, 3
        FROM session_side_chats child
        JOIN (
          SELECT w.session_id, w.project_id, w.id AS workspace_id, w.branch
          FROM workspaces w
          WHERE w.archived_at IS NULL AND w.session_id IS NOT NULL
          UNION ALL
          SELECT side.session_id, w.project_id, w.id, w.branch
          FROM workspace_side_chats side
          JOIN workspaces w ON w.id = side.workspace_id
          WHERE w.archived_at IS NULL
        ) parent ON parent.session_id = child.parent_session_id
      )
      SELECT s.id AS session_id, s.title, pc.project_id, pc.workspace_id, pc.branch,
             s.is_running, s.updated_at, COALESCE(pc.priority, 99) AS priority
      FROM sessions s
      LEFT JOIN project_chats pc ON pc.session_id = s.id
      WHERE s.archived_at IS NULL
      ORDER BY s.updated_at DESC, priority ASC
    `).all() as AppSessionRow[];

    const store = readStoreMetadata(storeDbPath);
    const bySession = new Map<string, CopilotAppChat>();
    for (const row of rows) {
      if (bySession.has(row.session_id)) continue;
      const metadata = store.get(row.session_id);
      bySession.set(row.session_id, {
        sessionId: row.session_id,
        title: row.title?.trim() || metadata?.summary?.trim() || 'Untitled chat',
        projectId: row.project_id,
        workspaceId: row.workspace_id,
        branch: row.branch || metadata?.branch || null,
        status: row.is_running === 1
          ? 'running'
          : isSessionLive(row.session_id)
            ? 'waiting'
            : 'idle',
        updatedAt: row.updated_at,
      });
    }

    return { available: true, projects, chats: [...bySession.values()] };
  } catch {
    return { available: false, projects: [], chats: [] };
  } finally {
    appDb.close();
  }
}

export interface CopilotSyncResult {
  available: boolean;
  projects: number;
  chats: number;
  changed: boolean;
  structuralChanged: boolean;
  statusChangedSessionIds: string[];
  activeManagerSessionId: string | null;
}

export function syncCopilotApp(
  activeCopilotSessionId?: string | null,
  snapshot = readCopilotAppSnapshot()
): CopilotSyncResult {
  if (!snapshot.available) {
    return {
      available: false,
      projects: 0,
      chats: 0,
      changed: false,
      structuralChanged: false,
      statusChangedSessionIds: [],
      activeManagerSessionId: null,
    };
  }

  const db = getDb();
  let changed = false;
  let structuralChanged = false;
  const statusChangedSessionIds: string[] = [];
  let activeManagerSessionId: string | null = null;
  const requestedProjectIds = new Set(
    activeCopilotSessionId
      ? snapshot.chats
          .filter((chat) => chat.sessionId === activeCopilotSessionId && chat.projectId)
          .map((chat) => chat.projectId!)
      : []
  );
  const snapshotProjectIds = snapshot.projects.map((project) => project.id);

  db.transaction(() => {
    pruneClosedCopilotProjectTabs(snapshotProjectIds);
    const general = db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string };
    const projectTabs = new Map<string, string>();

    for (const project of snapshot.projects) {
      if (requestedProjectIds.has(project.id)) {
        if (reopenClosedCopilotProjectTab(project.id)) {
          changed = true;
          structuralChanged = true;
        }
      } else if (isClosedCopilotProjectTab(project.id)) {
        continue;
      }

      const existing = db.prepare(
        'SELECT id, name, copilot_project_path FROM tabs WHERE copilot_project_id = ?'
      ).get(project.id) as { id: string; name: string; copilot_project_path: string | null } | undefined;

      if (existing) {
        projectTabs.set(project.id, existing.id);
        if (existing.name !== project.name || existing.copilot_project_path !== project.path) {
          db.prepare(
            'UPDATE tabs SET name = ?, copilot_project_path = ? WHERE id = ?'
          ).run(project.name, project.path, existing.id);
          changed = true;
          structuralChanged = true;
        }
        continue;
      }

      const id = randomUUID();
      const next = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS value FROM tabs')
        .get() as { value: number };
      db.prepare(
        `INSERT INTO tabs
          (id, name, position, copilot_project_id, copilot_project_path, agent_pool_mode)
         VALUES (?, ?, ?, ?, ?, 'selected')`
      ).run(id, project.name, next.value, project.id, project.path);
      const insertAgent = db.prepare(
        `INSERT OR IGNORE INTO tab_agents (tab_id, agent_id)
         SELECT ?, id FROM agents WHERE id = ?`
      );
      for (const agentId of DEFAULT_AGENT_POOL_IDS) insertAgent.run(id, agentId);
      projectTabs.set(project.id, id);
      changed = true;
      structuralChanged = true;
    }

    snapshot.chats.forEach((chat, index) => {
      const tabId = chat.projectId ? projectTabs.get(chat.projectId) ?? general.id : general.id;
      const status = chat.status;
      const existing = db.prepare(
        `SELECT id, name, status, tab_id, copilot_workspace_id
         FROM sessions WHERE copilot_session_id = ?
         ORDER BY copilot_app_managed DESC, created_at ASC LIMIT 1`
      ).get(chat.sessionId) as {
        id: string;
        name: string;
        status: string;
        tab_id: string | null;
        copilot_workspace_id: string | null;
      } | undefined;

      if (existing) {
        const statusChanged = existing.status !== status;
        const metadataChanged =
          existing.name !== chat.title ||
          existing.tab_id !== tabId ||
          existing.copilot_workspace_id !== chat.workspaceId;
        if (
          metadataChanged ||
          statusChanged
        ) {
          db.prepare(
            `UPDATE sessions
             SET name = ?, status = ?, tab_id = ?, copilot_workspace_id = ?,
                 copilot_app_managed = 1, updated_at = datetime('now')
             WHERE id = ?`
          ).run(chat.title, status, tabId, chat.workspaceId, existing.id);
          changed = true;
          if (statusChanged) statusChangedSessionIds.push(existing.id);
          if (metadataChanged) structuralChanged = true;
        }
        if (chat.sessionId === activeCopilotSessionId) activeManagerSessionId = existing.id;
        return;
      }

      const id = randomUUID();
      const column = index % 4;
      const row = Math.floor(index / 4);
      db.prepare(
        `INSERT INTO sessions
          (id, name, status, copilot_session_id, copilot_workspace_id,
           copilot_app_managed, token, tab_id, position_x, position_y)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
      ).run(
        id,
        chat.title,
        status,
        chat.sessionId,
        chat.workspaceId,
        randomUUID(),
        tabId,
        100 + column * 280,
        100 + row * 220
      );
      changed = true;
      structuralChanged = true;
      if (chat.sessionId === activeCopilotSessionId) activeManagerSessionId = id;
    });
  })();

  if (activeCopilotSessionId && !activeManagerSessionId) {
    const row = db.prepare(
      'SELECT id FROM sessions WHERE copilot_session_id = ? LIMIT 1'
    ).get(activeCopilotSessionId) as { id: string } | undefined;
    activeManagerSessionId = row?.id ?? null;
  }

  return {
    available: true,
    projects: snapshot.projects.length,
    chats: snapshot.chats.length,
    changed,
    structuralChanged,
    statusChangedSessionIds,
    activeManagerSessionId,
  };
}

export interface CopilotAppWatcher {
  close(): void;
}

interface CopilotAppWatcherOptions {
  appDbPath?: string;
  storeDbPath?: string;
  sessionStateDir?: string;
  debounceMs?: number;
  onError?: (error: Error) => void;
}

export interface CopilotAppChange {
  appChanged: boolean;
  storeChanged: boolean;
  copilotSessionIds: string[];
  allCopilotSessions: boolean;
}

/**
 * Watch Copilot's durable state and coalesce each filesystem write burst into
 * one reconciliation. SQLite commonly writes through data.db-wal, so watching
 * only data.db would miss live execution state transitions.
 */
export function watchCopilotAppChanges(
  onChange: (change: CopilotAppChange) => void,
  options: CopilotAppWatcherOptions = {}
): CopilotAppWatcher {
  const appDbPath = options.appDbPath
    || process.env.COPILOT_APP_DB_PATH
    || DEFAULT_APP_DB_PATH;
  const storeDbPath = options.storeDbPath
    || process.env.COPILOT_SESSION_STORE_PATH
    || DEFAULT_STORE_DB_PATH;
  const sessionStateDir = options.sessionStateDir
    || process.env.CLI_MANAGER_SESSION_STATE_DIR
    || path.join(os.homedir(), '.copilot', 'session-state');
  const debounceMs = options.debounceMs ?? 40;
  const watchers: fs.FSWatcher[] = [];
  const storeWatchers = new Map<string, { identity: string; watcher: fs.FSWatcher }>();
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  let pendingAppChange = false;
  let pendingStoreChange = false;
  let pendingAllCopilotSessions = false;
  const pendingCopilotSessionIds = new Set<string>();

  const reportError = (error: Error) => {
    if (!closed) options.onError?.(error);
  };
  const schedule = (change: Partial<CopilotAppChange>) => {
    if (closed) return;
    pendingAppChange ||= change.appChanged === true;
    pendingStoreChange ||= change.storeChanged === true;
    pendingAllCopilotSessions ||= change.allCopilotSessions === true;
    for (const id of change.copilotSessionIds ?? []) pendingCopilotSessionIds.add(id);
    // Flush during continuous message streaming, not only after it goes quiet.
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const next = {
        appChanged: pendingAppChange,
        storeChanged: pendingStoreChange,
        copilotSessionIds: [...pendingCopilotSessionIds],
        allCopilotSessions: pendingAllCopilotSessions,
      };
      pendingAppChange = false;
      pendingStoreChange = false;
      pendingAllCopilotSessions = false;
      pendingCopilotSessionIds.clear();
      onChange(next);
    }, debounceMs);
  };
  const keep = (watcher: fs.FSWatcher) => {
    watcher.on('error', reportError);
    watchers.push(watcher);
  };

  const refreshStoreWatches = () => {
    if (closed) return;
    for (const file of [storeDbPath, `${storeDbPath}-wal`]) {
      let identity: string | null = null;
      try {
        const stat = fs.lstatSync(file);
        if (stat.isFile() && !stat.isSymbolicLink()) identity = `${stat.dev}:${stat.ino}`;
      } catch {
        // WAL files disappear at checkpoints and are recreated on later writes.
      }
      const previous = storeWatchers.get(file);
      if (previous?.identity === identity) continue;
      previous?.watcher.close();
      storeWatchers.delete(file);
      if (!identity) continue;
      try {
        // On macOS a directory watcher misses writes to an already-open WAL.
        const watcher = fs.watch(file, () => {
          schedule({ storeChanged: true });
          refreshStoreWatches();
        });
        storeWatchers.set(file, { identity, watcher });
        watcher.on('error', (error) => {
          if (storeWatchers.get(file)?.watcher === watcher) storeWatchers.delete(file);
          watcher.close();
          reportError(error);
        });
      } catch (error) {
        reportError(error as Error);
      }
    }
  };

  const appDbName = path.basename(appDbPath);
  const storeDbName = path.basename(storeDbPath);
  for (const directory of new Set([path.dirname(appDbPath), path.dirname(storeDbPath)])) {
    try {
      keep(fs.watch(directory, (_event, filename) => {
        const name = filename?.toString();
        if (directory === path.dirname(appDbPath)
          && (!name || name === appDbName || name.startsWith(`${appDbName}-`))) {
          schedule({ appChanged: true });
        }
        // Reading SQLite can touch -shm; that is not a saved-turn write.
        if (directory === path.dirname(storeDbPath)
          && (!name || name === storeDbName || name === `${storeDbName}-wal`)) {
          refreshStoreWatches();
          schedule({ storeChanged: true });
        }
      }));
    } catch (error) {
      reportError(error as Error);
    }
  }
  refreshStoreWatches();

  if (fs.existsSync(sessionStateDir)) {
    try {
      keep(fs.watch(sessionStateDir, { recursive: true }, (_event, filename) => {
        const name = filename?.toString();
        if (!name || name.endsWith('events.jsonl') || /inuse\.\d+\.lock$/.test(name)) {
          const sessionId = name?.split(/[\\/]/)[0];
          schedule({
            allCopilotSessions: !sessionId || !SESSION_ID.test(sessionId),
            copilotSessionIds: sessionId && SESSION_ID.test(sessionId) ? [sessionId] : [],
          });
        }
      }));
    } catch (error) {
      reportError(error as Error);
    }
  }

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      for (const { watcher } of storeWatchers.values()) watcher.close();
      storeWatchers.clear();
    },
  };
}

export function copilotSessionUrl(sessionId: string): string {
  if (!SESSION_ID.test(sessionId)) throw new TypeError('Invalid Copilot session ID.');
  return `ghapp://sessions/${sessionId}`;
}

export function isCopilotSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

export function openCopilotSession(
  sessionId: string,
  opener: typeof execFile = execFile
): Promise<void> {
  const url = copilotSessionUrl(sessionId);
  return new Promise((resolve, reject) => {
    opener('open', [url], (error) => error ? reject(error) : resolve());
  });
}
