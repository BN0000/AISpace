import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const root = path.join(
  process.cwd(),
  `.test-data-session-runtime-migration-${process.pid}`
);
fs.mkdirSync(root, { recursive: true });
const dbPath = path.join(root, 'legacy.db');

const legacy = new Database(dbPath);
legacy.exec(`
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    shell TEXT NOT NULL DEFAULT '/bin/zsh',
    copilot_session_id TEXT,
    copilot_workspace_id TEXT,
    copilot_app_managed INTEGER NOT NULL DEFAULT 0,
    terminal_window_id INTEGER,
    token TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'ask',
    no_ask_user INTEGER NOT NULL DEFAULT 0,
    active_permission_mode TEXT,
    active_no_ask_user INTEGER,
    position_x REAL NOT NULL DEFAULT 100,
    position_y REAL NOT NULL DEFAULT 100,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  INSERT INTO sessions
    (id, name, status, permission_mode, no_ask_user,
     active_permission_mode, active_no_ask_user)
  VALUES
    ('flow-only', 'Flow only', 'running', 'workspace_tools_network', 1,
     'workspace_tools_network', 1);

  INSERT INTO sessions
    (id, name, status, terminal_window_id, permission_mode, no_ask_user)
  VALUES
    ('mac-window', 'Mac window', 'waiting', 77, 'workspace_tools', 0);

  INSERT INTO sessions
    (id, name, status, copilot_app_managed, terminal_window_id,
     permission_mode, active_permission_mode, active_no_ask_user)
  VALUES
    ('app-chat', 'App chat', 'running', 1, 88,
     'full_access', 'full_access', 1);
`);
legacy.close();

process.env.CLI_MANAGER_DB_PATH = dbPath;
const { closeDb, getDb } = require('../src/db/db');
const db = getDb();

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const flowOnly = db.prepare(
  `SELECT terminal_runtime_state, terminal_launch_generation,
          active_permission_mode, active_no_ask_user
   FROM sessions WHERE id = 'flow-only'`
).get() as any;
check(
  'migration does not infer a native runtime from generic flow status',
  flowOnly.terminal_runtime_state === 'inactive'
    && flowOnly.terminal_launch_generation === 0
    && flowOnly.active_permission_mode === null
    && flowOnly.active_no_ask_user === null
);

const macWindow = db.prepare(
  `SELECT terminal_runtime_state, terminal_launch_generation,
          terminal_launch_started_at, active_permission_mode, active_no_ask_user
   FROM sessions WHERE id = 'mac-window'`
).get() as any;
check(
  'migration preserves verifiable Terminal.app identity as a startup generation',
  macWindow.terminal_runtime_state === 'starting'
    && macWindow.terminal_launch_generation === 1
    && typeof macWindow.terminal_launch_started_at === 'string'
    && macWindow.active_permission_mode === 'workspace_tools'
    && macWindow.active_no_ask_user === 0
);

const appChat = db.prepare(
  `SELECT terminal_window_id, terminal_runtime_state,
          active_permission_mode, active_no_ask_user
   FROM sessions WHERE id = 'app-chat'`
).get() as any;
check(
  'migration never treats an externally managed app chat as a native runtime',
  appChat.terminal_window_id === null
    && appChat.terminal_runtime_state === 'inactive'
    && appChat.active_permission_mode === null
    && appChat.active_no_ask_user === null
);

closeDb();
fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} session runtime migration checks passed`);
process.exit(failed === 0 ? 0 : 1);
