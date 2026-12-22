import fs from 'fs';
import os from 'os';
import path from 'path';

// Point the server at a throwaway database before anything opens it
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-db-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { createSession } = require('../src/nodes/sessions/sessions');
const {
  createContextLink, canAccessCopilotSession, canSessionsRelate, getIncomingLinks,
  getAllContextLinks,
} = require('../src/relationships/context');
const {
  createContainer, getContainer, setSessionContainer, getContainerPeers,
  setSharedMemory, getSharedMemory, deleteSharedMemory,
  setAllowedSubagents, getAllowedSubagents, findAllowlistViolations,
} = require('../src/relationships/containers');
const { createTab, moveContainerToTab } = require('../src/projects/tabs');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const { getDb, closeDb } = require('../src/db/db');
const db = getDb();
const bind = (sessionId: string, copilotId: string) =>
  db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run(copilotId, sessionId);

// --- container membership implies access ---
const a = createSession('A');
const b = createSession('B');
const outsider = createSession('Outsider');
bind(a.id, 'copilot-a');
bind(b.id, 'copilot-b');
bind(outsider.id, 'copilot-out');

check('no access without any relationship', canAccessCopilotSession(b.id, 'copilot-a') === false);

const container = createContainer('Team', 'context');
setSessionContainer(a.id, container.id);
setSessionContainer(b.id, container.id);

check('container membership grants access', canAccessCopilotSession(b.id, 'copilot-a') === true);
check('access is mutual inside a container', canAccessCopilotSession(a.id, 'copilot-b') === true);
check('outsider still denied', canAccessCopilotSession(outsider.id, 'copilot-a') === false);
check('member cannot read an outsider', canAccessCopilotSession(a.id, 'copilot-out') === false);
check('peers listed for a member', getContainerPeers(a.id).join() === b.id, getContainerPeers(a.id).join());

// --- an explicit boundary beats container membership ---
createContextLink(a.id, b.id, 'boundary');
check('explicit boundary overrides container membership',
  canAccessCopilotSession(b.id, 'copilot-a') === false);
check('the other direction is unaffected',
  canAccessCopilotSession(a.id, 'copilot-b') === true);

// --- leaving the container revokes access ---
setSessionContainer(b.id, null);
check('leaving the container revokes access', canAccessCopilotSession(a.id, 'copilot-b') === false);

// --- every visual container kind accepts same-tab session membership ---
for (const kind of ['skills', 'agent_pool'] as const) {
  const specialized = createContainer(kind === 'skills' ? 'Skills' : 'Agent Pool', kind);
  const second = createContainer(kind === 'skills' ? 'Skills 2' : 'Agent Pool 2', kind);
  const member = createSession(`${kind} member`);
  bind(member.id, `copilot-${kind}`);
  check(`${kind} containers allow multiple instances`, second.id !== specialized.id);
  check(`${kind} containers hold sessions`, setSessionContainer(member.id, specialized.id) === true);
  check(
    `${kind} membership is persisted`,
    getContainerPeers(member.id).length === 0
      && (db.prepare('SELECT container_id FROM sessions WHERE id = ?').get(member.id) as any)
        .container_id === specialized.id
  );
}

// --- a session owns its own transcript regardless ---
check('a session can always read its own transcript',
  canAccessCopilotSession(a.id, 'copilot-a') === true);

// --- boundary containers isolate the group, not its members ---
const isolatedContainer = createContainer('Isolated Team', 'boundary');
const isolatedA = createSession('Isolated A');
const isolatedB = createSession('Isolated B');
setSessionContainer(isolatedA.id, isolatedContainer.id);
setSessionContainer(isolatedB.id, isolatedContainer.id);
bind(isolatedA.id, 'copilot-isolated-a');
bind(isolatedB.id, 'copilot-isolated-b');

check('members of one boundary container may relate',
  canSessionsRelate(isolatedA.id, isolatedB.id) === true);
check('a relationship cannot cross into a boundary container',
  canSessionsRelate(outsider.id, isolatedA.id) === false);
