import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-agent-pool-migration-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
const dbPath = path.join(root, 'legacy.db');

const legacy = new Database(dbPath);
legacy.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE tabs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    is_general INTEGER NOT NULL DEFAULT 0,
    context TEXT,
    copilot_project_id TEXT,
    copilot_project_path TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    color TEXT NOT NULL DEFAULT '#6366f1',
    persona TEXT,
    focus TEXT,
    style TEXT,
    is_merged INTEGER NOT NULL DEFAULT 0,
    is_builtin INTEGER NOT NULL DEFAULT 0,
    source_agent_ids TEXT
  );
  CREATE TABLE tab_agents (
    tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    PRIMARY KEY (tab_id, agent_id)
  );

  INSERT INTO tabs (id, name, position, is_general)
  VALUES
    ('legacy-all', 'General', 0, 1),
    ('legacy-selected', 'Existing project', 1, 0);
  INSERT INTO agents
    (id, name, description, color, persona, focus, style, is_builtin)
  VALUES
    ('agent-devops', 'DevOps', 'Existing specialist', '#8b5cf6', 'Operate.', 'Ship.', 'Carefully.', 1),
    ('agent-custom', 'Custom', 'User-defined agent', '#123456', 'Custom.', 'Custom.', 'Custom.', 0);
  INSERT INTO tab_agents (tab_id, agent_id)
  VALUES
    ('legacy-selected', 'agent-devops'),
    ('legacy-selected', 'agent-custom');
`);
legacy.close();

process.env.CLI_MANAGER_DB_PATH = dbPath;
const { getDb } = require('../src/db/db');
const { getTab } = require('../src/projects/tabs');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

try {
  const db = getDb();
  const legacyAll = getTab('legacy-all');
  const selected = getTab('legacy-selected');

  check(
    'an existing implicit full-roster pool remains full-roster',
    legacyAll?.agent_pool_mode === 'all' && legacyAll.agent_ids.length === 0,
    JSON.stringify(legacyAll)
  );
  check(
    'an existing explicit pool keeps every selected agent',
    selected?.agent_pool_mode === 'selected'
      && [...selected.agent_ids].sort().join() === 'agent-custom,agent-devops',
    JSON.stringify(selected?.agent_ids)
  );
  check(
    'migration does not delete user agent definitions',
    (db.prepare("SELECT COUNT(*) AS count FROM agents WHERE id = 'agent-custom'").get() as any)
      .count === 1
  );
  check(
    'migration does not delete project-agent rows',
    (db.prepare("SELECT COUNT(*) AS count FROM tab_agents WHERE tab_id = 'legacy-selected'")
      .get() as any).count === 2
  );

  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} agent-pool migration checks passed`);
  process.exit(failed === 0 ? 0 : 1);
} catch (error) {
  console.error(error);
  try {
    getDb().close();
  } catch {
  }
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
}
