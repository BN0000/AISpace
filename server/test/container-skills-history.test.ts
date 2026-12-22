import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-container-skills-history-${process.pid}`);
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'test.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');
process.env.CLI_MANAGER_FLOW_DIR = path.join(root, 'flows');

const { getDb, closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createSkill } = require('../src/instructions/skills');
const {
  createContainer,
  getContainer,
  setSessionContainer,
  containerSupportsSharedMemory,
  setContainerSkills,
  getContainerSkills,
  getSkillsForContainerSession,
} = require('../src/relationships/containers');
const { createContextLink, canAccessCopilotSession, getContainerSources } = require('../src/relationships/context');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const db = getDb();
const bind = (sessionId: string, copilotId: string) =>
  db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run(copilotId, sessionId);

const skillA = createSkill({ name: 'Debugger', description: 'Find bugs', content: 'Debug carefully.' });
const skillB = createSkill({ name: 'Reviewer', description: 'Review code', content: 'Review thoroughly.' });
const skillContainer = createContainer('Skill Box', 'skills');
const skillSession = createSession('Skill session');
setSessionContainer(skillSession.id, skillContainer.id);

setContainerSkills(skillContainer.id, [skillB.id, 'missing-skill', skillA.id, skillA.id]);
const attached = getContainerSkills(skillContainer.id).map((skill: any) => skill.id);
check('skills container exposes attached skills in name order', attached.join() === `${skillA.id},${skillB.id}`, attached.join());
check('container snapshots include skill ids', getContainer(skillContainer.id).skill_ids.join() === attached.join());
check('sessions inside a skills container inherit its skills',
  getSkillsForContainerSession(skillSession.id).map((skill: any) => skill.id).join() === attached.join());

const contextContainer = createContainer('Context Box', 'context');
const boundaryContainer = createContainer('Boundary Box', 'boundary');
const historyContainer = createContainer('History Box', 'history');
check('context containers support shared memory', containerSupportsSharedMemory(contextContainer) === true);
check('skills containers do not support shared memory', containerSupportsSharedMemory(skillContainer) === false);
check('boundary containers do not support shared memory', containerSupportsSharedMemory(boundaryContainer) === false);
check('history containers do not support shared memory', containerSupportsSharedMemory(historyContainer) === false);

const historyA = createSession('History A');
const historyB = createSession('History B');
bind(historyA.id, 'copilot-history-a');
bind(historyB.id, 'copilot-history-b');
setSessionContainer(historyA.id, historyContainer.id);
setSessionContainer(historyB.id, historyContainer.id);
const sourcesForA = getContainerSources(historyA.id);
const sourcesForB = getContainerSources(historyB.id);
check('history container gives A a full-history source for B',
  sourcesForA.some((link: any) => link.source_session_id === historyB.id && link.link_type === 'full_history'));
check('history container gives B a full-history source for A',
  sourcesForB.some((link: any) => link.source_session_id === historyA.id && link.link_type === 'full_history'));
check('history container full-history source grants transcript access',
  canAccessCopilotSession(historyB.id, 'copilot-history-a') === true);

createContextLink(historyA.id, historyB.id, 'boundary');
check('explicit boundary still blocks history-container sharing',
  canAccessCopilotSession(historyB.id, 'copilot-history-a') === false);
check('explicit boundary suppresses the implicit history source',
  !getContainerSources(historyB.id).some((link: any) => link.source_session_id === historyA.id));

const isolatedA = createSession('Isolated A');
const isolatedB = createSession('Isolated B');
bind(isolatedA.id, 'copilot-isolated-a');
bind(isolatedB.id, 'copilot-isolated-b');
setSessionContainer(isolatedA.id, boundaryContainer.id);
setSessionContainer(isolatedB.id, boundaryContainer.id);
check('boundary containers do not create implicit sources', getContainerSources(isolatedB.id).length === 0);
check('boundary containers still block inherited transcript access',
  canAccessCopilotSession(isolatedB.id, 'copilot-isolated-a') === false);

const indexSource = fs.readFileSync(path.join(process.cwd(), 'src/index.ts'), 'utf8');
check('direct memory routes reject unsupported container kinds',
  indexSource.includes("app.get('/api/containers/:id/memory'") &&
  indexSource.includes('!containerSupportsSharedMemory(container)'));
check('agent memory route rejects unsupported container kinds',
  indexSource.includes('This session belongs to a container that does not expose shared memory.'));

closeDb();
fs.rmSync(root, { recursive: true, force: true });

console.log(`\n${total - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
