import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import v8 from 'v8';
import { getDb } from '../db/db';
import { getCopilotSessionsUpdatedAt } from '../cli/copilot-store';
import { getWorkspacesRoot, removeWorkspaceFolder } from '../nodes/sessions/session-workspace';
import { dataRoot } from '../db/data-root';

const GB = 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ResourceLevel = 'ok' | 'warning' | 'critical';

export interface ResourceCheck {
  id: 'disk' | 'memory' | 'database' | 'sessions' | 'folders';
  label: string;
  level: ResourceLevel;
  summary: string;
  /** What to do about it; only set when the check is not ok. */
  advice?: string;
}

export interface ResourceHealth {
  level: ResourceLevel;
  checks: ResourceCheck[];
  /** Housekeeping hint. It never changes the level on its own. */
  oldSessions: { count: number; olderThanDays: number };
  checkedAt: string;
}

/** When each check turns amber (warning) and red (critical). */
export const RESOURCE_LIMITS = {
  diskFreeWarnBytes: 20 * GB,
  diskFreeCriticalBytes: 5 * GB,
  rssWarnBytes: 2 * GB,
  rssCriticalBytes: 4 * GB,
  heapWarnRatio: 0.7,
  heapCriticalRatio: 0.85,
  databaseWarnBytes: 5 * GB,
  databaseCriticalBytes: 10 * GB,
  sessionsWarn: 300,
  sessionsCritical: 600,
  foldersWarn: 300,
  foldersCritical: 600,
};

export type ResourceLimits = typeof RESOURCE_LIMITS;

/**
 * The limits, with any numbers overridden by the JSON in
 * CLI_MANAGER_RESOURCE_LIMITS, e.g. {"diskFreeWarnBytes": 50000000000}.
 */
export function resourceLimitsFromEnv(raw = process.env.CLI_MANAGER_RESOURCE_LIMITS): ResourceLimits {
  if (!raw) return RESOURCE_LIMITS;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const limits = { ...RESOURCE_LIMITS };
    for (const key of Object.keys(limits) as (keyof ResourceLimits)[]) {
      const value = parsed[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) limits[key] = value;
    }
    return limits;
  } catch {
    console.warn('[maintenance] Ignoring CLI_MANAGER_RESOURCE_LIMITS: it is not valid JSON.');
    return RESOURCE_LIMITS;
  }
}

export const DEFAULT_OLD_AFTER_DAYS = 30;
/** A folder without a session must be this old before it counts as left over. */
const LEFTOVER_MIN_AGE_MS = 60 * 60 * 1000;
const KEEP_CLEANUP_BACKUPS = 5;
const SIZE_CACHE_MS = 10 * 60 * 1000;

export interface ResourceSample {
  disk: { freeBytes: number; totalBytes: number } | null;
  rssBytes: number;
  heapUsedBytes: number;
  heapLimitBytes: number;
  databaseBytes: number;
  sessions: number;
  folders: number;
  leftoverFolders: number;
  oldSessions: number;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

const RANK: Record<ResourceLevel, number> = { ok: 0, warning: 1, critical: 2 };

function worst(...levels: ResourceLevel[]): ResourceLevel {
  return levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok' as ResourceLevel);
}

function atLeast(value: number, warn: number, critical: number): ResourceLevel {
  if (value >= critical) return 'critical';
  if (value >= warn) return 'warning';
  return 'ok';
}

/** Turn raw numbers into the checks shown on the System light and dashboard. */
export function evaluateResources(
  sample: ResourceSample,
  limits: ResourceLimits = RESOURCE_LIMITS,
  olderThanDays = DEFAULT_OLD_AFTER_DAYS,
  now = Date.now()
): ResourceHealth {
  const checks: ResourceCheck[] = [];

  if (sample.disk) {
    const { freeBytes, totalBytes } = sample.disk;
    const level: ResourceLevel = freeBytes < limits.diskFreeCriticalBytes
      ? 'critical'
      : freeBytes < limits.diskFreeWarnBytes ? 'warning' : 'ok';
    const percent = totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 100) : 0;
    checks.push({
      id: 'disk',
      label: 'Free disk space',
      level,
      summary: `${formatBytes(freeBytes)} free of ${formatBytes(totalBytes)} (${percent}%)`,
      ...(level !== 'ok' ? {
        advice: 'The disk is almost full. Clean up old sessions or free space on this computer, or the database can stop saving.',
      } : {}),
    });
  }

