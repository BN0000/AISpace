import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-project-templates-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'templates.db');

const { getDb } = require('../src/db/db');
const {
  ProjectTemplateError,
  copyProject,
  createProjectFromTemplate,
  listProjectTemplates,
  saveProjectTemplate,
} = require('../src/projects/project-templates');

let failed = 0;
let total = 0;
const expectedAgentIds = ['agent-debugger', 'agent-devops'];
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function verifyClone(sourceTabId: string, clone: any, label: string) {
  const db = getDb();
  const sourceSessions = db.prepare(
    'SELECT * FROM sessions WHERE tab_id = ? ORDER BY name'
  ).all(sourceTabId) as any[];
  const clonedSessions = db.prepare(
    'SELECT * FROM sessions WHERE tab_id = ? ORDER BY name'
  ).all(clone.tab.id) as any[];

  check(`${label}: creates fresh session records`, clonedSessions.length === 2);
  check(
    `${label}: never reuses source session ids`,
    clonedSessions.every((session) => !sourceSessions.some((source) => source.id === session.id))
  );
  check(
    `${label}: resets transient session runtime state`,
    clonedSessions.every((session) =>
      session.status === 'idle'
      && session.copilot_session_id === null
      && session.copilot_workspace_id === null
      && session.terminal_window_id === null
      && session.terminal_runtime_state === 'inactive'
      && session.terminal_launch_generation === 0
      && session.terminal_launch_started_at === null
      && session.terminal_runtime_id === null
      && session.terminal_process_id === null
      && session.terminal_process_started_at === null
      && session.copilot_app_managed === 0
      && session.active_permission_mode === null
      && session.active_no_ask_user === null
    )
  );
  check(
    `${label}: preserves configured permissions without copying active launch state`,
    clonedSessions.every((session) => {
      const source = sourceSessions.find((candidate) => candidate.name === session.name);
      return source
        && session.permission_mode === source.permission_mode
        && session.no_ask_user === source.no_ask_user
        && session.active_permission_mode === null
        && session.active_no_ask_user === null;
    })
  );
  check(
    `${label}: assigns fresh authentication tokens`,
    clonedSessions.every((session) =>
      session.token && !sourceSessions.some((source) => source.token === session.token)
    )
  );

  const clonedContainer = db.prepare(
    'SELECT * FROM containers WHERE tab_id = ?'
  ).get(clone.tab.id) as any;
  check(
    `${label}: preserves container geometry and custom definition`,
    clonedContainer
      && clonedContainer.id !== 'source-container'
      && clonedContainer.position_x === 44
      && clonedContainer.width === 640
      && clonedContainer.custom_definition === 'Share only reviewed findings'
  );
  check(
    `${label}: remaps container membership`,
    clonedSessions.find((session) => session.name === 'Architect')?.container_id === clonedContainer.id
  );

  const byName = new Map(clonedSessions.map((session) => [session.name, session.id]));
  const clonedLink = db.prepare(
    `SELECT * FROM context_links
     WHERE source_session_id IN (SELECT id FROM sessions WHERE tab_id = ?)`
  ).get(clone.tab.id) as any;
  check(
    `${label}: remaps relationship endpoints`,
    clonedLink
      && clonedLink.source_session_id === byName.get('Architect')
      && clonedLink.target_session_id === byName.get('Reviewer')
  );
  check(
    `${label}: preserves custom relationship definitions without transcript pointers`,
    clonedLink.custom_name === 'Reviewed handoff'
      && clonedLink.custom_definition === 'Send decisions after review'
      && clonedLink.source_copilot_session_id === null
      && clonedLink.max_turn_index === null
      && clonedLink.is_fork_origin === 0
  );

  const clonedFlow = db.prepare(
    'SELECT * FROM agent_flows WHERE tab_id = ?'
  ).get(clone.tab.id) as any;
  const clonedNodes = db.prepare(
    'SELECT * FROM agent_flow_nodes WHERE flow_id = ? ORDER BY name'
  ).all(clonedFlow.id) as any[];
  const clonedEdge = db.prepare(
    'SELECT * FROM agent_flow_edges WHERE flow_id = ?'
  ).get(clonedFlow.id) as any;
  check(`${label}: resets copied flow to draft`, clonedFlow.status === 'draft');
  check(
    `${label}: remaps flow nodes to cloned sessions`,
    clonedNodes.every((node) => clonedSessions.some((session) => session.id === node.session_id))
  );
  check(
    `${label}: remaps flow edge node ids`,
    clonedNodes.some((node) => node.id === clonedEdge.source_node_id)
      && clonedNodes.some((node) => node.id === clonedEdge.target_node_id)
  );
  check(
    `${label}: omits flow runs and artifacts`,
    (db.prepare('SELECT COUNT(*) AS count FROM agent_flow_runs WHERE flow_id = ?')
      .get(clonedFlow.id) as any).count === 0
  );

  const architectId = byName.get('Architect');
  check(
    `${label}: preserves session agent roles`,
    (db.prepare('SELECT role, status FROM session_agents WHERE session_id = ?')
      .get(architectId) as any)?.role === 'primary'
  );
  check(
    `${label}: preserves allowed subagent configuration`,
    (db.prepare('SELECT agent_type FROM allowed_subagents WHERE session_id = ?')
      .get(architectId) as any)?.agent_type === 'explore'
  );
  check(
    `${label}: does not copy transient shared memory`,
    (db.prepare('SELECT COUNT(*) AS count FROM shared_memory WHERE container_id = ?')
      .get(clonedContainer.id) as any).count === 0
  );
  check(
    `${label}: preserves project-level context and selections`,
    clone.tab.context === 'Use strict TypeScript'
      && clone.tab.agent_pool_mode === 'selected'
      && [...clone.tab.agent_ids].sort().join() === expectedAgentIds.join()
      && clone.tab.skill_ids.join() === 'skill-1'
      && clone.tab.repo_ids.join() === 'repo-1'
  );
}

