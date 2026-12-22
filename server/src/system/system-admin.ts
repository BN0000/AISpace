/**
 * The Settings page's system actions: what is running, restart the backend,
 * back up the database and open AI Space's folders.
 */
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { Router } from 'express';
import { getDb, getDbPath } from '../db/db';
import { backupsDir } from './maintenance';
import { dataRoot } from '../db/data-root';
import { REPO_ROOT } from '../paths';

/** How this process was started, which decides how it can restart itself. */
export type LaunchMode = 'watch' | 'direct' | 'unsupported';

const STARTED_AT = new Date();
const ROOT = REPO_ROOT;
const MANUAL_BACKUP = /^cli-manager-manual-.*\.db$/;
const KEEP_MANUAL_BACKUPS = 10;
const DUE_SOON_MS = 5 * 60_000;

export function dataDir(): string {
  return dataRoot();
}

function workspacesDir(): string {
  return process.env.CLI_MANAGER_WORKSPACES_DIR || path.join(dataRoot(), 'workspaces');
}

/** Under `tsx watch` (or `node --watch`) touching the entry file restarts us; otherwise we start a new copy ourselves. */
export function detectLaunchMode(parentCommand: string | null = readParentCommand(), platform = process.platform): LaunchMode {
  if (platform === 'win32') return 'unsupported';
  if (parentCommand && /(\btsx\b.*\swatch\b|--watch\b)/.test(parentCommand)) return 'watch';
  return 'direct';
}

function readParentCommand(): string | null {
  if (process.platform === 'win32') return null;
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(process.ppid)], { encoding: 'utf8', timeout: 2000 }).trim() || null;
  } catch {
    return null;
  }
}

let versionCache: { version: string | null; commit: string | null } | null = null;
function gitVersion(): { version: string | null; commit: string | null } {
  if (versionCache) return versionCache;
  const git = (args: string[]) => {
    try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
    catch { return null; }
  };
  // An installed `aispace` package has no git checkout; its package.json carries the release version.
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    versionCache = { version: packageVersion(), commit: null };
    return versionCache;
  }
  versionCache = { version: git(['describe', '--tags', '--abbrev=0']), commit: git(['rev-parse', '--short', 'HEAD']) };
  return versionCache;
}

function packageVersion(): string | null {
  try {
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    return typeof version === 'string' && version ? `v${version}` : null;
  } catch {
    return null;
  }
}

export interface BusyItem { key: string; label: string; count: number }

const BUSY_QUERIES: { key: string; label: string; sql: string }[] = [
  { key: 'scheduledRuns', label: 'scheduled agent runs', sql: "SELECT count(*) AS n FROM scheduled_agent_runs WHERE status = 'running'" },
  { key: 'deliveries', label: 'message deliveries', sql: "SELECT count(*) AS n FROM message_deliveries WHERE status = 'running'" },
  { key: 'flows', label: 'agent flow runs', sql: "SELECT count(*) AS n FROM agent_flow_runs WHERE status = 'running'" },
  { key: 'captain', label: 'captain answers', sql: "SELECT count(*) AS n FROM captain_turns WHERE status = 'running'" },
  { key: 'reviews', label: 'session reviews', sql: "SELECT count(*) AS n FROM session_review_runs WHERE state = 'running'" },
  { key: 'todos', label: 'to-dos starting', sql: "SELECT count(*) AS n FROM todo_items WHERE outcome = 'firing'" },
];

/** Work a restart would cut off. Each of these is marked failed when AI Space starts again. */
export function busyWork(now = new Date()): { busy: BusyItem[]; dueSoon: { name: string; at: string }[] } {
  const db = getDb();
  const busy: BusyItem[] = [];
  for (const query of BUSY_QUERIES) {
    try {
      const count = (db.prepare(query.sql).get() as { n: number }).n;
      if (count > 0) busy.push({ key: query.key, label: query.label, count });
    } catch { /* the table does not exist in this build */ }
  }
  let dueSoon: { name: string; at: string }[] = [];
  try {
    dueSoon = (db.prepare(
      'SELECT name, next_run_at AS at FROM scheduled_agents WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at'
    ).all(new Date(now.getTime() + DUE_SOON_MS).toISOString()) as { name: string; at: string }[]);
  } catch { /* no scheduled agents table */ }
  return { busy, dueSoon };
}

export function systemInfo(mode: LaunchMode) {
  return {
    ...gitVersion(),
    node: process.version,
    platform: process.platform,
    pid: process.pid,
    port: Number(process.env.PORT || 3001),
    startedAt: STARTED_AT.toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    launch: mode,
    canRestart: mode !== 'unsupported',
    canOpenFolders: process.platform === 'darwin',
    paths: { database: getDbPath(), backups: backupsDir(), data: dataDir(), workspaces: workspacesDir() },
  };
}

