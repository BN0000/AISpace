import fs from 'fs';
import path from 'path';

const TMP = path.join(process.cwd(), '.test-artifacts', `ai-space-agents-${process.pid}`);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const {
  getAllAgents, getAgent, mergeAgents, deleteAgent, isMergeError, agentSlug, blendColors,
  createAgent, updateAgent,
} = require('../src/agents/agents');
const { closeDb } = require('../src/db/db');
const { getPrimaryAgentSlug, prepareSessionWorkspace } = require('../src/nodes/sessions/session-workspace');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

// --- built-in personas now live in the database ---
const builtins = getAllAgents();
check('six built-in agents seeded', builtins.length === 6, String(builtins.length));
const coder = getAgent('agent-coder');
check('built-in carries a persona from the DB', !!coder.persona, String(coder.persona));
check('built-in carries focus and style', !!coder.focus && !!coder.style);
check('built-in is not marked merged', coder.is_merged === 0);

// --- merging ---
const merged = mergeAgents(['agent-coder', 'agent-reviewer']);
check('merge succeeds', !isMergeError(merged), JSON.stringify(merged));
check('default name joins the sources', merged.name === 'Coder + Reviewer', merged.name);
check('merged agent is flagged', merged.is_merged === 1);
check('merged persona names both roles',
  merged.persona.includes('Coder') && merged.persona.includes('Reviewer'), merged.persona);
check('merged focus keeps both source focuses',
  merged.focus.includes('Coder') && merged.focus.includes('Reviewer'), merged.focus);
check('merged style keeps both source styles',
  merged.style.includes('Coder') && merged.style.includes('Reviewer'));
check('sources are recorded', merged.sources.length === 2,
  JSON.stringify(merged.sources));