  const heapRatio = sample.heapLimitBytes > 0 ? sample.heapUsedBytes / sample.heapLimitBytes : 0;
  const memoryLevel = worst(
    atLeast(sample.rssBytes, limits.rssWarnBytes, limits.rssCriticalBytes),
    atLeast(heapRatio, limits.heapWarnRatio, limits.heapCriticalRatio),
  );
  checks.push({
    id: 'memory',
    label: 'Server memory',
    level: memoryLevel,
    summary: `${formatBytes(sample.rssBytes)} used · heap ${Math.round(heapRatio * 100)}% of its limit`,
    ...(memoryLevel !== 'ok' ? {
      advice: 'The server is using a lot of memory and may crash. Restart AI Space when nothing important is running.',
    } : {}),
  });

  const databaseLevel = atLeast(sample.databaseBytes, limits.databaseWarnBytes, limits.databaseCriticalBytes);
  checks.push({
    id: 'database',
    label: 'Database size',
    level: databaseLevel,
    summary: formatBytes(sample.databaseBytes),
    ...(databaseLevel !== 'ok' ? {
      advice: 'The database is very large. Clean up old sessions and projects.',
    } : {}),
  });

  const sessionsLevel = atLeast(sample.sessions, limits.sessionsWarn, limits.sessionsCritical);
  checks.push({
    id: 'sessions',
    label: 'Sessions',
    level: sessionsLevel,
    summary: `${sample.sessions.toLocaleString('en-US')} sessions`,
    ...(sessionsLevel !== 'ok' ? {
      advice: 'There are very many sessions, which slows the map. Clean up old ones.',
    } : {}),
  });

  const foldersLevel = atLeast(sample.folders, limits.foldersWarn, limits.foldersCritical);
  checks.push({
    id: 'folders',
    label: 'Session folders',
    level: foldersLevel,
    summary: `${sample.folders.toLocaleString('en-US')} folders` +
      (sample.leftoverFolders > 0 ? ` (${sample.leftoverFolders} left over)` : ''),
    ...(foldersLevel !== 'ok' ? {
      advice: 'There are very many session folders on disk. Clean up old sessions and left-over folders.',
    } : {}),
  });

