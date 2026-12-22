import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-app-sync-'));
process.env.CLI_MANAGER_DB_PATH = path.join(tmp, 'manager.db');
process.env.COPILOT_APP_DB_PATH = path.join(tmp, 'data.db');
process.env.COPILOT_SESSION_STORE_PATH = path.join(tmp, 'session-store.db');
process.env.CLI_MANAGER_SESSION_STATE_DIR = path.join(tmp, 'session-state');
fs.mkdirSync(
  path.join(process.env.CLI_MANAGER_SESSION_STATE_DIR, '22222222-2222-4222-8222-222222222222'),
  { recursive: true }
);
fs.writeFileSync(
  path.join(
    process.env.CLI_MANAGER_SESSION_STATE_DIR,
    '22222222-2222-4222-8222-222222222222',
    `inuse.${process.pid}.lock`
  ),
  ''
);

const app = new Database(process.env.COPILOT_APP_DB_PATH);
app.exec(`
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT, main_repo_path TEXT, tab_order INTEGER,
    last_opened_at TEXT, show_in_sidebar INTEGER
  );
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY, project_id TEXT, branch TEXT, session_id TEXT, archived_at TEXT
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, title TEXT, is_running INTEGER, updated_at TEXT, archived_at TEXT
  );
  CREATE TABLE workspace_side_chats (workspace_id TEXT, session_id TEXT);
  CREATE TABLE workspace_session_aliases (workspace_id TEXT, session_id TEXT);
  CREATE TABLE session_side_chats (parent_session_id TEXT, session_id TEXT);
  INSERT INTO projects VALUES ('project-1', 'Web App', '/repo/web-app', 0, '2026-01-01', 1);
  INSERT INTO workspaces VALUES ('workspace-1', 'project-1', 'main', '11111111-1111-4111-8111-111111111111', NULL);
  INSERT INTO sessions VALUES
    ('11111111-1111-4111-8111-111111111111', 'Primary chat', 1, '2026-01-02', NULL),
    ('22222222-2222-4222-8222-222222222222', 'Side chat', 0, '2026-01-03', NULL),
    ('33333333-3333-4333-8333-333333333333', 'General chat', 0, '2026-01-04', NULL);
  INSERT INTO workspace_side_chats VALUES ('workspace-1', '22222222-2222-4222-8222-222222222222');
`);
app.close();

const store = new Database(process.env.COPILOT_SESSION_STORE_PATH);
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, branch TEXT);
  INSERT INTO sessions VALUES
    ('11111111-1111-4111-8111-111111111111', 'Primary summary', 'main'),
    ('22222222-2222-4222-8222-222222222222', 'Side summary', 'main'),
    ('33333333-3333-4333-8333-333333333333', 'General summary', NULL);
