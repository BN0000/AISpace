import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-copilot-store-'));
process.env.HOME = TMP;
const copilotDir = path.join(TMP, '.copilot');
process.env.COPILOT_HOME = copilotDir;
fs.mkdirSync(copilotDir, { recursive: true });
const store = new Database(path.join(copilotDir, 'session-store.db'));
store.exec(`
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    summary TEXT,
    cwd TEXT,
    repository TEXT,
    branch TEXT,
    created_at TEXT,
    updated_at TEXT
  );
  CREATE TABLE turns (
    session_id TEXT,
    turn_index INTEGER,
    user_message TEXT,
    assistant_response TEXT,
    timestamp TEXT
  );
`);
store.prepare(
  `INSERT INTO sessions
    (id, summary, cwd, repository, branch, created_at, updated_at)
   VALUES ('session-1', 'Test', '/tmp', NULL, NULL, 'now', 'now')`
).run();
const insert = store.prepare(
  `INSERT INTO turns
    (session_id, turn_index, user_message, assistant_response, timestamp)
   VALUES ('session-1', ?, ?, ?, ?)`
);
for (let index = 0; index < 12; index++) {
  insert.run(index, `user ${index}`, `assistant ${index}`, `2026-01-01T00:${String(index).padStart(2, '0')}:00Z`);
}
store.close();

const {
  getCopilotSessionTurns, getCopilotSessionTurnCount, getCopilotSessionMaxTurnIndex,
} = require('../src/cli/copilot-store');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const oldest = getCopilotSessionTurns('session-1', 4);
check('default history window remains oldest-first',
  oldest.map((turn: any) => turn.turn_index).join() === '0,1,2,3');

const newest = getCopilotSessionTurns('session-1', 4, null, true);
check('newest history window includes the latest turns',
  newest.map((turn: any) => turn.turn_index).join() === '8,9,10,11',
  newest.map((turn: any) => turn.turn_index).join());

const cutoff = getCopilotSessionTurns('session-1', 4, 7, true);
check('newest history window respects a fork cutoff',
  cutoff.map((turn: any) => turn.turn_index).join() === '4,5,6,7',
  cutoff.map((turn: any) => turn.turn_index).join());
check('turn count reports the full transcript', getCopilotSessionTurnCount('session-1') === 12);
check('turn count respects a fork cutoff', getCopilotSessionTurnCount('session-1', 7) === 8);
check('max turn index is available for fork validation', getCopilotSessionMaxTurnIndex('session-1') === 11);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} Copilot store checks passed`);
if (failed) process.exit(1);