function main() {
  const db = getDb();
  db.prepare(
    `INSERT INTO tabs (id, name, position, context)
     VALUES ('source-tab', 'Source Project', 1, 'Use strict TypeScript')`
  ).run();
  const agentId = expectedAgentIds[0];
  const attachAgent = db.prepare('INSERT INTO tab_agents (tab_id, agent_id) VALUES (?, ?)');
  for (const id of expectedAgentIds) attachAgent.run('source-tab', id);
  db.prepare(
    `INSERT INTO skills (id, name, description, content)
     VALUES ('skill-1', 'Testing', 'Test carefully', 'Run all tests')`
  ).run();
  db.prepare(
    `INSERT INTO repos (id, name, repo_path, source)
     VALUES ('repo-1', 'AI Space', ?, 'local')`
  ).run(path.join(root, 'repo'));
  db.prepare("INSERT INTO tab_skills VALUES ('source-tab', 'skill-1')").run();
  db.prepare("INSERT INTO tab_repos VALUES ('source-tab', 'repo-1')").run();

  db.prepare(
    `INSERT INTO containers
       (id, name, kind, custom_definition, color, position_x, position_y, width, height, tab_id)
     VALUES ('source-container', 'Review boundary', 'custom', 'Share only reviewed findings',
       '#ffffff', 44, 55, 640, 420, 'source-tab')`
  ).run();
  db.prepare(
    `INSERT INTO sessions
       (id, name, status, shell, copilot_session_id, copilot_workspace_id,
        copilot_app_managed, terminal_window_id, token, permission_mode, no_ask_user,
        active_permission_mode, active_no_ask_user, container_id, tab_id, position_x, position_y)
     VALUES
       ('source-a', 'Architect', 'running', '/bin/fish', 'copilot-a', 'workspace-a', 1, 991,
        'source-token-a', 'workspace_tools_network', 1, 'workspace_tools', 0,
        'source-container', 'source-tab', 110, 120),
       ('source-b', 'Reviewer', 'waiting', '/bin/zsh', 'copilot-b', 'workspace-b', 1, 992,
        'source-token-b', 'assisted', 0, 'ask', 1, NULL, 'source-tab', 430, 250)`
  ).run();
  db.prepare(
    `INSERT INTO session_agents (session_id, agent_id, role, status)
     VALUES ('source-a', ?, 'primary', 'running')`
  ).run(agentId);
  db.prepare(
    "INSERT INTO allowed_subagents (session_id, agent_type) VALUES ('source-a', 'explore')"
  ).run();
  db.prepare(
    `INSERT INTO context_links
       (id, source_session_id, target_session_id, link_type, custom_name, custom_definition,
        source_copilot_session_id, max_turn_index, is_fork_origin)
     VALUES ('source-link', 'source-a', 'source-b', 'custom', 'Reviewed handoff',
       'Send decisions after review', 'copilot-a', 42, 1)`
  ).run();
  db.prepare(
    `INSERT INTO shared_memory (id, container_id, key, value, author_session_id)
     VALUES ('memory-1', 'source-container', 'runtime', 'do not copy', 'source-a')`
  ).run();

  db.prepare(
    `INSERT INTO agent_flows (id, tab_id, name, goal, status)
     VALUES ('source-flow', 'source-tab', 'Delivery', 'Ship safely', 'completed')`
  ).run();
  db.prepare(
    `INSERT INTO agent_flow_nodes
       (id, flow_id, session_id, name, role, instructions, approval_required, max_retries)
     VALUES
       ('source-node-a', 'source-flow', 'source-a', 'Architect', 'orchestrator', 'Plan', 0, 1),
       ('source-node-b', 'source-flow', 'source-b', 'Reviewer', 'reviewer', 'Review', 1, 2)`
  ).run();
  db.prepare(
    `INSERT INTO agent_flow_edges (id, flow_id, source_node_id, target_node_id, trigger)
     VALUES ('source-edge', 'source-flow', 'source-node-a', 'source-node-b', 'success')`
  ).run();
  db.prepare(
    `INSERT INTO agent_flow_runs (id, flow_id, goal, status, completed_at)
     VALUES ('source-run', 'source-flow', 'Old run', 'completed', datetime('now'))`
  ).run();

  const copied = copyProject('source-tab', 'Source Project Copy');
  verifyClone('source-tab', copied, 'project copy');

  const template = saveProjectTemplate('source-tab', 'Engineering delivery');
  check('saved template is listed with structure counts',
    listProjectTemplates().some((item: any) =>
      item.id === template.id && item.session_count === 2 && item.container_count === 1 && item.flow_count === 1
    ));
  const storedJson = (db.prepare(
    'SELECT snapshot_json FROM project_templates WHERE id = ?'
  ).get(template.id) as any).snapshot_json as string;
  check('template snapshot excludes source session ids', !storedJson.includes('source-a') && !storedJson.includes('source-b'));
  check('template snapshot excludes Copilot runtime ids', !storedJson.includes('copilot-a') && !storedJson.includes('workspace-a'));
  check('template snapshot excludes active launch state', !storedJson.includes('active_permission_mode'));
  check('template snapshot retains configured permission modes',
    storedJson.includes('workspace_tools_network') && storedJson.includes('assisted'));

  const fromTemplate = createProjectFromTemplate(template.id, 'From Template');
  verifyClone('source-tab', fromTemplate, 'template project');

  db.prepare(
    `INSERT INTO tabs (id, name, position, context, agent_pool_mode)
     VALUES ('empty-pool-source', 'Empty Pool', 4, NULL, 'selected')`
  ).run();
  const emptyPoolTemplate = saveProjectTemplate('empty-pool-source', 'Empty agent pool');
  const emptyPoolClone = createProjectFromTemplate(emptyPoolTemplate.id, 'Empty Pool Clone');
  check(
    'templates preserve an explicitly empty pool',
    emptyPoolClone.tab.agent_pool_mode === 'selected' && emptyPoolClone.tab.agent_ids.length === 0
  );

  db.prepare(
    `INSERT INTO project_templates (id, name, source_tab_name, snapshot_json)
     VALUES ('legacy-full-roster', 'Legacy full roster', 'Legacy', ?)`
  ).run(JSON.stringify({
    version: 1,
    context: null,
    agent_ids: [],
    skill_ids: [],
    repo_ids: [],
    containers: [],
    sessions: [],
    links: [],
    flows: [],
  }));
  const legacyTemplateClone = createProjectFromTemplate('legacy-full-roster', 'Legacy Clone');
  check(
    'version 1 templates retain their implicit full roster',
    legacyTemplateClone.tab.agent_pool_mode === 'all'
      && legacyTemplateClone.tab.agent_ids.length === 0
  );

  let conflict = false;
  try {
    saveProjectTemplate('source-tab', 'engineering DELIVERY');
  } catch (error) {
    conflict = error instanceof ProjectTemplateError && error.code === 'name_conflict';
  }
  check('template names are unique case-insensitively', conflict);

  const tabsBefore = (db.prepare('SELECT COUNT(*) AS count FROM tabs').get() as any).count;
  db.prepare(
    `INSERT INTO project_templates (id, name, source_tab_name, snapshot_json)
     VALUES ('broken-template', 'Broken', 'Broken', ?)`
  ).run(JSON.stringify({
    version: 1,
    context: null,
    agent_ids: [],
    skill_ids: [],
    repo_ids: [],
    containers: [],
    sessions: [],
    links: [],
    flows: [{
      key: 'flow-1',
      name: 'Broken',
      goal: 'Fail atomically',
      nodes: [{
        key: 'node-1',
        session_key: 'missing',
        name: 'Missing',
        role: 'worker',
        instructions: '',
        approval_required: 0,
        max_retries: 0,
      }],
      edges: [],
    }],
  }));
  let invalid = false;
  try {
    createProjectFromTemplate('broken-template', 'Must Roll Back');
  } catch (error) {
    invalid = error instanceof ProjectTemplateError && error.code === 'invalid_snapshot';
  }
  const tabsAfter = (db.prepare('SELECT COUNT(*) AS count FROM tabs').get() as any).count;
  check('invalid templates return an explicit error', invalid);
  check('failed clone transactions leave no partial tab', tabsAfter === tabsBefore);

  const foreignKeyErrors = db.pragma('foreign_key_check') as unknown[];
  check('all cloned records preserve foreign key integrity', foreignKeyErrors.length === 0);

  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${total - failed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

try {
  main();
} catch (error) {
  console.error(error);
  try {
    getDb().close();
  } catch {
  }
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
}
