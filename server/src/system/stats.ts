import express, { type RequestHandler } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { getDb } from '../db/db';
import { createResourceMonitor, pidAlive, type ResourceLimits, type ResourceSample } from './maintenance';
import { dataRoot } from '../db/data-root';
import { REPO_ROOT, SERVER_DIR } from '../paths';

const DEFAULT_SIZE_CACHE_TTL_MS = 30_000;
const DEFAULT_SIZE_WAIT_MS = 1_200;
const DEFAULT_MAX_SCAN_ENTRIES = 250_000;

interface SizeProgress {
  bytes: number;
  fileCount: number;
  directoryCount: number;
  symlinkCount: number;
  errors: string[];
  truncated: boolean;
  scanMs: number;
}

interface SizeResult extends SizeProgress {
  path: string;
  exists: boolean;
  cached: boolean;
  calculating: boolean;
}

interface SizeCacheEntry {
  path: string;
  completedAt: number;
  result?: SizeResult;
  progress?: SizeProgress;
  inFlight?: Promise<SizeResult>;
}

export interface StatsRouterOptions {
  projectRoot?: string;
  dbPath?: string;
  workspacesDir?: string;
  flowsDir?: string;
  sizeCacheTtlMs?: number;
  sizeWaitMs?: number;
  maxScanEntries?: number;
  /** Throws when the database cannot answer. Tests replace it. */
  databaseProbe?: () => void;
  /** Tests replace the measured disk, memory and count numbers. */
  resourceSample?: () => ResourceSample;
  resourceLimits?: ResourceLimits;
}

type ResourceMonitor = ReturnType<typeof createResourceMonitor>;

function resourceMonitorFor(options: StatsRouterOptions): ResourceMonitor {
  return createResourceMonitor({
    dbPath: options.dbPath ?? defaultDbPath(),
    workspacesDir: options.workspacesDir ?? defaultWorkspacesDir(),
    limits: options.resourceLimits,
    sample: options.resourceSample,
  });
}

const sizeCache = new Map<string, SizeCacheEntry>();

function defaultProjectRoot(): string {
  return REPO_ROOT;
}

function defaultDbPath(): string {
  return process.env.CLI_MANAGER_DB_PATH || path.join(SERVER_DIR, 'cli-manager.db');
}

function defaultWorkspacesDir(): string {
  return process.env.CLI_MANAGER_WORKSPACES_DIR ||
    path.join(dataRoot(), 'workspaces');
}

function defaultFlowsDir(): string {
  return process.env.CLI_MANAGER_FLOW_DIR || path.join(dataRoot(), 'flows');
}

function sanitizeErrors(errors: string[]): string[] {
  return errors.slice(0, 5);
}

