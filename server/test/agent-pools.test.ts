import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-agent-pools-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'agent-pools.db');

const { DEFAULT_AGENT_POOL_IDS } = require('../src/agents/agent-presets');
const { getDb } = require('../src/db/db');
const { createTab, getAllTabs, getTab, setTabAgents } = require('../src/projects/tabs');
const { createContainer } = require('../src/relationships/containers');
const { getAllAgents } = require('../src/agents/agents');

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function sameIds(actual: string[], expected: readonly string[]) {
  return [...actual].sort().join() === [...expected].sort().join();
}

try {
  const db = getDb();
  const roster = getAllAgents();
  check('all six built-in definitions remain available', roster.length === 6, String(roster.length));
  check('fresh defaults contain four general roles', DEFAULT_AGENT_POOL_IDS.length === 4);
  check(
    'fresh defaults exclude specialist roles',
    !DEFAULT_AGENT_POOL_IDS.includes('agent-debugger')
      && !DEFAULT_AGENT_POOL_IDS.includes('agent-devops')
  );

  const general = getAllTabs().find((tab: any) => tab.is_general === 1);
  check(
    'fresh General project starts with the basic pool',
    general?.agent_pool_mode === 'selected'
      && sameIds(general.agent_ids, DEFAULT_AGENT_POOL_IDS),
    JSON.stringify(general)
  );

  const project = createTab('Fresh project');
  check(
    'new projects start with the basic pool',
    project.agent_pool_mode === 'selected'
      && sameIds(project.agent_ids, DEFAULT_AGENT_POOL_IDS),
    JSON.stringify(project.agent_ids)
  );

  const withDevOps = [...DEFAULT_AGENT_POOL_IDS, 'agent-devops'];
  setTabAgents(project.id, withDevOps);
  const persisted = getTab(project.id);
  check(
    'an explicitly added agent persists in the project pool',
    persisted?.agent_pool_mode === 'selected' && sameIds(persisted.agent_ids, withDevOps),
    JSON.stringify(persisted?.agent_ids)
  );

  setTabAgents(project.id, ['agent-devops']);
  createContainer('Explicit pool', 'agent_pool', {}, project.id);
  const explicitPool = getTab(project.id);
  check(
    'creating a pool never replaces an existing explicit selection',
    explicitPool?.agent_pool_mode === 'selected'
      && explicitPool.agent_ids.join() === 'agent-devops',
    JSON.stringify(explicitPool?.agent_ids)
  );

  db.prepare(
    `INSERT INTO tabs (id, name, position, agent_pool_mode)
     VALUES ('legacy-unconfigured', 'Legacy unconfigured', 10, 'all')`
  ).run();
  createContainer('First visible pool', 'agent_pool', {}, 'legacy-unconfigured');
  const initializedPool = getTab('legacy-unconfigured');
  check(
    'a newly created pool on an unconfigured project starts with the basic roles',
    initializedPool?.agent_pool_mode === 'selected'
      && sameIds(initializedPool.agent_ids, DEFAULT_AGENT_POOL_IDS),
    JSON.stringify(initializedPool)
  );

  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} agent-pool checks passed`);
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
