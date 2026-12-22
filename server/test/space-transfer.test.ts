import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-transfer-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'transfer.db');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');

const { getDb } = require('../src/db/db');
const { createTab, createTabFolder, getTab, setTabContext } = require('../src/projects/tabs');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createContainer, setSessionContainer } = require('../src/relationships/containers');
const { createContextLink } = require('../src/relationships/context');
const { createDocument } = require('../src/nodes/documents/documents');
const { createFlow, addFlowNode, addFlowEdge } = require('../src/automation/agent-flows');
const { createHub, addMember } = require('../src/teamwork/hubs');
const { createQueue, addQueueLink, addQueueItems } = require('../src/nodes/queues');
const { createTrigger, addTriggerTarget } = require('../src/nodes/triggers');
const { createDatabase, setDatabaseLink, runQuery, stopDatabases } = require('../src/nodes/databases/databases');
const { createFunction, setFunctionLink } = require('../src/nodes/functions');
const { createAgent: createScheduledAgent, validateAgentInput } = require('../src/automation/scheduled-agents');
const { exportSpace, importSpace, listExportChoices, readSpaceFile, summarizeSpaceFile } = require('../src/projects/space-transfer');

const one = (sql: string, ...args: unknown[]) => getDb().prepare(sql).get(...args) as Record<string, any> | undefined;
const all = (sql: string, ...args: unknown[]) => getDb().prepare(sql).all(...args) as Record<string, any>[];

