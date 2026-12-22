import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-link-migration-'));
const dbPath = path.join(TMP, 'test.db');

const legacy = new Database(dbPath);
legacy.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE containers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('context', 'boundary', 'skills', 'agent_pool')),
    color TEXT NOT NULL DEFAULT '#6366f1',
    position_x REAL NOT NULL DEFAULT 40, position_y REAL NOT NULL DEFAULT 40,
    width REAL NOT NULL DEFAULT 520, height REAL NOT NULL DEFAULT 360,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    container_id TEXT REFERENCES containers(id) ON DELETE SET NULL
  );
  CREATE TABLE shared_memory (
    id TEXT PRIMARY KEY, container_id TEXT NOT NULL REFERENCES containers(id) ON DELETE CASCADE,
    key TEXT NOT NULL, value TEXT NOT NULL,
    author_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(container_id, key)
  );
  CREATE TABLE context_links (
    id TEXT PRIMARY KEY,
    source_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    target_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    link_type TEXT NOT NULL DEFAULT 'full_history'
      CHECK(link_type IN ('full_history', 'summary', 'boundary', 'worktree')),
    source_copilot_session_id TEXT,
    max_turn_index INTEGER,
    is_fork_origin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(source_session_id, target_session_id)
  );
  INSERT INTO containers (id, name, kind) VALUES ('team', 'Legacy team', 'context');
  INSERT INTO sessions (id, container_id) VALUES ('source', 'team'), ('target', 'team');
  INSERT INTO shared_memory (id, container_id, key, value, author_session_id)
    VALUES ('note', 'team', 'decision', 'Keep this note.', 'source');
  INSERT INTO context_links
    (id, source_session_id, target_session_id, link_type, source_copilot_session_id, max_turn_index, is_fork_origin)
  VALUES ('existing', 'source', 'target', 'full_history', 'original-conversation', 17, 1);
`);
legacy.close();

process.env.CLI_MANAGER_DB_PATH = dbPath;
const { getDb, closeDb } = require('../src/db/db');
const db = getDb();

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const tableSql = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'context_links'"
).get().sql as string;
check('legacy pair uniqueness is migrated to named type uniqueness',
  /UNIQUE\s*\(\s*source_session_id\s*,\s*target_session_id\s*,\s*link_type\s*,\s*custom_name\s*\)/i.test(tableSql));
check('existing relationships survive migration',
  db.prepare("SELECT COUNT(*) AS count FROM context_links WHERE id = 'existing'").get().count === 1);

db.prepare(`
  INSERT INTO context_links (id, source_session_id, target_session_id, link_type)
  VALUES ('second', 'source', 'target', 'summary')
`).run();
check('a second type can be inserted after migration',
  db.prepare('SELECT COUNT(*) AS count FROM context_links').get().count === 2);
check('foreign keys remain valid', (db.pragma('foreign_key_check') as unknown[]).length === 0);
check('container membership survives the table rebuild',
  db.prepare("SELECT container_id FROM sessions WHERE id = 'source'").get().container_id === 'team');
check('shared notes and authors survive the table rebuild',
  db.prepare("SELECT value || ':' || author_session_id AS note FROM shared_memory WHERE id = 'note'").get().note === 'Keep this note.:source');
const original = db.prepare("SELECT * FROM context_links WHERE id = 'existing'").get();
check('pinned fork metadata is preserved',
  original.source_copilot_session_id === 'original-conversation' && original.max_turn_index === 17 && original.is_fork_origin === 1);
const { createContainer } = require('../src/relationships/containers');
const custom = createContainer('Custom team', 'custom', { custom_definition: 'Work together.' });
check('custom containers can be created after migration', custom.color === '#ffffff');
const { createContextLink } = require('../src/relationships/context');
createContextLink('source', 'target', 'custom', { name: 'Review', definition: 'Review findings.' });
createContextLink('source', 'target', 'custom', { name: 'Audit', definition: 'Audit assumptions.' });
check('different named custom relationships coexist after migration',
  db.prepare("SELECT COUNT(*) AS count FROM context_links WHERE link_type = 'custom'").get().count === 2);
check('foreign-key enforcement is restored', db.pragma('foreign_keys', { simple: true }) === 1);

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} context link migration checks passed`);
process.exit(failed === 0 ? 0 : 1);