  return {
    level: worst(...checks.map((check) => check.level)),
    checks,
    oldSessions: { count: sample.oldSessions, olderThanDays },
    checkedAt: new Date(now).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Cleanup candidates
// ---------------------------------------------------------------------------

export interface CleanupSession {
  id: string;
  name: string;
  tabId: string | null;
  tabName: string | null;
  lastUsedAt: string;
  idleDays: number;
  remote: boolean;
}

export interface CleanupTab {
  id: string;
  name: string;
  lastUsedAt: string;
  idleDays: number;
  /** CLI sessions that close with the project. */
  sessionIds: string[];
  documents: number;
}

export interface CleanupFolder {
  name: string;
  modifiedAt: string;
  idleDays: number;
}

export interface CleanupCandidates {
  olderThanDays: number;
  generatedAt: string;
  sessions: CleanupSession[];
  tabs: CleanupTab[];
  folders: CleanupFolder[];
}

interface SessionRow {
  id: string;
  name: string;
  kind: string;
  tab_id: string | null;
  tab_name: string | null;
  status: string;
  terminal_runtime_state: string;
  terminal_process_id: number | null;
  copilot_session_id: string | null;
  machine_id: string | null;
  created_at: string;
  updated_at: string;
}

export function pidAlive(pid: number | null): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** SQLite `datetime('now')` has no zone but is UTC. */
export function parseStoredTime(value: string | null | undefined): number {
  if (!value) return 0;
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  const time = Date.parse(text);
  return Number.isFinite(time) ? time : 0;
}

function isLive(row: SessionRow): boolean {
  return row.status !== 'idle' ||
    row.terminal_runtime_state !== 'inactive' ||
    pidAlive(row.terminal_process_id);
}

function idleDays(lastUsed: number, now: number): number {
  return Math.max(0, Math.floor((now - lastUsed) / DAY_MS));
}

function clampDays(value: unknown): number {
  const days = Math.floor(Number(value));
  if (!Number.isFinite(days) || days < 1) return DEFAULT_OLD_AFTER_DAYS;
  return Math.min(days, 3650);
}

const SAFE_FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function listWorkspaceFolders(root: string): { name: string; mtimeMs: number }[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const folders: { name: string; mtimeMs: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SAFE_FOLDER_NAME.test(entry.name)) continue;
    try {
      folders.push({ name: entry.name, mtimeMs: fs.statSync(path.join(root, entry.name)).mtimeMs });
    } catch { /* removed while listing */ }
  }
  return folders;
}

/**
 * Things the user may want to delete: sessions and projects nobody has used
 * for `olderThanDays`, and session folders with no session. Live sessions,
 * projects with live sessions or running flows, and General never qualify.
 */
export function findCleanupCandidates(
  olderThanDays = DEFAULT_OLD_AFTER_DAYS,
  now = Date.now(),
  workspacesRoot = getWorkspacesRoot()
): CleanupCandidates {
  const days = clampDays(olderThanDays);
  const cutoff = now - days * DAY_MS;
  const db = getDb();
  const rows = db.prepare(`
    SELECT s.id, s.name, s.kind, s.tab_id, t.name AS tab_name, s.status,
           s.terminal_runtime_state, s.terminal_process_id, s.copilot_session_id,
           s.machine_id, s.created_at, s.updated_at
    FROM sessions s LEFT JOIN tabs t ON t.id = s.tab_id
  `).all() as SessionRow[];

  const copilotIds = rows.map((row) => row.copilot_session_id).filter((id): id is string => !!id);
  const copilotUpdated = getCopilotSessionsUpdatedAt(copilotIds);
  const lastUsed = new Map<string, number>();
  for (const row of rows) {
    lastUsed.set(row.id, Math.max(
      parseStoredTime(row.created_at),
      parseStoredTime(row.updated_at),
      parseStoredTime(row.copilot_session_id ? copilotUpdated.get(row.copilot_session_id) : null),
    ));
  }

  const sessions: CleanupSession[] = rows
    .filter((row) => row.kind === 'session' && !isLive(row) && (lastUsed.get(row.id) ?? now) < cutoff)
    .map((row) => {
      const used = lastUsed.get(row.id)!;
      return {
        id: row.id,
        name: row.name,
        tabId: row.tab_id,
        tabName: row.tab_name,
        lastUsedAt: new Date(used).toISOString(),
        idleDays: idleDays(used, now),
        remote: !!row.machine_id,
      };
    })
    .sort((a, b) => b.idleDays - a.idleDays);

  const tabRows = db.prepare(
    'SELECT id, name, is_general, created_at FROM tabs WHERE is_general = 0'
  ).all() as { id: string; name: string; is_general: number; created_at: string }[];
  const tabTimes = (table: string) => new Map(
    (db.prepare(`SELECT tab_id, MAX(updated_at) AS updated_at FROM ${table} WHERE tab_id IS NOT NULL GROUP BY tab_id`)
      .all() as { tab_id: string; updated_at: string }[])
      .map((row) => [row.tab_id, parseStoredTime(row.updated_at)] as const)
  );
  const containerTimes = tabTimes('containers');
  const flowTimes = tabTimes('agent_flows');
  const runningFlowTabs = new Set(
    (db.prepare(`
      SELECT tab_id FROM agent_flow_runs WHERE status IN ('running', 'paused')
      UNION SELECT tab_id FROM agent_flows WHERE status IN ('running', 'paused')
    `).all() as { tab_id: string }[]).map((row) => row.tab_id)
  );

  const tabs: CleanupTab[] = [];
  for (const tab of tabRows) {
    if (runningFlowTabs.has(tab.id)) continue;
    const members = rows.filter((row) => row.tab_id === tab.id);
    if (members.some(isLive)) continue;
    const used = Math.max(
      parseStoredTime(tab.created_at),
      containerTimes.get(tab.id) ?? 0,
      flowTimes.get(tab.id) ?? 0,
      ...members.map((row) => lastUsed.get(row.id) ?? 0),
    );
    if (used >= cutoff) continue;
    tabs.push({
      id: tab.id,
      name: tab.name,
      lastUsedAt: new Date(used).toISOString(),
      idleDays: idleDays(used, now),
      sessionIds: members.filter((row) => row.kind === 'session').map((row) => row.id),
      documents: members.filter((row) => row.kind === 'document').length,
    });
  }
  tabs.sort((a, b) => b.idleDays - a.idleDays);

  const known = new Set(rows.map((row) => row.id));
  const folders: CleanupFolder[] = listWorkspaceFolders(workspacesRoot)
    .filter((folder) => !known.has(folder.name) && now - folder.mtimeMs >= LEFTOVER_MIN_AGE_MS)
    .map((folder) => ({
      name: folder.name,
      modifiedAt: new Date(folder.mtimeMs).toISOString(),
      idleDays: idleDays(folder.mtimeMs, now),
    }))
    .sort((a, b) => b.idleDays - a.idleDays);

  return { olderThanDays: days, generatedAt: new Date(now).toISOString(), sessions, tabs, folders };
}

// ---------------------------------------------------------------------------
// Folder details: size and unsaved code
// ---------------------------------------------------------------------------

export interface FolderDetails {
  name: string;
  exists: boolean;
  bytes: number | null;
  /** Git checkouts found inside the folder. */
  checkouts: number;
  unsavedChanges: boolean;
  unpushedCommits: boolean;
  /** A checkout could not be inspected, so it may hold unsaved work. */
  checkFailed: boolean;
}

const sizeCache = new Map<string, { at: number; bytes: number }>();

function run(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function walkSize(target: string, maxEntries = 300_000): Promise<number> {
  let bytes = 0;
  let visited = 0;
  const stack = [target];
  while (stack.length > 0 && visited < maxEntries) {
    const current = stack.pop()!;
    visited++;
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    bytes += stat.size;
    if (!stat.isDirectory()) continue;
    try {
      for (const child of await fs.promises.readdir(current)) stack.push(path.join(current, child));
    } catch { /* unreadable */ }
  }
  return bytes;
}

async function folderBytes(target: string): Promise<number | null> {
  const cached = sizeCache.get(target);
  if (cached && Date.now() - cached.at < SIZE_CACHE_MS) return cached.bytes;
  let bytes: number | null = null;
  if (process.platform !== 'win32') {
    try {
      const out = await run('du', ['-sk', target], 120_000);
      const kb = Number(out.trim().split(/\s+/)[0]);
      if (Number.isFinite(kb)) bytes = kb * 1024;
    } catch { /* fall back below */ }
  }
  if (bytes === null) bytes = await walkSize(target).catch(() => null);
  if (bytes !== null) sizeCache.set(target, { at: Date.now(), bytes });
  return bytes;
}

/**
 * A real checkout has a `.git` file (a worktree) or a `.git` folder with
 * objects. Session folders get a stub `.git` (only HEAD and config) so
 * Copilot treats them as a project; that stub holds no code.
 */
function isCheckout(dir: string): boolean {
  const gitPath = path.join(dir, '.git');
  try {
    const stat = fs.statSync(gitPath);
    return stat.isFile() || fs.existsSync(path.join(gitPath, 'objects'));
  } catch {
    return false;
  }
}

/** Git checkouts in the folder itself or up to two levels down. */
function findCheckouts(root: string): string[] {
  const found: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (found.length >= 20) return;
    if (isCheckout(dir)) {
      found.push(dir);
      return;
    }
    if (depth >= 2) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      visit(path.join(dir, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return found;
}

export async function inspectFolder(name: string, workspacesRoot = getWorkspacesRoot()): Promise<FolderDetails> {
  const empty: FolderDetails = {
    name, exists: false, bytes: null, checkouts: 0,
    unsavedChanges: false, unpushedCommits: false, checkFailed: false,
  };
  if (!SAFE_FOLDER_NAME.test(name)) return empty;
  const target = path.join(workspacesRoot, name);
  if (!fs.existsSync(target)) return empty;

  const checkouts = findCheckouts(target);
  let unsavedChanges = false;
  let unpushedCommits = false;
  let checkFailed = false;
  for (const checkout of checkouts) {
    try {
      const status = await run('git', ['--no-optional-locks', '-C', checkout, 'status', '--porcelain'], 20_000);
      if (status.trim()) unsavedChanges = true;
      const ahead = await run('git', ['-C', checkout, 'rev-list', '-n', '1', 'HEAD', '--not', '--remotes'], 20_000);
      if (ahead.trim()) unpushedCommits = true;
    } catch {
      checkFailed = true;
    }
  }

  return {
    name,
    exists: true,
    bytes: await folderBytes(target),
    checkouts: checkouts.length,
    unsavedChanges,
    unpushedCommits,
    checkFailed,
  };
}

async function inspectFolders(names: string[], workspacesRoot?: string): Promise<FolderDetails[]> {
  const results: FolderDetails[] = new Array(names.length);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const index = next++;
      results[index] = await inspectFolder(names[index], workspacesRoot);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, names.length) }, worker));
  return results;
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

export function backupsDir(): string {
  return process.env.CLI_MANAGER_BACKUP_DIR || path.join(dataRoot(), 'backups');
}

const CLEANUP_BACKUP = /^cli-manager-before-cleanup-.*\.db$/;

/** Save a copy of the database before a cleanup, keeping the last few copies. */
export async function backupBeforeCleanup(now = new Date()): Promise<string> {
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `cli-manager-before-cleanup-${stamp}.db`);
  await getDb().backup(file);
  const old = fs.readdirSync(dir)
    .filter((name) => CLEANUP_BACKUP.test(name))
    .sort()
    .reverse()
    .slice(KEEP_CLEANUP_BACKUPS);
  for (const name of old) fs.rmSync(path.join(dir, name), { force: true });
  return file;
}