async function main() {
  getDb();
  const tab = createTab('Release space');
  setTabContext(tab.id, 'Secret project brief');
  const lead = createSession({ name: 'Lead', tabId: tab.id, posX: 10, posY: 20 });
  const worker = createSession({ name: 'Worker', tabId: tab.id, posX: 300, posY: 20 });
  const loner = createSession({ name: 'Loner', tabId: tab.id });
  getDb().prepare(
    "UPDATE sessions SET copilot_session_id = 'copilot-private-id', permission_mode = 'full_access', model = 'gpt-5', allowed_dirs = ?, card_color = 'rose' WHERE id = ?"
  ).run(JSON.stringify([path.join(os.homedir(), 'private')]), lead.id);
  getDb().prepare("INSERT INTO session_agents (session_id, agent_id, role) VALUES (?, 'agent-reviewer', 'primary')").run(worker.id);
  const box = createContainer('Team box', 'context', { position_x: 0, position_y: 0, width: 900, height: 500 }, tab.id);
  setSessionContainer(lead.id, box.id);
  setSessionContainer(worker.id, box.id);
  createContextLink(lead.id, worker.id, 'summary');
  createContextLink(worker.id, loner.id, 'full_history');
  createDocument({ name: 'Plan', content: '# The plan\n\nShip it.', tabId: tab.id });
  const doc = one("SELECT id FROM sessions WHERE tab_id = ? AND kind = 'document'", tab.id)!;

  const flow = createFlow(tab.id, 'Release flow', 'Ship the release');
  const n1 = addFlowNode(flow.id, { sessionId: lead.id, name: 'Plan', role: 'orchestrator', instructions: 'Plan the work' });
  const n2 = addFlowNode(flow.id, { sessionId: worker.id, name: 'Build', role: 'worker', maxRetries: 2 });
  addFlowEdge(flow.id, n1.id, n2.id, 'success');

  const hub = createHub({ name: 'Standup', goal: 'Talk daily', tabId: tab.id, posX: 50, posY: 600 });
  addMember(hub.id, lead.id, 'Host', 'Run it');
  addMember(hub.id, worker.id);
  getDb().prepare("INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, created_at) VALUES ('p1', ?, ?, 'Lead', 'message', 'PRIVATE CHAT POST', ?)")
    .run(hub.id, lead.id, new Date().toISOString());

  const queue = createQueue({ name: 'Inbox', description: 'Work to do', tabId: tab.id });
  addQueueLink(queue.id, worker.id, 'worker');
  addQueueItems(queue.id, [{ title: 'First task', body: 'Do it' }, { title: 'Second task' }], 'You');

  const trigger = createTrigger({ name: 'Watch', kind: 'file', tabId: tab.id, config: { path: path.join(os.homedir(), 'project') } });
  addTriggerTarget(trigger.id, queue.id, 'queue');
  const triggerSecret = one('SELECT secret FROM triggers WHERE id = ?', trigger.id)!.secret;

  const database = await createDatabase({ name: 'Facts', tabId: tab.id });
  setDatabaseLink(database.id, worker.id, 'write');
  await runQuery(database.id, { sql: "CREATE TABLE facts (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO facts (text) VALUES ('alpha'), ('beta');" },
    { name: 'You', sessionId: null, access: 'write' });

  const fn = createFunction({ name: 'Add', code: 'function run(input) { return input.a + input.b; }', tabId: tab.id });
  setFunctionLink(fn.id, worker.id);

  const scheduled = createScheduledAgent(validateAgentInput({
    name: 'Nightly', instructions: 'Check things', schedule: { kind: 'daily', time: '09:00' },
    cwd: os.homedir(), channels: ['webhook'], tabId: tab.id,
  }));
  getDb().prepare('UPDATE scheduled_agents SET position_x = 700, position_y = 50 WHERE id = ?').run(scheduled.id);

  // The export dialog lists every node with its data choice.
  const choices = listExportChoices(tab.id);
  const kinds = choices.nodes.map((node: any) => node.kind).sort();
  assert.deepEqual(kinds, ['agent', 'container', 'database', 'document', 'function', 'hub', 'queue', 'session', 'session', 'session', 'trigger']);
  assert.equal(choices.nodes.find((node: any) => node.kind === 'document').data.default, true);
  assert.equal(choices.nodes.find((node: any) => node.kind === 'database').data.default, false);
  assert.deepEqual(choices.nodes.find((node: any) => node.kind === 'trigger').data, { label: 'Watched path', bytes: Buffer.byteLength(path.join(os.homedir(), 'project')), default: false });

  // Defaults: documents and code in, database rows and queue items out, no brief.
  const plain = await exportSpace(tab.id);
  const text = JSON.stringify(plain);
  for (const secret of [lead.id, worker.id, tab.id, hub.id, queue.id, database.id, fn.id, scheduled.id, flow.id, box.id,
    'copilot-private-id', lead.token, worker.token, triggerSecret, 'PRIVATE CHAT POST', 'Secret project brief', os.homedir(), 'webhook']) {
    assert.ok(!text.includes(secret), `the file must not contain ${secret}`);
  }
  assert.equal(plain.sessions.length, 4);
  assert.equal(plain.sessions.find((s: any) => s.name === 'Plan').document, '# The plan\n\nShip it.');
  assert.equal(plain.functions[0].code, 'function run(input) { return input.a + input.b; }');
  assert.equal(plain.databases[0].data, undefined);
  assert.equal(plain.queues[0].items, undefined);
  assert.deepEqual(plain.triggers[0].config, { intervalSeconds: 30 }, 'trigger paths, repos and commands stay out unless chosen');
  assert.equal(plain.space.brief, null);
  assert.ok(plain.agents.some((agent: any) => agent.id === 'agent-reviewer'));

  // Leave a node out and choose data per node.
  const chosen = await exportSpace(tab.id, { exclude: [loner.id], withData: [database.id, queue.id, trigger.id], brief: true });
  assert.equal(chosen.sessions.length, 3);
  assert.equal(chosen.links.length, 1, 'links to a left-out session are dropped');
  assert.equal(chosen.sessions.find((s: any) => s.name === 'Plan').document, undefined);
  assert.equal(chosen.functions[0].code, undefined);
  assert.ok(chosen.databases[0].data.length > 100);
  assert.deepEqual(chosen.queues[0].items.map((item: any) => item.title), ['First task', 'Second task']);
  assert.equal(chosen.space.brief, 'Secret project brief');
  assert.equal(chosen.triggers[0].config.path, '~/project');

  // Preview before import.
  const summary = summarizeSpaceFile(JSON.parse(JSON.stringify(chosen)));
  assert.equal(summary.counts.sessions, 2);
  assert.equal(summary.counts.documents, 1);
  assert.equal(summary.data.databases, 1);
  assert.ok(summary.notes.some((note: string) => note.includes('"Lead"')), 'wide permissions are pointed out');
  assert.ok(summary.notes.some((note: string) => note.startsWith('Triggers come in turned off')));

  // Import into a galaxy: a new space with new ids and the same wiring.
  const galaxy = createTabFolder('Shared');
  const result = await importSpace(JSON.parse(JSON.stringify(chosen)), { name: 'Imported', folderId: galaxy.id });
  const newTab = getTab(result.tab.id);
  assert.equal(newTab.name, 'Imported');
  assert.equal(newTab.folder_id, galaxy.id);
  assert.equal(newTab.context, 'Secret project brief');
  const sessions = all('SELECT * FROM sessions WHERE tab_id = ? ORDER BY name', newTab.id);
  assert.deepEqual(sessions.map((s) => s.name), ['Lead', 'Plan', 'Worker']);
  const byName = Object.fromEntries(sessions.map((s) => [s.name, s]));
  assert.equal(byName.Lead.copilot_session_id, null);
  assert.equal(byName.Lead.allowed_dirs, null);
  assert.equal(byName.Lead.permission_mode, 'full_access');
  assert.equal(byName.Lead.card_color, 'rose');
  assert.ok(byName.Lead.token && byName.Lead.token !== lead.token);
  assert.equal(byName.Plan.kind, 'document');
  assert.equal(one('SELECT content FROM markdown_documents WHERE session_id = ?', byName.Plan.id)!.content, '');
  const newBox = one('SELECT id FROM containers WHERE tab_id = ?', newTab.id)!;
  assert.equal(byName.Lead.container_id, newBox.id);
  assert.equal(one('SELECT agent_id FROM session_agents WHERE session_id = ?', byName.Worker.id)!.agent_id, 'agent-reviewer');
  assert.ok(one("SELECT 1 AS ok FROM context_links WHERE source_session_id = ? AND target_session_id = ? AND link_type = 'summary'", byName.Lead.id, byName.Worker.id));

  const newFlow = one('SELECT id, status FROM agent_flows WHERE tab_id = ?', newTab.id)!;
  assert.equal(newFlow.status, 'draft');
  assert.equal(all('SELECT * FROM agent_flow_nodes WHERE flow_id = ?', newFlow.id).length, 2);
  assert.equal(all('SELECT * FROM agent_flow_edges WHERE flow_id = ?', newFlow.id).length, 1);

  const newHub = one('SELECT * FROM message_hubs WHERE tab_id = ?', newTab.id)!;
  assert.equal(all('SELECT * FROM hub_members WHERE hub_id = ?', newHub.id).length, 2);
  assert.equal(one('SELECT role FROM hub_members WHERE hub_id = ? AND session_id = ?', newHub.id, byName.Lead.id)!.role, 'Host');
  assert.equal(all('SELECT * FROM hub_posts WHERE hub_id = ?', newHub.id).length, 0, 'chat posts never travel');

  const newQueue = one('SELECT * FROM work_queues WHERE tab_id = ?', newTab.id)!;
  assert.equal(newQueue.paused, 1, 'a queue with items comes in paused');
  assert.equal(all("SELECT * FROM queue_items WHERE queue_id = ? AND status = 'waiting'", newQueue.id).length, 2);
  assert.ok(one("SELECT 1 AS ok FROM queue_links WHERE queue_id = ? AND session_id = ? AND role = 'worker'", newQueue.id, byName.Worker.id));

  const newTrigger = one('SELECT * FROM triggers WHERE tab_id = ?', newTab.id)!;
  assert.equal(newTrigger.enabled, 0, 'triggers come in turned off');
  assert.notEqual(newTrigger.secret, triggerSecret);
  assert.equal(JSON.parse(newTrigger.config).path, '~/project');
  assert.ok(one("SELECT 1 AS ok FROM trigger_targets WHERE trigger_id = ? AND target_id = ? AND target_kind = 'queue'", newTrigger.id, newQueue.id));

  const newDb = one('SELECT * FROM database_nodes WHERE tab_id = ?', newTab.id)!;
  assert.equal(newDb.row_count, 2, 'database rows came along');
  const rows = await runQuery(newDb.id, { sql: 'SELECT text FROM facts ORDER BY id' }, { name: 'You', sessionId: null, access: 'read' });
  assert.deepEqual(rows.rows.map((row: any) => row.text), ['alpha', 'beta']);
  assert.equal(one('SELECT access FROM database_links WHERE database_id = ?', newDb.id)!.access, 'write');

  const newFn = one('SELECT * FROM function_nodes WHERE tab_id = ?', newTab.id)!;
  assert.equal(newFn.tool_name, 'fn_add');
  assert.match(newFn.code, /Deterministic/, 'code left out of the file starts as the default code');
  assert.ok(one('SELECT 1 AS ok FROM function_links WHERE function_id = ? AND session_id = ?', newFn.id, byName.Worker.id));

  const newAgent = one('SELECT * FROM scheduled_agents WHERE tab_id = ?', newTab.id)!;
  assert.equal(newAgent.enabled, 0, 'scheduled agents come in turned off');
  assert.equal(newAgent.cwd, null);
  assert.equal(newAgent.channels, '[]');
  assert.equal(newAgent.position_x, 700);

  // The first export (all defaults) imports too, with the document and code.
  const second = await importSpace(JSON.parse(JSON.stringify(plain)));
  assert.equal(second.tab.name, 'Release space');
  const plan = one("SELECT id FROM sessions WHERE tab_id = ? AND kind = 'document'", second.tab.id)!;
  assert.equal(one('SELECT content FROM markdown_documents WHERE session_id = ?', plan.id)!.content, '# The plan\n\nShip it.');
  assert.equal(one('SELECT code FROM function_nodes WHERE tab_id = ?', second.tab.id)!.code, 'function run(input) { return input.a + input.b; }');
  assert.equal(one('SELECT paused FROM work_queues WHERE tab_id = ?', second.tab.id)!.paused, 0, 'an empty queue keeps its state');

  // A missing role is made from the file's definition; a known one by name is reused.
  const custom = JSON.parse(JSON.stringify(plain));
  custom.agents.push({ id: 'agent-from-elsewhere', name: 'Elsewhere Expert', color: '#123456', persona: 'You know elsewhere.' });
  custom.agents.push({ id: 'agent-renamed-reviewer', name: 'Reviewer', color: '#000000' });
  custom.sessions.find((s: any) => s.name === 'Lead').agents = [{ id: 'agent-from-elsewhere', role: 'primary' }, { id: 'agent-renamed-reviewer', role: 'sub' }];
  const third = await importSpace(custom);
  assert.equal(third.createdAgents, 1);
  const thirdLead = one("SELECT id FROM sessions WHERE tab_id = ? AND name = 'Lead'", third.tab.id)!;
  const assigned = all('SELECT a.name FROM session_agents s JOIN agents a ON a.id = s.agent_id WHERE s.session_id = ? ORDER BY a.name', thirdLead.id).map((row) => row.name);
  assert.deepEqual(assigned, ['Elsewhere Expert', 'Reviewer']);

  // Bad files are refused or cleaned.
  assert.throws(() => readSpaceFile({ format: 'something-else' }), /not an AI Space space file/);
  assert.throws(() => readSpaceFile({ format: 'ai-space/space', version: 99 }), /newer AI Space/);
  const messy = readSpaceFile({
    format: 'ai-space/space', version: 1, space: { name: 'Messy' },
    sessions: [{ key: 's1', name: 'A', permission_mode: 'root' }, { key: 's1', name: 'Twin' }, { key: '../bad', name: 'Bad' }],
    links: [{ source: 's1', target: 'ghost', type: 'summary' }],
    containers: [{ key: 'c1', kind: 'custom', custom_definition: '' }],
    functions: [{ key: 'f1', name: 'Broken', code: 'this is not javascript (' }],
    databases: [{ key: 'd1', name: 'Fake', data: Buffer.from('not sqlite').toString('base64') }],
    triggers: [
      { key: 't1', kind: 'command', name: 'Fast', config: { command: 'echo hi', intervalSeconds: 0.001 } },
      { key: 't2', kind: 'file', name: 'Odd', config: { path: 'relative', extensions: 'md' } },
      { key: 't3', kind: 'command', name: 'Object', config: { command: { a: 1 } } },
      { key: 't4', kind: 'file', name: 'Fine', config: { path: '~/x', extensions: ['md'], intervalSeconds: 60, extra: 'dropped' } },
    ],
  });
  assert.deepEqual(messy.file.triggers.map((t: any) => t.config), [
    { intervalSeconds: 300, command: '' },
    { intervalSeconds: 30, path: '' },
    { intervalSeconds: 300, command: '' },
    { intervalSeconds: 60, path: '~/x', extensions: ['.md'] },
  ], 'trigger settings get the same checks as creating a trigger');
  assert.equal(messy.notes.filter((note: string) => note.includes('settings were not valid')).length, 3);
  assert.equal(messy.file.sessions.length, 1);
  assert.equal(messy.file.sessions[0].permission_mode, 'ask');
  assert.equal(messy.file.links.length, 0);
  assert.equal(messy.file.containers[0].kind, 'context');
  assert.equal(messy.notes.length, 5);
  const messyResult = await importSpace({
    format: 'ai-space/space', version: 1, space: { name: 'Messy' },
    functions: [{ key: 'f1', name: 'Broken', code: 'this is not javascript (' }],
    databases: [{ key: 'd1', name: 'Fake', data: Buffer.from('not sqlite').toString('base64') }],
  });
  assert.ok(messyResult.notes.some((note: string) => note.includes('"Broken" code did not compile')));
  assert.ok(messyResult.notes.some((note: string) => note.includes('"Fake" data could not be read')));

  console.log('space transfer tests passed');
}

main().then(
  async () => { await stopDatabases(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stopDatabases(); console.error(error); process.exitCode = 1; },
);
