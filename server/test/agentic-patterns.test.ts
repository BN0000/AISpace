import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-patterns-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'patterns.db');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');
process.env.CLI_MANAGER_FLOW_DIR = path.join(root, 'flows');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');

const { getDb } = require('../src/db/db');
const { createTab } = require('../src/projects/tabs');
const { createSession } = require('../src/nodes/sessions/sessions');
const { importSpace, readSpaceFile } = require('../src/projects/space-transfer');
const { buildPatternFile, listPatterns, startPattern } = require('../src/automation/agentic-patterns');
const { configureFlowRuntime, decideFlowApproval, getFlow, setFlowExecutorForTests, startFlow } = require('../src/automation/agent-flows');

const one = (sql: string, ...args: unknown[]) => getDb().prepare(sql).get(...args) as Record<string, any> | undefined;
const all = (sql: string, ...args: unknown[]) => getDb().prepare(sql).all(...args) as Record<string, any>[];

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 5000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Fake flow runs: `decide` picks each node's outcome. */
function fakeExecutor(decide: (node: any, attempt: number) => 'completed' | 'rejected' | 'failed') {
  const calls: string[] = [];
  setFlowExecutorForTests(async (_flow: any, _run: any, node: any, nodeRun: any) => {
    calls.push(`${node.name}#${nodeRun.attempt}`);
    const outputPath = path.join(root, `${node.id}-${nodeRun.attempt}.md`);
    fs.writeFileSync(outputPath, `${node.name} output`);
    return { outcome: decide(node, nodeRun.attempt), inputPath: outputPath, outputPath, errorPath: null, error: null };
  });
  return calls;
}

const runStatus = (flowId: string) => getFlow(flowId).current_run?.status;