check('a relationship cannot cross out of a boundary container',
  canSessionsRelate(isolatedA.id, outsider.id) === false);

createContextLink(isolatedA.id, isolatedB.id, 'full_history');
check('internal boundary link grants transcript access',
  canAccessCopilotSession(isolatedB.id, 'copilot-isolated-a') === true);
check('internal boundary link appears as incoming context',
  getIncomingLinks(isolatedB.id).some((link: any) => link.source_session_id === isolatedA.id));

createContextLink(outsider.id, isolatedB.id, 'full_history');
check('stale cross-boundary link grants no transcript access',
  canAccessCopilotSession(isolatedB.id, 'copilot-out') === false);
check('stale cross-boundary link is omitted from incoming context',
  !getIncomingLinks(isolatedB.id).some((link: any) => link.source_session_id === outsider.id));

// --- shared memory ---
setSharedMemory(container.id, 'finding', 'the bug is in the poller', a.id);
let entries = getSharedMemory(container.id);
check('memory entry stored', entries.length === 1 && entries[0].value === 'the bug is in the poller');
check('memory records its author', entries[0].author_session_id === a.id);
check('container snapshots expose the live memory badge count',
  getContainer(container.id)?.memory_count === 1);

setSharedMemory(container.id, 'finding', 'actually it was the parser', b.id);
entries = getSharedMemory(container.id);
check('writing the same key updates in place', entries.length === 1, `len=${entries.length}`);
check('updated value is kept', entries[0].value === 'actually it was the parser');

check('memory entry deleted', deleteSharedMemory(container.id, 'finding') === true);
check('memory is empty after delete', getSharedMemory(container.id).length === 0);
check('memory badge count returns to zero after delete',
  getContainer(container.id)?.memory_count === 0);

// --- moving a whole container preserves internal links and reports only stranded links ---
const generalId = (db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string }).id;
const destination = createTab('Destination');
const movingContainer = createContainer('Moving', 'context', {}, generalId);
const movingA = createSession('Moving A', 0, 0, generalId);
const movingB = createSession('Moving B', 0, 0, generalId);
const staying = createSession('Staying', 0, 0, generalId);
setSessionContainer(movingA.id, movingContainer.id);
setSessionContainer(movingB.id, movingContainer.id);
const internalLink = createContextLink(movingA.id, movingB.id, 'full_history').link;
const strandedLink = createContextLink(movingA.id, staying.id, 'summary').link;
const moved = moveContainerToTab(movingContainer.id, destination.id);
check('container move returns a structured result', typeof moved === 'object' && !Array.isArray(moved));
if (typeof moved === 'object') {
  check('all container members move together',
    moved.movedSessionIds.length === 2 &&
      moved.movedSessionIds.includes(movingA.id) &&
      moved.movedSessionIds.includes(movingB.id));
  check('only cross-tab links are removed',
    moved.removedLinkIds.join() === strandedLink.id &&
      getAllContextLinks().some((link: any) => link.id === internalLink.id) &&
      !getAllContextLinks().some((link: any) => link.id === strandedLink.id));
}

// --- sub-agent allowlist ---
check('no allowlist means unrestricted', findAllowlistViolations([], ['anything']).length === 0);

setAllowedSubagents(a.id, ['explore', 'code-review']);
check('allowlist persisted', getAllowedSubagents(a.id).join() === 'code-review,explore',
  getAllowedSubagents(a.id).join());
check('permitted types are not violations',
  findAllowlistViolations(['explore', 'code-review'], ['explore']).length === 0);
check('disallowed type is reported',
  findAllowlistViolations(['explore'], ['explore', 'general-purpose']).join() === 'general-purpose');
check('violations are de-duplicated',
  findAllowlistViolations(['explore'], ['rogue', 'rogue']).length === 1);

setAllowedSubagents(a.id, []);
check('allowlist can be cleared', getAllowedSubagents(a.id).length === 0);

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n${total - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