check('colour is blended, not copied',
  merged.color !== coder.color && /^#[0-9a-f]{6}$/.test(merged.color), merged.color);
check('merged agent appears in the roster', getAllAgents().length === 7);

// --- the slug used to launch must match the slug used for the file ---
const slug = agentSlug(merged.name);
check('slug drops characters illegal in a flag', slug === 'coder-reviewer', slug);
const primarySlug = getPrimaryAgentSlug([
  { name: merged.name, description: null, role: 'primary' },
]);
check('launch slug matches file slug', primarySlug === slug, `${primarySlug} vs ${slug}`);

const wsDir = prepareSessionWorkspace(
  'agent-test-session',
  'Merge Test',
  [{
    name: merged.name, description: merged.description, role: 'primary',
    persona: merged.persona, focus: merged.focus, style: merged.style,
  }],
  'tok',
);
const agentFile = path.join(wsDir, '.github', 'agents', `${slug}.agent.md`);
check('agent file is written at the launch slug', fs.existsSync(agentFile), agentFile);
const body = fs.existsSync(agentFile) ? fs.readFileSync(agentFile, 'utf8') : '';
check('agent file contains the merged persona', body.includes('combined'), body.slice(0, 120));
check('agent file contains both source focuses',
  body.includes('Coder') && body.includes('Reviewer'));
fs.rmSync(wsDir, { recursive: true, force: true });

// --- validation ---
check('merging one agent is rejected',
  isMergeError(mergeAgents(['agent-coder'])), JSON.stringify(mergeAgents(['agent-coder'])));
check('duplicate ids collapse and are rejected as one',
  isMergeError(mergeAgents(['agent-coder', 'agent-coder'])));
check('unknown agent id is rejected',
  isMergeError(mergeAgents(['agent-coder', 'agent-nope'])));

// --- merging a merged agent flattens ---
const nested = mergeAgents([merged.id, 'agent-devops']);
check('a merged agent can itself be merged', !isMergeError(nested), JSON.stringify(nested));
check('nested merge keeps the original text',
  nested.focus.includes('Coder') && nested.focus.includes('DevOps'), nested.focus);

// --- name collisions get distinct ids ---
const again = mergeAgents(['agent-coder', 'agent-reviewer']);
check('a repeated merge gets a distinct id', again.id !== merged.id, `${again.id} vs ${merged.id}`);

const named = mergeAgents(['agent-planner', 'agent-devops'], 'Release Captain');
check('custom name is honoured', named.name === 'Release Captain', named.name);
check('custom name drives the id', named.id === 'agent-release-captain', named.id);

// --- creating and editing custom agents ---
const custom = createAgent({
  name: 'Security',
  description: 'Threat modelling',
  color: '#ec4899',
  persona: 'You are a security agent.',
  focus: 'Find exploitable flaws.',
  style: 'Be specific about impact.',
});
check('custom agent created', custom.name === 'Security' && custom.id === 'agent-security', custom.id);
check('custom agent is neither built-in nor merged',
  custom.is_builtin === 0 && custom.is_merged === 0);
check('custom persona stored', custom.persona === 'You are a security agent.');

const defaulted = createAgent({ name: 'Scribe' });
check('persona defaults from the name when omitted',
  defaulted.persona === 'You are a Scribe agent.', String(defaulted.persona));

const renamed = updateAgent(custom.id, { name: 'AppSec', focus: 'Threat models and fixes.' });
check('agent can be renamed', renamed.name === 'AppSec', renamed.name);
check('edit updates only the given fields',
  renamed.persona === 'You are a security agent.' && renamed.focus === 'Threat models and fixes.',
  `${renamed.persona} / ${renamed.focus}`);
check('renaming changes the launch slug', agentSlug(renamed.name) === 'appsec',
  agentSlug(renamed.name));

// built-ins are editable but never deletable
const tunedBuiltin = updateAgent('agent-coder', { persona: 'You are a pragmatic coder.' });
check('built-in persona can be tuned',
  tunedBuiltin.persona === 'You are a pragmatic coder.', String(tunedBuiltin.persona));
check('tuning a built-in does not unmark it', tunedBuiltin.is_builtin === 1);
const renamedBuiltin = updateAgent('agent-coder', {
  name: 'Pragmatic Coder',
  description: 'Tuned built-in coding agent',
  color: '#123456',
});
check('built-in editable fields can be updated',
  renamedBuiltin.name === 'Pragmatic Coder' &&
  renamedBuiltin.description === 'Tuned built-in coding agent' &&
  renamedBuiltin.color === '#123456',
  `${renamedBuiltin.name} / ${renamedBuiltin.description} / ${renamedBuiltin.color}`);
check('renaming a built-in does not change its permanent id',
  renamedBuiltin.id === 'agent-coder', renamedBuiltin.id);
check('built-in still cannot be deleted', deleteAgent('agent-coder') === 'builtin');

check('custom agents can be deleted', deleteAgent(defaulted.id) === 'deleted');
check('editing an unknown agent returns null', updateAgent('agent-nope', { name: 'x' }) === null);

// --- deletion rules ---
check('merged agents can be deleted', deleteAgent(named.id) === 'deleted');
check('deleting an unknown agent reports not_found', deleteAgent('agent-nope') === 'not_found');
check('deleting a source leaves the composite intact',
  getAgent(merged.id).focus.includes('Coder'));
const sourceIdsBeforeEdit = getAgent(merged.id).source_agent_ids;
const editedMerged = updateAgent(merged.id, {
  name: 'Delivery Pair',
  color: '#abcdef',
  persona: 'You are a delivery pair.',
});
check('editing a merged agent preserves source ids',
  editedMerged.source_agent_ids === sourceIdsBeforeEdit, String(editedMerged.source_agent_ids));
check('editing a merged agent keeps source records visible',
  editedMerged.sources.length === 2 &&
  editedMerged.sources.some((source) => source.id === 'agent-coder') &&
  editedMerged.sources.some((source) => source.id === 'agent-reviewer'),
  JSON.stringify(editedMerged.sources));
check('editing a merged agent updates only requested presentation fields',
  editedMerged.name === 'Delivery Pair' &&
  editedMerged.color === '#abcdef' &&
  editedMerged.persona === 'You are a delivery pair.' &&
  editedMerged.is_merged === 1);

// --- colour blending ---
check('blend averages two colours', blendColors(['#000000', '#ffffff']) === '#808080',
  blendColors(['#000000', '#ffffff']));
check('blend ignores malformed colours', /^#[0-9a-f]{6}$/.test(blendColors(['nope', '#ff0000'])));

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n${total - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