`);
store.close();

const {
  copilotSessionUrl,
  readCopilotAppSnapshot,
  syncCopilotApp,
  watchCopilotAppChanges,
} = require('../src/cli/copilot-app-sync');
const { getDb } = require('../src/db/db');
const { DEFAULT_AGENT_POOL_IDS } = require('../src/agents/agent-presets');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const snapshot = readCopilotAppSnapshot();
check('reads visible Copilot projects', snapshot.projects.length === 1);
check('maps primary, side, and general chats', snapshot.chats.length === 3);
check(
  'maps the side chat to its project',
  snapshot.chats.find((chat: any) => chat.title === 'Side chat')?.projectId === 'project-1'
);
check(
  'leaves general chats on the general project',
  snapshot.chats.find((chat: any) => chat.title === 'General chat')?.projectId === null
);
check(
  'maps a live completed chat to waiting',
  snapshot.chats.find((chat: any) => chat.title === 'Side chat')?.status === 'waiting'
);

const result = syncCopilotApp('22222222-2222-4222-8222-222222222222', snapshot);
const db = getDb();
const projectTab = db.prepare(
  "SELECT id, name, copilot_project_path, agent_pool_mode FROM tabs WHERE copilot_project_id = 'project-1'"
).get() as any;
const imported = db.prepare(
  'SELECT id, name, status, tab_id, copilot_app_managed FROM sessions WHERE copilot_session_id = ?'
).all('11111111-1111-4111-8111-111111111111') as any[];
const general = db.prepare(
  `SELECT s.tab_id = t.id AS on_general
   FROM sessions s JOIN tabs t ON t.is_general = 1
   WHERE s.copilot_session_id = '33333333-3333-4333-8333-333333333333'`
).get() as any;

check('creates a project tab from the Copilot project', projectTab?.name === 'Web App');
check('retains the Copilot project path', projectTab?.copilot_project_path === '/repo/web-app');
const projectAgents = db.prepare(
  'SELECT agent_id FROM tab_agents WHERE tab_id = ? ORDER BY agent_id'
).all(projectTab.id).map((row: any) => row.agent_id);
check(
  'new Copilot projects receive the basic agent pool',
  projectTab?.agent_pool_mode === 'selected'
    && projectAgents.join() === [...DEFAULT_AGENT_POOL_IDS].sort().join()
);
check('imports each app chat once', imported.length === 1);
check('places project chats on the project tab', imported[0]?.tab_id === projectTab?.id);
check('syncs running state from Copilot', imported[0]?.status === 'running');
const waiting = db.prepare(
  'SELECT status FROM sessions WHERE copilot_session_id = ?'
).get('22222222-2222-4222-8222-222222222222') as any;
check('syncs completed live chats as waiting', waiting?.status === 'waiting');
check('marks mirrored sessions as Copilot-managed', imported[0]?.copilot_app_managed === 1);
check('places unassigned app chats on General', general?.on_general === 1);
check('returns the active manager node', typeof result.activeManagerSessionId === 'string');

const second = syncCopilotApp(null, snapshot);
check('repeated synchronization is idempotent', second.changed === false);

const statusSnapshot = {
  ...snapshot,
  chats: snapshot.chats.map((chat: any) =>
    chat.sessionId === '11111111-1111-4111-8111-111111111111'
      ? { ...chat, status: 'waiting' }
      : chat
  ),
};
const statusResult = syncCopilotApp(null, statusSnapshot);
check('identifies status-only changes', statusResult.structuralChanged === false);
check(
  'returns the manager session whose status changed',
  statusResult.statusChangedSessionIds.length === 1
    && statusResult.statusChangedSessionIds[0] === imported[0]?.id
);
check(
  'builds the supported Copilot deep link',
  copilotSessionUrl('11111111-1111-4111-8111-111111111111') ===
    'ghapp://sessions/11111111-1111-4111-8111-111111111111'
);
let rejected = false;
try {
  copilotSessionUrl('../bad');
} catch {
  rejected = true;
}
check('rejects unsafe session IDs', rejected);

async function checkWatcher() {
  const walPath = `${process.env.COPILOT_APP_DB_PATH}-wal`;
  fs.writeFileSync(walPath, '');
  let changes = 0;
  const observed: any[] = [];
  const watcher = watchCopilotAppChanges(
    (change: any) => { changes++; observed.push(change); },
    {
      appDbPath: process.env.COPILOT_APP_DB_PATH,
      sessionStateDir: process.env.CLI_MANAGER_SESSION_STATE_DIR,
      debounceMs: 10,
    }
  );

  await new Promise((resolve) => setTimeout(resolve, 25));
  fs.appendFileSync(walPath, 'change');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const eventPath = path.join(
    process.env.CLI_MANAGER_SESSION_STATE_DIR!,
    '22222222-2222-4222-8222-222222222222',
    'events.jsonl'
  );
  fs.appendFileSync(eventPath, '{"type":"assistant.turn_start"}\n');
  await new Promise((resolve) => setTimeout(resolve, 100));
  watcher.close();
  check('watches SQLite WAL changes without polling', changes >= 1, `got ${changes}`);
  check('reports app database changes distinctly',
    observed.some((change) => change.appChanged === true));
  check('reports the Copilot session whose event log changed',
    observed.some((change) =>
      change.copilotSessionIds.includes('22222222-2222-4222-8222-222222222222')
    ));
}

checkWatcher()
  .then(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${total - failed}/${total} Copilot app sync checks passed`);
    if (failed) process.exit(1);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