// ---------------------------------------------------------------------------
// Resource sampling for the health check
// ---------------------------------------------------------------------------

export interface ResourceOptions {
  dbPath: string;
  workspacesDir: string;
  limits?: ResourceLimits;
  olderThanDays?: number;
  /** Tests replace the measured numbers. */
  sample?: () => ResourceSample;
}

function diskOf(dirs: string[]): ResourceSample['disk'] {
  let best: ResourceSample['disk'] = null;
  for (const dir of dirs) {
    try {
      const stat = fs.statfsSync(fs.existsSync(dir) ? dir : path.dirname(dir));
      const freeBytes = Number(stat.bavail) * Number(stat.bsize);
      const totalBytes = Number(stat.blocks) * Number(stat.bsize);
      if (!best || freeBytes < best.freeBytes) best = { freeBytes, totalBytes };
    } catch { /* not available on this platform */ }
  }
  return best;
}

function fileBytes(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

export function sampleResources(options: ResourceOptions): ResourceSample {
  const memory = process.memoryUsage();
  const db = getDb();
  const ids = new Set(
    (db.prepare('SELECT id FROM sessions').all() as { id: string }[]).map((row) => row.id)
  );
  const sessions = (db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE kind = 'session'").get() as { count: number }).count;
  const folders = listWorkspaceFolders(options.workspacesDir);
  const candidates = findCleanupCandidates(
    options.olderThanDays ?? DEFAULT_OLD_AFTER_DAYS, Date.now(), options.workspacesDir,
  );
  return {
    disk: diskOf([path.dirname(options.dbPath), options.workspacesDir]),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapLimitBytes: v8.getHeapStatistics().heap_size_limit,
    databaseBytes: ['', '-wal', '-shm'].reduce((sum, suffix) => sum + fileBytes(`${options.dbPath}${suffix}`), 0),
    sessions,
    folders: folders.length,
    leftoverFolders: folders.filter((folder) => !ids.has(folder.name)).length,
    oldSessions: candidates.sessions.length,
  };
}

/** Resource checks, cached so the five-second health poll stays cheap. */
export function createResourceMonitor(options: ResourceOptions, ttlMs = 30_000) {
  let cached: { at: number; health: ResourceHealth | null } | null = null;
  return {
    get(): ResourceHealth | null {
      const now = Date.now();
      if (cached && now - cached.at < ttlMs) return cached.health;
      let health: ResourceHealth | null = null;
      try {
        const sample = options.sample ? options.sample() : sampleResources(options);
        health = evaluateResources(sample, options.limits ?? resourceLimitsFromEnv(), options.olderThanDays, now);
      } catch (error) {
        console.warn('[maintenance] Could not check resources:', error);
      }
      cached = { at: now, health };
      return health;
    },
    reset() {
      cached = null;
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP routes
// ---------------------------------------------------------------------------

function stringList(value: unknown, max = 500): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, max);
}

export interface CleanupSkip {
  kind: 'session' | 'tab' | 'folder';
  id: string;
  reason: string;
}

export function createMaintenanceRouter(options: { workspacesRoot?: () => string } = {}) {
  const router = express.Router();
  const root = () => options.workspacesRoot?.() ?? getWorkspacesRoot();

  router.get('/api/maintenance/cleanup', (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(findCleanupCandidates(clampDays(req.query.days), Date.now(), root()));
    } catch (error) {
      next(error);
    }
  });

  router.post('/api/maintenance/cleanup/details', async (req, res, next) => {
    try {
      const names = stringList(req.body?.folders, 50);
      res.json({ folders: await inspectFolders(names, root()) });
    } catch (error) {
      next(error);
    }
  });

  /**
   * Check the chosen items are still safe to delete, then back up the
   * database. The client deletes sessions and projects through the usual
   * delete routes so nothing about them is skipped.
   */
  router.post('/api/maintenance/cleanup/prepare', async (req, res, next) => {
    try {
      const fresh = findCleanupCandidates(clampDays(req.body?.days), Date.now(), root());
      const skipped: CleanupSkip[] = [];
      const pick = <T>(kind: CleanupSkip['kind'], ids: string[], allowed: Map<string, T>) =>
        ids.filter((id) => {
          if (allowed.has(id)) return true;
          skipped.push({ kind, id, reason: 'It is in use again or no longer exists.' });
          return false;
        });
      const tabIds = pick('tab', stringList(req.body?.tabIds), new Map(fresh.tabs.map((tab) => [tab.id, tab])));
      const sessionIds = pick('session', stringList(req.body?.sessionIds), new Map(fresh.sessions.map((s) => [s.id, s])));
      const folders = pick('folder', stringList(req.body?.folders), new Map(fresh.folders.map((f) => [f.name, f])));
      if (tabIds.length + sessionIds.length + folders.length === 0) {
        return res.json({ backupPath: null, tabIds, sessionIds, folders, skipped });
      }
      const backupPath = await backupBeforeCleanup();
      res.json({ backupPath, tabIds, sessionIds, folders, skipped });
    } catch (error) {
      next(error);
    }
  });

  router.post('/api/maintenance/cleanup/folders', (req, res, next) => {
    try {
      const fresh = findCleanupCandidates(DEFAULT_OLD_AFTER_DAYS, Date.now(), root());
      const leftover = new Set(fresh.folders.map((folder) => folder.name));
      const deleted: string[] = [];
      const skipped: CleanupSkip[] = [];
      for (const name of stringList(req.body?.folders)) {
        if (!leftover.has(name)) {
          skipped.push({ kind: 'folder', id: name, reason: 'It belongs to a session or no longer exists.' });
          continue;
        }
        removeWorkspaceFolder(path.join(root(), name));
        deleted.push(name);
      }
      res.json({ deleted, skipped });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
