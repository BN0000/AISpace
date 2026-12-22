import fs from 'fs';
import path from 'path';

const scratch = path.join(
  process.cwd(),
  '.test-artifacts',
  `agent-flow-output-${process.pid}-${Date.now()}`
);
const flowRoot = path.join(scratch, 'flows');
fs.mkdirSync(flowRoot, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(scratch, 'test.db');
process.env.CLI_MANAGER_FLOW_DIR = flowRoot;

const { getDb } = require('../src/db/db');
const {
  FLOW_RUN_LIMITS,
  FlowRunAccessError,
  addFlowNode,
  configureFlowRuntime,
  createFlow,
  deleteFlow,
  deleteFlowNode,
  getFlow,
  getFlowRunDetail,
  listFlowRuns,
  recordFlowLog,
  setFlowExecutorForTests,
  startFlow,
  toPublicAgentFlow,
} = require('../src/automation/agent-flows');
const { deleteSession } = require('../src/nodes/sessions/sessions');

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for flow state');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function main() {
  const db = getDb();
  db.prepare("INSERT INTO tabs (id, name, position) VALUES ('project-a', 'A', 1)").run();
  db.prepare("INSERT INTO tabs (id, name, position) VALUES ('project-b', 'B', 2)").run();
  db.prepare(
    `INSERT INTO sessions (id, name, tab_id, token, permission_mode)
     VALUES
       ('worker-a', 'Worker A', 'project-a', 'token-a', 'workspace_tools'),
       ('viewer-a', 'Viewer A', 'project-a', 'token-viewer', 'workspace_tools'),
       ('worker-b', 'Worker B', 'project-b', 'token-b', 'workspace_tools')`
  ).run();

  const flow = createFlow('project-a', 'Observable flow', 'Inspect output');
  const node = addFlowNode(flow.id, {
    sessionId: 'worker-a',
    name: 'Build step',
    role: 'worker',
    maxRetries: 0,
  });

  const invalidatedRuns: string[] = [];
  configureFlowRuntime(
    () => {},
    (_flowId: string, runId: string) => invalidatedRuns.push(runId)
  );
  setFlowExecutorForTests(async (_flow: any, run: any, currentNode: any, nodeRun: any) => {
    const dir = path.join(flowRoot, run.id, currentNode.id, `attempt-${nodeRun.attempt}`);
    fs.mkdirSync(dir, { recursive: true });
    const outputPath = path.join(dir, 'output.md');
    const inputPath = path.join(dir, 'input.json');
    const output = run.goal === 'Newest run'
      ? `${'x'.repeat(FLOW_RUN_LIMITS.outputBytes + 512)}\ntoken=top-secret-value`
      : 'First run output';
    fs.writeFileSync(inputPath, '{}');
    fs.writeFileSync(outputPath, output);
    recordFlowLog(
      run.flow_id,
      run.id,
      currentNode.id,
      nodeRun.attempt,
      'stdout',
      '\u001b[32mfirst line\u001b[0m',
      new Date().toISOString(),
      false
    );
    recordFlowLog(
      run.flow_id,
      run.id,
      currentNode.id,
      nodeRun.attempt,
      'stderr',
      'password=hunter2',
      new Date().toISOString(),
      false
    );
    return {
      outcome: 'completed',
      inputPath,
      outputPath,
      errorPath: null,
      error: null,
    };
  });

  const first = startFlow(flow.id, 'First run');
  await waitFor(() => getFlow(flow.id)?.status === 'completed');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const newest = startFlow(flow.id, 'Newest run');
  await waitFor(() => getFlow(flow.id)?.status === 'completed');

  const runs = listFlowRuns(flow.id, 2, 'viewer-a');
  check(
    'recent runs are newest first and selectable by id',
    runs.length === 2 && runs[0].id === newest.id && runs[1].id === first.id
  );
  check(
    'run summaries include bounded per-step counts',
    runs[0].node_count === 1 && runs[0].completed_count === 1 && runs[0].active_count === 0
  );

  let detail = getFlowRunDetail(flow.id, newest.id, 'viewer-a');
  check('run detail is scoped to its flow', getFlowRunDetail(createFlow(
    'project-a',
    'Other flow',
    'Other'
  ).id, newest.id, 'viewer-a') === null);
  check(
    'run detail includes step and backing session status',
    detail?.node_runs[0]?.node_id === node.id
      && detail.node_runs[0].session_id === 'worker-a'
      && detail.node_runs[0].session_status === 'idle'
  );
  check(
    'output is tail-capped and reports truncation',
    detail?.node_runs[0]?.output?.truncated === true
      && (detail.node_runs[0].output?.displayed_bytes ?? Infinity) <= FLOW_RUN_LIMITS.outputBytes
  );
  check(
    'output and logs redact secrets and strip terminal escapes',
    !detail?.node_runs[0]?.output?.text.includes('top-secret-value')
      && detail?.node_runs[0]?.output?.text.includes('[REDACTED]')
      && detail.logs.some((entry: any) => entry.message === 'first line')
      && detail.logs.some((entry: any) => entry.message.includes('[REDACTED]'))
      && !detail.logs.some((entry: any) => entry.message.includes('hunter2'))
  );
  const outside = path.join(scratch, 'outside-output.md');
  fs.writeFileSync(outside, 'must not be exposed');
  const outputArtifact = db.prepare(
    `SELECT id, path FROM agent_flow_artifacts
     WHERE run_id = ? AND node_id = ? AND kind = 'output'`
  ).get(newest.id, node.id) as { id: string; path: string };
  db.prepare('UPDATE agent_flow_artifacts SET path = ? WHERE id = ?').run(outside, outputArtifact.id);
  check(
    'run detail never follows artifact pointers outside the flow storage root',
    getFlowRunDetail(flow.id, newest.id, 'viewer-a')?.node_runs[0]?.output === null
  );
  db.prepare('UPDATE agent_flow_artifacts SET path = ? WHERE id = ?')
    .run(outputArtifact.path, outputArtifact.id);
  invalidatedRuns.length = 0;
  recordFlowLog(flow.id, newest.id, node.id, 1, 'stdout', 'live update');
  await waitFor(() => invalidatedRuns.includes(newest.id));
  check(
    'new output invalidates the matching run for live clients',
    invalidatedRuns.includes(newest.id)
  );

  for (let index = 0; index < FLOW_RUN_LIMITS.persistedLogEntries + 25; index++) {
    recordFlowLog(
      flow.id,
      newest.id,
      node.id,
      1,
      'stdout',
      `line-${String(index).padStart(3, '0')} ${'z'.repeat(900)}`,
      new Date(Date.now() + index).toISOString(),
      false
    );
  }
  detail = getFlowRunDetail(flow.id, newest.id, 'viewer-a');
  const stored = db.prepare(
    `SELECT COUNT(*) AS count, COALESCE(SUM(length(message)), 0) AS characters
     FROM agent_flow_logs WHERE run_id = ?`
  ).get(newest.id) as { count: number; characters: number };
  check(
    'persisted logs stay within row and character limits',
    stored.count <= FLOW_RUN_LIMITS.persistedLogEntries
      && stored.characters <= FLOW_RUN_LIMITS.persistedLogCharacters
  );
  check(
    'run payload logs are ordered, capped, and marked truncated',
    !!detail
      && detail.logs.length <= FLOW_RUN_LIMITS.responseLogEntries
      && detail.logs.every((entry: any, index: number, entries: any[]) =>
        index === 0 || entries[index - 1].id < entry.id
      )
      && detail.logs_truncated
  );

  let denied = false;
  try {
    listFlowRuns(flow.id, 10, 'worker-b');
  } catch (error) {
    denied = error instanceof FlowRunAccessError;
  }
  check('sessions cannot read flow runs from another project', denied);
  check(
    'same-project sessions may inspect the flow even when they are not a node',
    listFlowRuns(flow.id, 10, 'viewer-a').length === 2
  );
  const insertRun = db.prepare(
    `INSERT INTO agent_flow_runs
       (id, flow_id, goal, status, started_at, completed_at)
     VALUES (?, ?, ?, 'completed', ?, ?)`
  );
  for (let index = 0; index < FLOW_RUN_LIMITS.recentRuns + 5; index++) {
    const timestamp = new Date(Date.parse('2026-10-01T00:00:00Z') + index).toISOString();
    insertRun.run(`bounded-${index}`, flow.id, `Bounded ${index}`, timestamp, timestamp);
  }
  check(
    'recent-run responses enforce their maximum even for oversized limits',
    listFlowRuns(flow.id, 10_000).length === FLOW_RUN_LIMITS.recentRuns
  );
  const publicFlow = toPublicAgentFlow(getFlow(flow.id)!);
  check(
    'general flow DTOs omit persisted input and output paths',
    publicFlow.current_run?.node_runs.every((nodeRun: any) =>
      !Object.prototype.hasOwnProperty.call(nodeRun, 'input_path')
      && !Object.prototype.hasOwnProperty.call(nodeRun, 'output_path')
    ) === true
      && !JSON.stringify(publicFlow).includes(flowRoot)
  );

  const deletedNodeFlow = createFlow('project-a', 'Historical topology', 'Delete topology');
  const deletedNode = addFlowNode(deletedNodeFlow.id, {
    sessionId: 'viewer-a',
    name: 'Historical worker',
    role: 'reviewer',
  });
  const deletedNodeRun = startFlow(deletedNodeFlow.id);
  await waitFor(() => getFlow(deletedNodeFlow.id)?.status === 'completed');
  const beforeNodeDelete = getFlowRunDetail(
    deletedNodeFlow.id,
    deletedNodeRun.id,
    'viewer-a'
  );
  check('completed flow nodes can be deleted', deleteFlowNode(deletedNodeFlow.id, deletedNode.id));
  const afterNodeDelete = getFlowRunDetail(
    deletedNodeFlow.id,
    deletedNodeRun.id,
    'viewer-a'
  );
  check(
    'node deletion preserves snapshotted run output and logs',
    afterNodeDelete?.node_runs[0]?.node_name === 'Historical worker'
      && afterNodeDelete.node_runs[0].role === 'reviewer'
      && afterNodeDelete.node_runs[0].session_name === 'Viewer A'
      && afterNodeDelete.node_runs[0].output?.text === beforeNodeDelete?.node_runs[0]?.output?.text
      && afterNodeDelete.logs.length > 0
  );

  check('completed flow sessions can be deleted', deleteSession('worker-a'));
  const afterSessionDelete = getFlowRunDetail(flow.id, newest.id, 'viewer-a');
  check(
    'session deletion preserves snapshotted run output and log history',
    afterSessionDelete?.node_runs[0]?.node_name === 'Build step'
      && afterSessionDelete.node_runs[0].session_id === 'worker-a'
      && afterSessionDelete.node_runs[0].session_name === 'Worker A'
      && !!afterSessionDelete.node_runs[0].output
      && afterSessionDelete.logs.length > 0
  );

  check('completed flow topology can be deleted', deleteFlow(deletedNodeFlow.id));
  const archivedDetail = getFlowRunDetail(
    deletedNodeFlow.id,
    deletedNodeRun.id,
    'viewer-a'
  );
  const archivedArtifacts = db.prepare(
    `SELECT COUNT(*) AS count,
            SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted_count
     FROM agent_flow_artifacts WHERE run_id = ?`
  ).get(deletedNodeRun.id) as { count: number; deleted_count: number };
  check(
    'flow deletion retains queryable snapshots and logs after removing physical artifacts',
    getFlow(deletedNodeFlow.id) === null
      && listFlowRuns(deletedNodeFlow.id, 10, 'viewer-a').length === 1
      && archivedDetail?.flow_name === 'Historical topology'
      && archivedDetail.node_runs[0]?.node_name === 'Historical worker'
      && archivedDetail.node_runs[0].output === null
      && archivedDetail.logs.length > 0
      && archivedArtifacts.count > 0
      && archivedArtifacts.deleted_count === archivedArtifacts.count
  );

  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} agent-flow output checks passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
});
