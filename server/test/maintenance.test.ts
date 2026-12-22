import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-maintenance-${process.pid}`);
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
const workspaces = path.join(root, 'workspaces');
const backups = path.join(root, 'backups');
fs.mkdirSync(workspaces, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'maintenance.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = workspaces;
process.env.CLI_MANAGER_BACKUP_DIR = backups;
process.env.COPILOT_SESSION_STORE_PATH = path.join(root, 'no-store.db');

const express = require('express');
const { getDb, closeDb } = require('../src/db/db');
const maintenance = require('../src/system/maintenance');
const { removeWorkspaceFolder } = require('../src/nodes/sessions/session-workspace');
const { createStatsRouter } = require('../src/system/stats');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const GB = 1024 ** 3;
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const sqliteTime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

function sample(overrides: Record<string, unknown> = {}) {
  return {
    disk: { freeBytes: 100 * GB, totalBytes: 500 * GB },
    rssBytes: 200 * 1024 ** 2,
    heapUsedBytes: 100 * 1024 ** 2,
    heapLimitBytes: 4 * GB,
    databaseBytes: 10 * 1024 ** 2,
    sessions: 10,
    folders: 10,
    leftoverFolders: 0,
    oldSessions: 0,
    ...overrides,
  };
}

function request(port: number, method: string, route: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: route, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function git(cwd: string, ...args: string[]) {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

async function main() {
  // Resource levels ---------------------------------------------------------
  const tuned = maintenance.resourceLimitsFromEnv('{"diskFreeWarnBytes": 100, "sessionsWarn": "x"}');
  check('limits can be tuned through the environment',
    tuned.diskFreeWarnBytes === 100 && tuned.sessionsWarn === maintenance.RESOURCE_LIMITS.sessionsWarn &&
    maintenance.resourceLimitsFromEnv('not json') === maintenance.RESOURCE_LIMITS);
  const ok = maintenance.evaluateResources(sample());
  check('healthy numbers are ok', ok.level === 'ok' && ok.checks.every((c: any) => c.level === 'ok' && !c.advice));
  const lowDisk = maintenance.evaluateResources(sample({ disk: { freeBytes: 15 * GB, totalBytes: 500 * GB } }));
  check('under 20 GB free is a warning', lowDisk.level === 'warning' &&
    lowDisk.checks.find((c: any) => c.id === 'disk').level === 'warning');
  const fullDisk = maintenance.evaluateResources(sample({ disk: { freeBytes: 3 * GB, totalBytes: 500 * GB } }));
  check('under 5 GB free is critical, with advice', fullDisk.level === 'critical' &&
    !!fullDisk.checks.find((c: any) => c.id === 'disk').advice);
  const heap = maintenance.evaluateResources(sample({ heapUsedBytes: 3.6 * GB }));
  check('heap near its limit is critical', heap.checks.find((c: any) => c.id === 'memory').level === 'critical');
  const many = maintenance.evaluateResources(sample({ sessions: 350, folders: 700, leftoverFolders: 3 }));
  check('many sessions warn and many folders are critical',
    many.checks.find((c: any) => c.id === 'sessions').level === 'warning' &&
    many.checks.find((c: any) => c.id === 'folders').level === 'critical' &&
    many.level === 'critical' &&
    /3 left over/.test(many.checks.find((c: any) => c.id === 'folders').summary));
  const old = maintenance.evaluateResources(sample({ oldSessions: 80 }));
  check('old sessions are a hint and do not change the level', old.level === 'ok' && old.oldSessions.count === 80);

  // Cleanup candidates -------------------------------------------------------
  const db = getDb();
  const general = (db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string }).id;
  db.prepare("INSERT INTO tabs (id, name, position, is_general, created_at) VALUES ('old-tab', 'Old project', 1, 0, ?)")
    .run(sqliteTime(now - 90 * DAY));
  db.prepare("INSERT INTO tabs (id, name, position, is_general, created_at) VALUES ('busy-tab', 'Busy project', 2, 0, ?)")
    .run(sqliteTime(now - 90 * DAY));
  const insert = db.prepare(`
    INSERT INTO sessions (id, name, tab_id, kind, status, terminal_runtime_state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const at = (days: number) => sqliteTime(now - days * DAY);
  insert.run('s-old', 'Old idle', general, 'session', 'idle', 'inactive', at(60), at(45));
  insert.run('s-new', 'Recent', general, 'session', 'idle', 'inactive', at(60), at(2));
  insert.run('s-running', 'Old but running', general, 'session', 'running', 'inactive', at(60), at(45));
  insert.run('s-live', 'Old with live terminal', general, 'session', 'idle', 'running', at(60), at(45));
  insert.run('d-old', 'Old document', general, 'document', 'idle', 'inactive', at(60), at(45));
  insert.run('s-tab', 'Old in old project', 'old-tab', 'session', 'idle', 'inactive', at(80), at(70));
  insert.run('d-tab', 'Doc in old project', 'old-tab', 'document', 'idle', 'inactive', at(80), at(70));
  insert.run('s-busy-old', 'Old in busy project', 'busy-tab', 'session', 'idle', 'inactive', at(80), at(70));
  insert.run('s-busy-new', 'New in busy project', 'busy-tab', 'session', 'idle', 'inactive', at(80), at(1));

  for (const id of ['s-old', 's-new']) fs.mkdirSync(path.join(workspaces, id));
  const leftover = path.join(workspaces, 'gone-session');
  fs.mkdirSync(leftover);
  fs.writeFileSync(path.join(leftover, 'AGENTS.md'), 'left over\n');
  const tenDaysAgo = (now - 10 * DAY) / 1000;
  fs.utimesSync(leftover, tenDaysAgo, tenDaysAgo);
  fs.mkdirSync(path.join(workspaces, 'just-made'));
  fs.mkdirSync(path.join(workspaces, '.trash-something'));

  const found = maintenance.findCleanupCandidates(30, now, workspaces);
  const sessionIds = found.sessions.map((s: any) => s.id).sort();
  check('only old, idle CLI sessions are offered',
    JSON.stringify(sessionIds) === JSON.stringify(['s-busy-old', 's-old', 's-tab']), JSON.stringify(sessionIds));
  check('idle days are counted from the last change',
    found.sessions.find((s: any) => s.id === 's-old').idleDays === 45);
  check('an old project is offered with its sessions and documents',
    found.tabs.length === 1 && found.tabs[0].id === 'old-tab' &&
    JSON.stringify(found.tabs[0].sessionIds) === '["s-tab"]' && found.tabs[0].documents === 1,
    JSON.stringify(found.tabs));
  check('only old folders without a session are left over',
    JSON.stringify(found.folders.map((f: any) => f.name)) === '["gone-session"]', JSON.stringify(found.folders));
  check('a shorter age offers more', maintenance.findCleanupCandidates(1, now, workspaces).sessions.length === 5);

  // Folder details -------------------------------------------------------------
  const repo = path.join(workspaces, 's-old', 'checkout');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'first');
  fs.writeFileSync(path.join(repo, 'work.txt'), 'not committed\n');
  const risky = await maintenance.inspectFolder('s-old', workspaces);
  check('unsaved code and unpushed commits are found',
    risky.exists && risky.checkouts === 1 && risky.unsavedChanges && risky.unpushedCommits && !risky.checkFailed,
    JSON.stringify(risky));
  // AI Space's own stub .git (HEAD + config only) is not a code checkout.
  fs.mkdirSync(path.join(workspaces, 'gone-session', '.git'), { recursive: true });
  fs.writeFileSync(path.join(workspaces, 'gone-session', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.utimesSync(path.join(workspaces, 'gone-session'), tenDaysAgo, tenDaysAgo);
  const plain = await maintenance.inspectFolder('gone-session', workspaces);
  check('a plain folder has a size and no warnings',
    plain.exists && (plain.bytes ?? 0) > 0 && plain.checkouts === 0 && !plain.unsavedChanges && !plain.checkFailed, JSON.stringify(plain));
  const escape = await maintenance.inspectFolder('../outside', workspaces);
  check('folder names cannot leave the workspaces folder', !escape.exists);

  // Routes -----------------------------------------------------------------------
  const app = express();
  app.use(express.json());
  app.use(maintenance.createMaintenanceRouter({ workspacesRoot: () => workspaces }));
  app.use(createStatsRouter({
    workspacesDir: workspaces,
    resourceSample: () => sample({ disk: { freeBytes: 2 * GB, totalBytes: 500 * GB } }),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    const list = await request(port, 'GET', '/api/maintenance/cleanup?days=30');
    check('the cleanup list is served', list.status === 200 && list.body.sessions.length === 3);

    const prepared = await request(port, 'POST', '/api/maintenance/cleanup/prepare', {
      days: 30, sessionIds: ['s-old', 's-new'], tabIds: ['old-tab', 'busy-tab'], folders: ['gone-session', 's-new'],
    });
    check('prepare keeps only items that are still safe',
      JSON.stringify(prepared.body.sessionIds) === '["s-old"]' &&
      JSON.stringify(prepared.body.tabIds) === '["old-tab"]' &&
      JSON.stringify(prepared.body.folders) === '["gone-session"]' &&
      prepared.body.skipped.length === 3, JSON.stringify(prepared.body));
    check('prepare saves a database backup first',
      typeof prepared.body.backupPath === 'string' && fs.existsSync(prepared.body.backupPath) &&
      prepared.body.backupPath.startsWith(backups));

    const removed = await request(port, 'POST', '/api/maintenance/cleanup/folders', { folders: ['gone-session', 's-new', '../x'] });
    check('only left-over folders are deleted',
      JSON.stringify(removed.body.deleted) === '["gone-session"]' && removed.body.skipped.length === 2 &&
      !fs.existsSync(leftover) && fs.existsSync(path.join(workspaces, 's-new')), JSON.stringify(removed.body));

    const health = await request(port, 'GET', '/api/health');
    check('health carries the resource checks',
      health.status === 200 && health.body.alive === true && health.body.resources?.level === 'critical' &&
      health.body.resources.checks.some((c: any) => c.id === 'disk' && c.level === 'critical'),
      JSON.stringify(health.body));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Background delete --------------------------------------------------------------
  const big = path.join(workspaces, 'big');
  fs.mkdirSync(path.join(big, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(big, 'a', 'b', 'file.txt'), 'x');
  removeWorkspaceFolder(big);
  check('a deleted workspace disappears at once', !fs.existsSync(big));
  for (let i = 0; i < 50 && fs.readdirSync(workspaces).some((n) => n.startsWith('.trash-big')); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  check('and is then removed in the background', !fs.readdirSync(workspaces).some((n) => n.startsWith('.trash-big')));
}

main()
  .catch((error) => {
    failed++;
    console.error(error);
  })
  .finally(() => {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
    console.log(`\n${total - failed}/${total} maintenance checks passed`);
    process.exit(failed === 0 ? 0 : 1);
  });