async function main() {
  getDb();
  configureFlowRuntime(() => {});
  const patterns = listPatterns();
  assert.ok(patterns.length >= 10, 'ten patterns ship');
  assert.equal(new Set(patterns.map((p: any) => p.id)).size, patterns.length, 'pattern ids are unique');

  // Every pattern is a valid space file that imports cleanly into a new space.
  const created = new Map<string, any>();
  for (const pattern of patterns) {
    assert.ok(pattern.sources.length >= 2 && pattern.sources.every((s: any) => /^https:\/\//.test(s.url)), `${pattern.id} cites sources`);
    assert.ok(pattern.preview.nodes.length > 0, `${pattern.id} has a preview`);
    const nodeIds = new Set(pattern.preview.nodes.map((n: any) => n.id));
    assert.ok(pattern.preview.edges.every((e: any) => nodeIds.has(e.source) && nodeIds.has(e.target)), `${pattern.id} preview edges point at nodes`);

    const file = buildPatternFile(pattern.id, { goal: 'Ship the thing' });
    const { notes } = readSpaceFile(file);
    assert.deepEqual(notes, [], `${pattern.id} file reads without dropping anything`);
    const result = await importSpace(file, {});
    created.set(pattern.id, result);
    assert.equal(pattern.usesAgentFlow, result.flowIds.length > 0, `${pattern.id} says whether it makes an Agent Flow`);
    assert.equal(result.tab.name, pattern.name);
    assert.deepEqual(result.notes.filter((n: string) => !n.startsWith('Added an injector')), [], `${pattern.id} imports without problems`);
    const sessions = all('SELECT id, name, kind, permission_mode FROM sessions WHERE tab_id = ? ORDER BY rowid', result.tab.id);
    assert.equal(sessions.length, pattern.roles.length + 1, `${pattern.id} has its roles and a playbook`);
    const doc = sessions.find((s) => s.kind === 'document')!;
    const content = one('SELECT content FROM markdown_documents WHERE session_id = ?', doc.id)!.content as string;
    assert.match(content, /## Goal\n\nShip the thing/);
    for (const role of pattern.roles) assert.ok(content.includes(`**${role.name}**`), `${pattern.id} playbook names ${role.name}`);
    for (const session of sessions.filter((s) => s.kind !== 'document')) {
      assert.ok(['workspace_tools', 'workspace_tools_network'].includes(session.permission_mode), `${pattern.id} sessions can run unattended`);
      assert.ok(one("SELECT 1 AS ok FROM context_links WHERE source_session_id = ? AND target_session_id = ? AND link_type = 'full_history'", doc.id, session.id),
        `${pattern.id} playbook reaches ${session.name}`);
      assert.ok(one('SELECT 1 AS ok FROM session_agents WHERE session_id = ?', session.id), `${pattern.id} ${session.name} has a role`);
    }
  }

  // Built-in roles are reused, never copied.
  assert.equal(one("SELECT COUNT(*) AS n FROM agents WHERE name = 'Planner'")!.n, 1);
  // The ReAct injector is added once and reused on the next import.
  const react = created.get('single-agent-react');
  const agent = one("SELECT id FROM sessions WHERE tab_id = ? AND kind = 'session'", react.tab.id)!;
  assert.equal(all('SELECT injector_id FROM session_injectors WHERE session_id = ?', agent.id).length, 1);
  await importSpace(buildPatternFile('single-agent-react', {}), {});
  assert.equal(one("SELECT COUNT(*) AS n FROM injectors WHERE name = 'ReAct loop'")!.n, 1, 'ReAct injector reused');

  // Teams: hierarchical leads sit in two teams; the debate is a capped, non-team chat.
  const hier = created.get('hierarchical-teams');
  const teams = all('SELECT id, name, is_team, lead_session_id FROM message_hubs WHERE tab_id = ? ORDER BY rowid', hier.tab.id);
  assert.deepEqual(teams.map((t) => t.name), ['Leadership', 'Research team', 'Delivery team']);
  assert.ok(teams.every((t) => t.is_team === 1 && t.lead_session_id));
  const researchLead = one("SELECT id FROM sessions WHERE tab_id = ? AND name = 'Research lead'", hier.tab.id)!;
  assert.equal(one('SELECT COUNT(*) AS n FROM hub_members WHERE session_id = ?', researchLead.id)!.n, 2);
  assert.deepEqual(hier.hubIds, teams.map((t) => t.id));
  const debate = one('SELECT is_team, max_rounds FROM message_hubs WHERE tab_id = ?', created.get('group-debate').tab.id)!;
  assert.deepEqual({ ...debate }, { is_team: 0, max_rounds: 6 });
  const queue = created.get('work-queue');
  const links = all('SELECT role FROM queue_links WHERE queue_id = ? ORDER BY role', queue.queueIds[0]).map((row) => row.role);
  assert.deepEqual(links, ['producer', 'worker', 'worker', 'worker']);
  assert.equal(one('SELECT auto_wake, paused FROM work_queues WHERE id = ?', queue.queueIds[0])!.paused, 0);

  // Adding to an existing space: same space, placed to the right, no tab-wide changes.
  const tab = createTab('Busy space');
  createSession({ name: 'Existing', tabId: tab.id, posX: 1000, posY: 300 });
  const tabsBefore = one('SELECT COUNT(*) AS n FROM tabs')!.n;
  const into = await importSpace(buildPatternFile('parallel-fan-out', { goal: 'Pick a database' }), { intoTabId: tab.id });
  assert.equal(into.tab.id, tab.id);
  assert.equal(one('SELECT COUNT(*) AS n FROM tabs')!.n, tabsBefore, 'no new space');
  const added = all('SELECT position_x AS x, position_y AS y FROM sessions WHERE tab_id = ? AND name != ?', tab.id, 'Existing');
  assert.equal(added.length, 6);
  assert.ok(added.every((s) => s.x >= 1000 + 400), 'new nodes sit right of the existing ones');
  assert.equal(Math.min(...added.map((s) => s.y)), 300, 'top-aligned with the existing nodes');
  assert.equal(one('SELECT COUNT(*) AS n FROM agent_flows WHERE tab_id = ?', tab.id)!.n, 1);
  await assert.rejects(importSpace(buildPatternFile('sequential-pipeline', {}), { intoTabId: 'missing' }), /Space not found/);

  // A space with a trimmed role list only gains the roles the new sessions use.
  const trimmed = createTab('Coder only');
  getDb().prepare("DELETE FROM tab_agents WHERE tab_id = ? AND agent_id != 'agent-coder'").run(trimmed.id);
  getDb().prepare("UPDATE tabs SET agent_pool_mode = 'selected' WHERE id = ?").run(trimmed.id);
  const pool = () => all('SELECT agent_id FROM tab_agents WHERE tab_id = ? ORDER BY agent_id', trimmed.id).map((row) => row.agent_id);
  assert.deepEqual(pool(), ['agent-coder']);
  await importSpace(buildPatternFile('single-agent-react', {}), { intoTabId: trimmed.id });
  assert.deepEqual(pool(), ['agent-coder'], 'removed roles stay removed');
  await importSpace(buildPatternFile('human-approval-gate', {}), { intoTabId: trimmed.id });
  const used = [...new Set(all('SELECT sa.agent_id FROM session_agents sa JOIN sessions s ON s.id = sa.session_id WHERE s.tab_id = ?', trimmed.id).map((row) => row.agent_id))].sort();
  assert.deepEqual(pool(), used, 'only roles the new sessions use are added');

  // Parallel fan-out: the synthesizer waits for all three specialists.
  {
    const flowId = into.flowIds[0];
    const calls = fakeExecutor(() => 'completed');
    startFlow(flowId);
    await waitFor(() => runStatus(flowId) === 'completed', 'fan-out run');
    assert.equal(calls.length, 5);
    assert.equal(calls[0], 'Brief#1');
    assert.equal(calls.at(-1), 'Synthesize#1');
    assert.equal(getFlow(flowId).current_run.goal, 'Pick a database');
  }

  // Writer & critic: one rejection loops back to the writer, then it finishes.
  {
    const flowId = created.get('writer-critic-loop').flowIds[0];
    const calls = fakeExecutor((node, attempt) => (node.name === 'Critic' && attempt === 1 ? 'rejected' : 'completed'));
    startFlow(flowId);
    await waitFor(() => ['completed', 'failed'].includes(runStatus(flowId)), 'critic loop');
    assert.equal(runStatus(flowId), 'completed');
    assert.deepEqual(calls, ['Brief#1', 'Writer#1', 'Critic#1', 'Writer#2', 'Critic#2', 'Finalize#1']);
  }

  // Writer & critic: a critic that never passes stops after its retries, it never loops forever.
  {
    const flowId = created.get('writer-critic-loop').flowIds[0];
    const calls = fakeExecutor((node) => (node.name === 'Critic' ? 'rejected' : 'completed'));
    startFlow(flowId);
    await waitFor(() => !['running', 'pending'].includes(runStatus(flowId)), 'critic loop end');
    assert.equal(runStatus(flowId), 'failed');
    assert.ok(calls.filter((c) => c.startsWith('Critic')).length <= 4, calls.join(','));
    assert.ok(!calls.includes('Finalize#1'));
  }

  // Human approval gate: Apply waits for the user.
  {
    const flowId = created.get('human-approval-gate').flowIds[0];
    const calls = fakeExecutor(() => 'completed');
    startFlow(flowId);
    const flow = getFlow(flowId);
    const apply = flow.nodes.find((n: any) => n.name.startsWith('Apply'));
    await waitFor(() => getFlow(flowId).current_run.node_runs.find((r: any) => r.node_id === apply.id)?.status === 'waiting_approval', 'approval');
    assert.deepEqual(calls, ['Plan#1']);
    decideFlowApproval(flowId, apply.id, true);
    await waitFor(() => runStatus(flowId) === 'completed', 'approved run');
    assert.deepEqual(calls, ['Plan#1', 'Apply (needs approval)#1', 'Verify#1']);
  }

  // Start now: teams get the goal at the lead, the debate at everyone, queue patterns at the planner.
  {
    const coord = created.get('coordinator-specialists');
    assert.match(startPattern('coordinator-specialists', coord, 'Build a CLI'), /Coordinator/);
    const lead = one('SELECT lead_session_id FROM message_hubs WHERE id = ?', coord.hubIds[0])!.lead_session_id;
    const toLead = all('SELECT to_session_id, body FROM session_messages WHERE hub_id = ?', coord.hubIds[0]);
    assert.equal(toLead.length, 1);
    assert.equal(toLead[0].to_session_id, lead);
    assert.match(toLead[0].body, /Build a CLI/);

    const debateResult = created.get('group-debate');
    startPattern('group-debate', debateResult, 'Monorepo or not?');
    assert.equal(all('SELECT 1 FROM session_messages WHERE hub_id = ?', debateResult.hubIds[0]).length, 4);

    startPattern('work-queue', queue, 'Translate every page');
    const planner = one("SELECT id FROM sessions WHERE tab_id = ? AND name = 'Planner'", queue.tab.id)!;
    const message = one('SELECT body, status FROM session_messages WHERE to_session_id = ? AND hub_id IS NULL', planner.id)!;
    assert.equal(message.status, 'queued');
    assert.match(message.body, /Translate every page[\s\S]*Planner/);
  }

  console.log('agentic patterns: all checks passed');
}

main().then(() => {
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(0);
}, (error) => {
  console.error(error);
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
});