async function scanPath(
  targetPath: string,
  maxEntries: number,
  progress: SizeProgress = {
    bytes: 0,
    fileCount: 0,
    directoryCount: 0,
    symlinkCount: 0,
    errors: [],
    truncated: false,
    scanMs: 0,
  }
): Promise<SizeResult> {
  const started = performance.now();
  const stack = [targetPath];
  let entriesVisited = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    entriesVisited++;
    if (entriesVisited > maxEntries) {
      progress.truncated = true;
      break;
    }

    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(current);
    } catch (error) {
      progress.errors.push(`${current}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    if (stat.isSymbolicLink()) {
      progress.symlinkCount++;
      continue;
    }

    progress.bytes += stat.size;
    if (!stat.isDirectory()) {
      progress.fileCount++;
      continue;
    }

    progress.directoryCount++;
    let children: string[];
    try {
      children = await fs.promises.readdir(current);
    } catch (error) {
      progress.errors.push(`${current}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    for (const child of children) {
      stack.push(path.join(current, child));
    }

    if (entriesVisited % 500 === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  progress.scanMs = Math.round(performance.now() - started);
  progress.errors = sanitizeErrors(progress.errors);
  return {
    path: targetPath,
    exists: true,
    cached: false,
    calculating: false,
    ...progress,
  };
}

async function getPathSize(
  targetPath: string,
  ttlMs: number,
  waitMs: number,
  maxEntries: number
): Promise<SizeResult> {
  const now = Date.now();
  const existing = sizeCache.get(targetPath);
  if (existing?.result && now - existing.completedAt < ttlMs) {
    return { ...existing.result, cached: true, calculating: false };
  }

  try {
    await fs.promises.access(targetPath);
  } catch {
    const missing: SizeResult = {
      path: targetPath,
      exists: false,
      bytes: 0,
      fileCount: 0,
      directoryCount: 0,
      symlinkCount: 0,
      errors: [],
      truncated: false,
      scanMs: 0,
      cached: false,
      calculating: false,
    };
    sizeCache.set(targetPath, { path: targetPath, completedAt: now, result: missing });
    return missing;
  }

  const entry = existing ?? { path: targetPath, completedAt: 0 };
  if (!entry.inFlight) {
    entry.progress = {
      bytes: 0,
      fileCount: 0,
      directoryCount: 0,
      symlinkCount: 0,
      errors: [],
      truncated: false,
      scanMs: 0,
    };
    entry.inFlight = scanPath(targetPath, maxEntries, entry.progress)
      .then((result) => {
        entry.result = result;
        entry.completedAt = Date.now();
        return result;
      })
      .finally(() => {
        entry.inFlight = undefined;
        entry.progress = undefined;
      });
    sizeCache.set(targetPath, entry);
  }

  const timeout = new Promise<SizeResult>((resolve) => {
    setTimeout(() => {
      if (entry.result) {
        resolve({ ...entry.result, cached: true, calculating: true });
        return;
      }
      resolve({
        path: targetPath,
        exists: true,
        bytes: entry.progress?.bytes ?? 0,
        fileCount: entry.progress?.fileCount ?? 0,
        directoryCount: entry.progress?.directoryCount ?? 0,
        symlinkCount: entry.progress?.symlinkCount ?? 0,
        errors: sanitizeErrors(entry.progress?.errors ?? []),
        truncated: entry.progress?.truncated ?? false,
        scanMs: 0,
        cached: false,
        calculating: true,
      });
    }, waitMs);
  });

  return Promise.race([entry.inFlight, timeout]);
}

function fileSize(filePath: string): { path: string; exists: boolean; bytes: number } {
  try {
    const stat = fs.statSync(filePath);
    return { path: filePath, exists: stat.isFile(), bytes: stat.isFile() ? stat.size : 0 };
  } catch {
    return { path: filePath, exists: false, bytes: 0 };
  }
}

function count(db: ReturnType<typeof getDb>, table: string, where = ''): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} ${where}`).get() as { count: number };
  return row.count;
}

export async function collectStats(
  options: StatsRouterOptions = {},
  monitor: ResourceMonitor = resourceMonitorFor(options)
) {
  const started = performance.now();
  const projectRoot = options.projectRoot ?? defaultProjectRoot();
  const dbPath = options.dbPath ?? defaultDbPath();
  const workspacesDir = options.workspacesDir ?? defaultWorkspacesDir();
  const flowsDir = options.flowsDir ?? defaultFlowsDir();
  const ttlMs = options.sizeCacheTtlMs ?? DEFAULT_SIZE_CACHE_TTL_MS;
  const waitMs = options.sizeWaitMs ?? DEFAULT_SIZE_WAIT_MS;
  const maxEntries = options.maxScanEntries ?? DEFAULT_MAX_SCAN_ENTRIES;

  const db = getDb();
  const terminalRows = db.prepare(`
    SELECT id, name, status, terminal_runtime_state, terminal_process_id
    FROM sessions
    WHERE terminal_process_id IS NOT NULL
  `).all() as {
    id: string;
    name: string;
    status: string;
    terminal_runtime_state: string;
    terminal_process_id: number | null;
  }[];
  const liveTerminalRows = terminalRows.filter((row) => pidAlive(row.terminal_process_id));

  const [project, nodeModules, clientDist, serverDist, workspaces, flows] = await Promise.all([
    getPathSize(projectRoot, ttlMs, waitMs, maxEntries),
    getPathSize(path.join(projectRoot, 'node_modules'), ttlMs, waitMs, maxEntries),
    getPathSize(path.join(projectRoot, 'client', 'dist'), ttlMs, waitMs, maxEntries),
    getPathSize(path.join(projectRoot, 'server', 'dist'), ttlMs, waitMs, maxEntries),
    getPathSize(workspacesDir, ttlMs, waitMs, maxEntries),
    getPathSize(flowsDir, ttlMs, waitMs, maxEntries),
  ]);

  const dbFiles = [
    fileSize(dbPath),
    fileSize(`${dbPath}-wal`),
    fileSize(`${dbPath}-shm`),
  ];

  return {
    generatedAt: new Date().toISOString(),
    responseMs: Math.round(performance.now() - started),
    process: {
      pid: process.pid,
      ppid: process.ppid,
      platform: process.platform,
      uptimeSeconds: Math.round(process.uptime()),
      memory: process.memoryUsage(),
    },
    disk: {
      projectRoot,
      database: {
        path: dbPath,
        bytes: dbFiles.reduce((sum, item) => sum + item.bytes, 0),
        files: dbFiles,
      },
      paths: {
        project,
        nodeModules,
        clientDist,
        serverDist,
        workspaces,
        flows,
      },
      cacheTtlMs: ttlMs,
      maxScanEntries: maxEntries,
    },
    resources: monitor.get(),
    app: {
      counts: {
        tabs: count(db, 'tabs'),
        tabFolders: count(db, 'tab_folders'),
        sessions: count(db, 'sessions', "WHERE kind = 'session'"),
        runningSessions: count(db, 'sessions', "WHERE kind = 'session' AND status = 'running'"),
        waitingSessions: count(db, 'sessions', "WHERE kind = 'session' AND status = 'waiting'"),
        liveSessions: count(db, 'sessions', "WHERE kind = 'session' AND terminal_runtime_state IN ('running', 'waiting')"),
        containers: count(db, 'containers'),
        agents: count(db, 'agents'),
        sessionAgents: count(db, 'session_agents'),
        runningSessionAgents: count(db, 'session_agents', "WHERE status = 'running'"),
        contextLinks: count(db, 'context_links'),
        skills: count(db, 'skills'),
        repos: count(db, 'repos'),
        flows: count(db, 'agent_flows'),
        runningFlows: count(db, 'agent_flow_runs', "WHERE status = 'running'"),
        sharedMemoryItems: count(db, 'shared_memory'),
      },
      childProcesses: {
        trackedTerminalProcesses: terminalRows.length,
        liveTerminalProcesses: liveTerminalRows.length,
        live: liveTerminalRows.map((row) => ({
          sessionId: row.id,
          sessionName: row.name,
          status: row.status,
          terminalRuntimeState: row.terminal_runtime_state,
          pid: row.terminal_process_id,
        })),
      },
    },
  };
}

export function createStatsHandler(
  options: StatsRouterOptions = {},
  monitor: ResourceMonitor = resourceMonitorFor(options)
): RequestHandler {
  return async (_req, res, next) => {
    try {
      res.json(await collectStats(options, monitor));
    } catch (error) {
      next(error);
    }
  };
}

function defaultDatabaseProbe(): void {
  getDb().prepare('SELECT 1').get();
}

/**
 * Cheap "is the system alive?" check for the toolbar light. It answers only
 * when the server process is running and its database can still be read.
 * It also carries the cached disk, memory and size checks.
 */
export function createHealthHandler(
  options: StatsRouterOptions = {},
  monitor: ResourceMonitor = resourceMonitorFor(options)
): RequestHandler {
  const probe = options.databaseProbe ?? defaultDatabaseProbe;
  return (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const base = {
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      checkedAt: new Date().toISOString(),
    };
    try {
      probe();
      res.json({ alive: true, database: 'ok', ...base, resources: monitor.get() });
    } catch (error) {
      res.status(503).json({
        alive: false,
        database: 'error',
        error: error instanceof Error ? error.message : String(error),
        ...base,
      });
    }
  };
}

export function createStatsRouter(options: StatsRouterOptions = {}) {
  const router = express.Router();
  const monitor = resourceMonitorFor(options);
  router.get('/api/health', createHealthHandler(options, monitor));
  router.get('/api/stats', createStatsHandler(options, monitor));
  return router;
}

export const statsRouter = createStatsRouter();
