import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-fork-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { getDb, closeDb } = require('../src/db/db');
const { createSession, forkSession, assignAgent, getSessionToken } = require('../src/nodes/sessions/sessions');
const {
  createContextLink, getAllContextLinks, getIncomingLinks, canAccessCopilotSession,
  getForkHistoryLimit,
} = require('../src/relationships/context');
const { createContainer, setSessionContainer, setAllowedSubagents, getAllowedSubagents } = require('../src/relationships/containers');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const db = getDb();
const source = createSession({
  name: 'Worker',
  posX: 100,
  posY: 120,
  permissionMode: 'workspace_tools_network',
  noAskUser: true,
});
const incomingPeer = createSession('Incoming');
const outgoingPeer = createSession('Outgoing');
const blockedPeer = createSession('Blocked');

assignAgent(source.id, 'agent-coder', 'primary');
assignAgent(source.id, 'agent-reviewer', 'sub');
setAllowedSubagents(source.id, ['explore', 'code-review']);
createContextLink(incomingPeer.id, source.id, 'summary');
createContextLink(source.id, outgoingPeer.id, 'full_history');
createContextLink(source.id, blockedPeer.id, 'boundary');
db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run('copilot-source', source.id);
db.prepare(
  `UPDATE sessions
   SET status = 'running', active_permission_mode = 'workspace_tools',
       active_no_ask_user = 0
   WHERE id = ?`
).run(source.id);

const forked = forkSession(source.id, {
  sourceCopilotSessionId: 'copilot-source',
  sourceMaxTurnIndex: 17,
});
check('fork succeeds', !!forked);
if (!forked) process.exit(1);

check('fork gets a distinct id', forked.session.id !== source.id);
check('fork name is derived from source', forked.session.name === 'Worker (Fork)', forked.session.name);
check('fork is placed nearby without overlapping the source',
  (Math.abs(forked.session.position_x - source.position_x) >= 260 ||
   Math.abs(forked.session.position_y - source.position_y) >= 170) &&
  Math.abs(forked.session.position_x - source.position_x) <= 600 &&
  Math.abs(forked.session.position_y - source.position_y) <= 600,
  `${forked.session.position_x},${forked.session.position_y}`);
check('fork starts idle with no Copilot binding',
  forked.session.status === 'idle'
  && forked.session.copilot_session_id === null
  && forked.session.terminal_runtime_state === 'inactive'
  && forked.session.terminal_launch_generation === 0
  && forked.session.terminal_runtime_id === null
  && forked.session.terminal_process_id === null);
check('fork preserves configured permissions but not active runtime permissions',
  forked.session.permission_mode === 'workspace_tools_network'
  && forked.session.no_ask_user === 1
  && forked.session.active_permission_mode === null
  && forked.session.active_no_ask_user === null);
check('fork gets a distinct access token',
  getSessionToken(forked.session.id) !== getSessionToken(source.id));
check('agent assignments are copied',
  forked.session.agents.map((a: any) => `${a.agent_id}:${a.role}`).sort().join() ===
    ['agent-coder:primary', 'agent-reviewer:sub'].join());
check('subagent policy is copied',
  getAllowedSubagents(forked.session.id).join() === 'code-review,explore');

const links = getAllContextLinks();
const has = (from: string, to: string, type: string) =>
  links.some((link: any) =>
    link.source_session_id === from &&
    link.target_session_id === to &&
    link.link_type === type
  );
check('incoming relationship is inherited',
  has(incomingPeer.id, forked.session.id, 'summary'));
check('outgoing relationship is inherited',
  has(forked.session.id, outgoingPeer.id, 'full_history'));
check('boundary relationship is inherited',
  has(forked.session.id, blockedPeer.id, 'boundary'));
check('source history becomes the branch point',
  has(source.id, forked.session.id, 'full_history'));
check('fork reports source history inheritance', forked.inheritedSourceHistory === true);
const originLink = links.find((link: any) =>
  link.source_session_id === source.id &&
  link.target_session_id === forked.session.id
);
check('branch point pins the source Copilot session',
  originLink?.source_copilot_session_id === 'copilot-source');
check('branch point pins the source turn cutoff',
  originLink?.max_turn_index === 17 && originLink?.is_fork_origin === 1);
db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?')
  .run('copilot-source-rebound', source.id);
const pinnedIncoming = getIncomingLinks(forked.session.id)
  .find((link: any) => link.is_fork_origin === 1);
check('source rebinding cannot move the fork branch point',
  pinnedIncoming?.copilot_session_id === 'copilot-source');
check('fork retains access to the pinned source transcript',
  canAccessCopilotSession(forked.session.id, 'copilot-source') === true);
check('fork history access carries the pinned cutoff',
  getForkHistoryLimit(forked.session.id, 'copilot-source') === 17);
check('affected targets include fork and outgoing peers',
  [forked.session.id, outgoingPeer.id, blockedPeer.id].every((id) =>
    forked.affectedTargetIds.includes(id)));

const container = createContainer('Isolated', 'boundary');
const isolated = createSession('Isolated Worker');
setSessionContainer(isolated.id, container.id);
db.prepare(
  `INSERT INTO context_links
    (id, source_session_id, target_session_id, link_type)
   VALUES ('stale-isolated-link', ?, ?, 'full_history')`
).run(incomingPeer.id, isolated.id);
const isolatedFork = forkSession(isolated.id)!;
check('isolated fork stays in its boundary container',
  isolatedFork.session.container_id === container.id);
check('isolated fork does not inherit source history',
  isolatedFork.inheritedSourceHistory === false &&
  !has(isolated.id, isolatedFork.session.id, 'full_history'));
check('isolated fork copies no stale relationships',
  !getAllContextLinks().some((link: any) =>
    link.source_session_id === isolatedFork.session.id ||
    link.target_session_id === isolatedFork.session.id));

const secondFork = forkSession(source.id)!;
check('fork names remain unambiguous',
  secondFork.session.name === 'Worker (Fork) 2', secondFork.session.name);
check('repeated fork does not connect sibling forks',
  !getAllContextLinks().some((link: any) =>
    (link.source_session_id === secondFork.session.id &&
     link.target_session_id === forked.session.id) ||
    (link.source_session_id === forked.session.id &&
     link.target_session_id === secondFork.session.id)));

const smallBoundary = createContainer(
  'Small Boundary',
  'boundary',
  { position_x: 500, position_y: 500, width: 200, height: 160 }
);
const edgeSession = createSession('At Edge', 680, 640);
setSessionContainer(edgeSession.id, smallBoundary.id);
const edgeFork = forkSession(edgeSession.id)!;
check('fork position remains geometrically inside its container',
  edgeFork.session.position_x >= smallBoundary.position_x &&
  edgeFork.session.position_x <= smallBoundary.position_x + smallBoundary.width &&
  edgeFork.session.position_y >= smallBoundary.position_y &&
  edgeFork.session.position_y <= smallBoundary.position_y + smallBoundary.height,
  `${edgeFork.session.position_x},${edgeFork.session.position_y}`);

const skillsContainer = createContainer(
  'Skills',
  'skills',
  { position_x: 800, position_y: 800, width: 300, height: 200 }
);
const skilledSession = createSession('Skilled Worker', 840, 840);
setSessionContainer(skilledSession.id, skillsContainer.id);
const skilledFork = forkSession(skilledSession.id)!;
check('fork stays inside a skills container',
  skilledFork.session.container_id === skillsContainer.id);

check('missing source returns null', forkSession('missing') === null);

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n${total - failed}/${total} session fork checks passed`);
if (failed) process.exit(1);
