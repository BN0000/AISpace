import fs from 'fs';
import http from 'http';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-system-${process.pid}`);
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'system.db');
process.env.CLI_MANAGER_BACKUP_DIR = path.join(root, 'backups');
process.env.CLI_MANAGER_DATA_DIR = path.join(root, 'data');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');

const express = require('express');
const { getDb, closeDb } = require('../src/db/db');
const system = require('../src/system/system-admin');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

async function main() {
  console.log('\nSystem settings (restart, backups, info)\n');

  check('tsx watch parent means watch restart', system.detectLaunchMode('node /x/node_modules/.bin/tsx watch src/index.ts', 'darwin') === 'watch');
  check('node --watch parent means watch restart', system.detectLaunchMode('node --watch dist/index.js', 'linux') === 'watch');
  check('a shell parent means direct restart', system.detectLaunchMode('-zsh', 'darwin') === 'direct');
  check('Windows cannot restart itself', system.detectLaunchMode('tsx watch src/index.ts', 'win32') === 'unsupported');

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO sessions (id, name, status, created_at, updated_at) VALUES ('s1', 'Captain', 'idle', ?, ?)").run(now, now);
  db.prepare("INSERT INTO captain_turns (id, session_id, question, status, created_at) VALUES ('t1', 's1', 'Who knows X?', 'running', ?)").run(now);
  const soon = new Date(Date.now() + 60_000).toISOString();
  const later = new Date(Date.now() + 60 * 60_000).toISOString();
  db.prepare(`INSERT INTO scheduled_agents (id, name, instructions, schedule_kind, interval_minutes, enabled, next_run_at, created_at, updated_at)
    VALUES ('a1', 'Soon agent', 'go', 'interval', 5, 1, ?, ?, ?), ('a2', 'Later agent', 'go', 'interval', 60, 1, ?, ?, ?), ('a3', 'Off agent', 'go', 'interval', 5, 0, ?, ?, ?)`)
    .run(soon, now, now, later, now, now, soon, now, now);

  const work = system.busyWork();
  check('running captain answer counts as busy', work.busy.length === 1 && work.busy[0].key === 'captain' && work.busy[0].count === 1, JSON.stringify(work.busy));
  check('only enabled agents due within minutes are listed', work.dueSoon.length === 1 && work.dueSoon[0].name === 'Soon agent', JSON.stringify(work.dueSoon));

  const restarts: string[] = [];
  const opened: string[] = [];
  const app = express();
  app.use(express.json());
  app.use(system.createSystemRouter({ launchMode: () => 'direct', restart: (mode: string) => restarts.push(mode), openFolder: (dir: string) => opened.push(dir) }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
  };

  try {
    const info = await call('GET', '/api/system/info');
    check('info reports this process', info.status === 200 && info.body.pid === process.pid && info.body.launch === 'direct' && info.body.canRestart === true, JSON.stringify(info.body));
    check('info lists the database and backup folders', info.body.paths.database === process.env.CLI_MANAGER_DB_PATH && info.body.paths.backups === process.env.CLI_MANAGER_BACKUP_DIR);

    const blocked = await call('POST', '/api/system/restart', {});
    check('restart is refused while work is running', blocked.status === 409 && blocked.body.busy?.[0]?.key === 'captain', JSON.stringify(blocked.body));
    check('a refused restart does nothing', restarts.length === 0);

    const forced = await call('POST', '/api/system/restart', { force: true });
    check('restart anyway is accepted', forced.status === 202 && forced.body.launch === 'direct', JSON.stringify(forced.body));
    await new Promise((resolve) => setTimeout(resolve, 450));
    check('restart runs after the answer is sent', restarts.join() === 'direct', restarts.join());
    const again = await call('POST', '/api/system/restart', { force: true });
    check('a second restart while restarting is refused', again.status === 409);
    check('info shows restarting', (await call('GET', '/api/system/info')).body.restarting === true);

    const backup = await call('POST', '/api/system/backup');
    check('back up now writes a copy', backup.status === 201 && fs.existsSync(backup.body.path) && backup.body.bytes > 0, JSON.stringify(backup.body));
    const Database = require('better-sqlite3');
    const copy = new Database(backup.body.path, { readonly: true });
    check('the backup holds the data', (copy.prepare("SELECT name FROM scheduled_agents WHERE id = 'a1'").get() as { name: string })?.name === 'Soon agent');
    copy.close();
    check('the backup is one self-contained file', !fs.existsSync(`${backup.body.path}-wal`) && !fs.existsSync(`${backup.body.path}-shm`));
    const list = await call('GET', '/api/system/backups');
    check('backups are listed', list.body.backups.some((entry: { name: string }) => entry.name === backup.body.name));

    const dir = process.env.CLI_MANAGER_BACKUP_DIR as string;
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(dir, `cli-manager-manual-2000-01-${String(i + 1).padStart(2, '0')}.db`), 'x');
    fs.writeFileSync(path.join(dir, 'cli-manager-before-cleanup-x.db'), 'x');
    await call('POST', '/api/system/backup');
    const manual = fs.readdirSync(dir).filter((name) => name.startsWith('cli-manager-manual-'));
    check('only the newest 10 manual backups are kept', manual.length === 10 && manual.includes(backup.body.name), String(manual.length));
    check('other backups are left alone', fs.existsSync(path.join(dir, 'cli-manager-before-cleanup-x.db')));

    const open = await call('POST', '/api/system/open-folder', { folder: 'data' });
    check('open folder opens a known folder', open.status === 200 && opened[0] === process.env.CLI_MANAGER_DATA_DIR, JSON.stringify(open.body));
    const bad = await call('POST', '/api/system/open-folder', { folder: '/etc' });
    check('open folder refuses other paths', bad.status === 400 && opened.length === 1);
  } finally {
    server.close();
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`\n${total - failed}/${total} passed\n`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