/** Restart the backend: let `tsx watch` do it, or start a fresh copy once this one has exited. */
export function restartProcess(mode: LaunchMode): void {
  if (mode === 'watch') {
    const entry = process.argv[1];
    const now = new Date();
    fs.utimesSync(entry, now, now);
    return;
  }
  if (mode !== 'direct') throw new Error('Restarting is not supported on this system.');
  // Logs keep going to the same file; a terminal or pipe may close with us, so use a log file then.
  let out: number | 'inherit' = 'inherit';
  try {
    if (!fs.fstatSync(1).isFile()) {
      fs.mkdirSync(dataDir(), { recursive: true });
      out = fs.openSync(path.join(dataDir(), 'server.log'), 'a');
    }
  } catch { /* keep inherit */ }
  const waitThenStart = 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; exec "$@"';
  const child = spawn('/bin/sh', ['-c', waitThenStart, String(process.pid), process.execPath, ...process.execArgv, ...process.argv.slice(1)], {
    cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', out, out],
  });
  child.unref();
  process.exit(0);
}

export async function backupNow(now = new Date()): Promise<{ name: string; path: string; bytes: number }> {
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true });
  const name = `cli-manager-manual-${now.toISOString().replace(/[:.]/g, '-')}.db`;
  const file = path.join(dir, name);
  await getDb().backup(file);
  // A WAL-mode copy grows -wal/-shm files when opened; make it one self-contained file.
  const copy = new Database(file);
  try { copy.pragma('journal_mode = DELETE'); } finally { copy.close(); }
  const old = fs.readdirSync(dir).filter((entry) => MANUAL_BACKUP.test(entry)).sort().reverse().slice(KEEP_MANUAL_BACKUPS);
  for (const entry of old) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(path.join(dir, entry + suffix), { force: true });
  }
  return { name, path: file, bytes: fs.statSync(file).size };
}

export function listBackups(limit = 10): { name: string; bytes: number; createdAt: string }[] {
  const dir = backupsDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.db'))
    .map((name) => {
      const stat = fs.statSync(path.join(dir, name));
      return { name, bytes: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export interface SystemRouterOptions {
  launchMode?: () => LaunchMode;
  restart?: (mode: LaunchMode) => void;
  openFolder?: (dir: string) => void;
}

export function createSystemRouter(options: SystemRouterOptions = {}): Router {
  let mode: LaunchMode | null = null;
  const launchMode = () => (mode ??= (options.launchMode ?? (() => detectLaunchMode()))());
  const restart = options.restart ?? restartProcess;
  const openFolder = options.openFolder ?? ((dir: string) => { spawn('open', [dir], { detached: true, stdio: 'ignore' }).unref(); });
  let restarting = false;

  const router = Router();
  router.use('/api/system', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  router.get('/api/system/info', (_req, res) => res.json({ ...systemInfo(launchMode()), restarting }));
  router.get('/api/system/busy', (_req, res) => res.json(busyWork()));

  router.post('/api/system/restart', (req, res) => {
    const current = launchMode();
    if (current === 'unsupported') { res.status(501).json({ error: 'Restarting is not supported on this system.' }); return; }
    if (restarting) { res.status(409).json({ error: 'AI Space is already restarting.' }); return; }
    const work = busyWork();
    if (work.busy.length && req.body?.force !== true) {
      res.status(409).json({ error: 'Some work is still running. A restart stops it.', ...work });
      return;
    }
    restarting = true;
    res.status(202).json({ restarting: true, launch: current, pid: process.pid });
    res.on('finish', () => {
      console.log(`[system] Restart requested from Settings (${current}).`);
      setTimeout(() => {
        try { restart(current); }
        catch (error) {
          restarting = false;
          console.error('[system] Restart failed:', (error as Error).message);
        }
      }, 300);
    });
  });

  router.get('/api/system/backups', (_req, res) => res.json({ dir: backupsDir(), backups: listBackups() }));
  router.post('/api/system/backup', async (_req, res, next) => {
    try { res.status(201).json(await backupNow()); }
    catch (error) { next(error); }
  });

  router.post('/api/system/open-folder', (req, res) => {
    if (process.platform !== 'darwin' && !options.openFolder) { res.status(501).json({ error: 'Opening folders works on macOS only.' }); return; }
    const folders: Record<string, string> = { backups: backupsDir(), data: dataDir(), workspaces: workspacesDir() };
    const dir = folders[String(req.body?.folder)];
    if (!dir) { res.status(400).json({ error: 'Pick backups, data or workspaces.' }); return; }
    fs.mkdirSync(dir, { recursive: true });
    openFolder(dir);
    res.json({ opened: dir });
  });

  return router;
}
