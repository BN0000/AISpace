import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-worktrees-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { getDb, closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createContainer, setSessionContainer } = require('../src/relationships/containers');
const {
  createContextLink,
  getIncomingLinks,
  canAccessCopilotSession,
} = require('../src/relationships/context');
const {
  chooseSharedWorktree,
  getWorktreeForSession,
  getWorktreeGroupSessionIds,
} = require('../src/relationships/worktrees');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const links = [
  { source_session_id: 'a', target_session_id: 'b', link_type: 'worktree' },
  { source_session_id: 'b', target_session_id: 'c', link_type: 'worktree' },
  { source_session_id: 'c', target_session_id: 'd', link_type: 'summary' },
  { source_session_id: 'a', target_session_id: 'e', link_type: 'boundary' },
];
check('worktree groups are undirected connected components',
  getWorktreeGroupSessionIds('c', links).join() === 'a,b,c',
  getWorktreeGroupSessionIds('c', links).join());

check('a session with no worktree links forms a singleton',
  getWorktreeGroupSessionIds('z', links).join() === 'z');

check('remote-only repos cannot resolve a filesystem worktree',
  chooseSharedWorktree([
    { id: 'gh', name: 'remote', repo_path: 'https://github.com/acme/repo', source: 'github', remote_url: null },
  ]).status === 'no_local_repo');

check('duplicate local repo attachments resolve to one path',
  chooseSharedWorktree([
    { id: 'one', name: 'repo', repo_path: '/repo', source: 'local', remote_url: null },
    { id: 'two', name: 'repo copy', repo_path: '/repo', source: 'local', remote_url: null },
  ]).worktreePath === '/repo');

check('multiple local repos are ambiguous',
  chooseSharedWorktree([
    { id: 'one', name: 'one', repo_path: '/repo-one', source: 'local', remote_url: null },
    { id: 'two', name: 'two', repo_path: '/repo-two', source: 'local', remote_url: null },
  ]).status === 'ambiguous_local_repos');

const db = getDb();
const tableSql = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type='table' AND name='context_links'"
).get().sql as string;
check('context_links CHECK admits worktree', tableSql.includes("'worktree'"));

const a = createSession('Worktree A');
const b = createSession('Worktree B');
const c = createSession('Worktree C');
db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run('copilot-a', a.id);
db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run('copilot-b', b.id);
createContextLink(a.id, b.id, 'worktree');
createContextLink(b.id, c.id, 'worktree');

const tab = db.prepare('SELECT tab_id FROM sessions WHERE id = ?').get(a.id) as { tab_id: string };
const repoPath = path.join(TMP, 'repo');
fs.mkdirSync(repoPath, { recursive: true });
db.prepare(
  `INSERT INTO repos (id, name, repo_path, source, remote_url, base_context)
   VALUES ('test-repo', 'Test Repo', ?, 'local', NULL, NULL)`
).run(repoPath);
db.prepare('INSERT INTO tab_repos (tab_id, repo_id) VALUES (?, ?)').run(tab.tab_id, 'test-repo');

const resolved = getWorktreeForSession(b.id);
check('database resolver finds the whole group',
  resolved.groupSessionIds.join() === [a.id, b.id, c.id].sort().join(),
  resolved.groupSessionIds.join());
check('database resolver derives the shared path from the local repo',
  resolved.status === 'resolved' && resolved.worktreePath === repoPath,
  `${resolved.status}:${resolved.worktreePath}`);

check('worktree link does not grant transcript access',
  canAccessCopilotSession(b.id, 'copilot-a') === false);
check('worktree link is not returned as incoming conversation context',
  getIncomingLinks(b.id).length === 0);

const isolated = createSession('Isolated');
const isolatedPeer = createSession('Isolated Peer');
const boundary = createContainer('Boundary', 'boundary');
setSessionContainer(isolated.id, boundary.id);
setSessionContainer(isolatedPeer.id, boundary.id);
createContextLink(a.id, isolated.id, 'worktree');
createContextLink(isolated.id, isolatedPeer.id, 'worktree');
const isolatedResolution = getWorktreeForSession(isolated.id);
check('boundary sessions share worktrees with peers inside the same container',
  isolatedResolution.linked === true &&
  isolatedResolution.groupSessionIds.join() === [isolated.id, isolatedPeer.id].sort().join());
check('boundary worktree groups exclude outside sessions',
  !isolatedResolution.groupSessionIds.includes(a.id));

const fk = db.pragma('foreign_key_check') as unknown[];
check('foreign_key_check is clean', fk.length === 0, `${fk.length}`);

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n${total - failed}/${total} worktree checks passed`);
if (failed) process.exit(1);
