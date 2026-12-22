import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-agent-flows-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'flow.db');
process.env.CLI_MANAGER_FLOW_DIR = path.join(root, 'artifacts');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');

const { getDb } = require('../src/db/db');
const {
  addFlowEdge,
  addFlowNode,
  buildAgentFlowCopilotArgs,
  configureFlowRuntime,
  createFlow,
  decideFlowApproval,
  deleteFlowEdge,
  getFlow,
  setFlowExecutorForTests,
  setFlowPaused,
  startFlow,
} = require('../src/automation/agent-flows');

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
  db.prepare("INSERT INTO tabs (id, name, position) VALUES ('flow-tab', 'Flow', 1)").run();
  const sessionIds = ['intake', 'orchestrator', 'coder-1', 'coder-2', 'coder-3', 'reviewer', 'qa'];
  for (const id of sessionIds) {
    db.prepare(
      `INSERT INTO sessions
         (id, name, tab_id, token, permission_mode)
       VALUES (?, ?, 'flow-tab', ?, 'workspace_tools')`
    ).run(id, id, `token-${id}`);
  }

  const workspaceArgs = buildAgentFlowCopilotArgs({
    name: 'Workspace worker',
    copilot_app_managed: 0,
    permission_mode: 'workspace_tools',
    no_ask_user: 1,
  }, 'Ship the change', 'agent-coder');
  check(
    'flow prompt args use the node permission policy and preserve independent work',
    workspaceArgs.includes('--allow-all-tools')
      && workspaceArgs.includes('--disallow-temp-dir')
      && workspaceArgs.includes('--no-ask-user')
      && workspaceArgs.includes('--agent')
      && !workspaceArgs.includes('--allow-all-urls')
  );
  const assistedArgs = buildAgentFlowCopilotArgs({
    name: 'Assisted worker',
    copilot_app_managed: 0,
    permission_mode: 'assisted',
    no_ask_user: 0,
  }, 'Review safely');
  check(
    'flow prompt args keep assisted approval instead of silently elevating it',
    assistedArgs.includes('--allow-all-tools')
      && assistedArgs.includes('--experimental')
      && assistedArgs.includes('--assisted-approval')
      && !assistedArgs.includes('--allow-all')
  );
  let externalPolicyError = '';
  try {
    buildAgentFlowCopilotArgs({
      name: 'Mirrored app chat',
      copilot_app_managed: 1,
      permission_mode: 'full_access',
      no_ask_user: 1,
    }, 'Do work');
  } catch (error) {
    externalPolicyError = error instanceof Error ? error.message : String(error);
  }
  check(
    'externally managed sessions are rejected when flow permissions cannot be enforced',
    externalPolicyError.includes('externally managed by GitHub Copilot')
  );

  db.prepare(
    `INSERT INTO sessions
       (id, name, tab_id, token, permission_mode)
     VALUES ('ask-worker', 'Ask worker', 'flow-tab', 'token-ask', 'ask')`
  ).run();
  const askFlow = createFlow('flow-tab', 'Interactive policy', 'Must not elevate');
  addFlowNode(askFlow.id, {
    sessionId: 'ask-worker',
    name: 'Interactive worker',
    role: 'worker',
  });
  let askStartError = '';
  try {
    startFlow(askFlow.id);
  } catch (error) {
    askStartError = error instanceof Error ? error.message : String(error);
  }
  check(
    'flow start rejects interactive approval with an actionable policy error',
    askStartError.includes('Interactive worker')
      && askStartError.includes('cannot run unattended')
      && askStartError.includes('Change this session')
  );
  check(
    'rejected flow start creates no run and does not claim the flow',
    getFlow(askFlow.id).status === 'draft'
      && getFlow(askFlow.id).current_run === null
  );

  const cyclicFlow = createFlow('flow-tab', 'Cyclic root', 'Pick a start node');
  const cyclicFirst = addFlowNode(cyclicFlow.id, {
    sessionId: 'intake', name: 'First', role: 'worker', approvalRequired: true,
  });
  const cyclicSecond = addFlowNode(cyclicFlow.id, {
    sessionId: 'orchestrator', name: 'Second', role: 'worker', approvalRequired: true,
  });
  const firstToSecond = addFlowEdge(cyclicFlow.id, cyclicFirst.id, cyclicSecond.id, 'success');
  const secondToFirst = addFlowEdge(cyclicFlow.id, cyclicSecond.id, cyclicFirst.id, 'success');
  let cyclicStartError = '';
  try {
    startFlow(cyclicFlow.id);
  } catch (error) {
    cyclicStartError = error instanceof Error ? error.message : String(error);
  }
  check(
    'flows with no node lacking incoming edges reject start as having no root',
    cyclicStartError === 'Flow has no root node'
  );
  deleteFlowEdge(cyclicFlow.id, secondToFirst.id);
  startFlow(cyclicFlow.id);
  const rootedRun = getFlow(cyclicFlow.id).current_run;
  check(
    'deleting a node incoming edge makes that node the derived root',
    rootedRun?.node_runs.find((item: any) => item.node_id === cyclicFirst.id)?.status
      === 'waiting_approval'
      && rootedRun?.node_runs.find((item: any) => item.node_id === cyclicSecond.id)?.status
      === 'pending'
      && firstToSecond.target_node_id === cyclicSecond.id
  );

  const flow = createFlow('flow-tab', 'Delivery', 'Implement and verify the requested feature');
  const nodes = {
    intake: addFlowNode(flow.id, {
      sessionId: 'intake', name: 'Intake', role: 'intake', maxRetries: 0,
    }),
    orchestrator: addFlowNode(flow.id, {
      sessionId: 'orchestrator', name: 'Orchestrator', role: 'orchestrator', maxRetries: 0,
    }),
    coder1: addFlowNode(flow.id, {
      sessionId: 'coder-1', name: 'Coder 1', role: 'worker', maxRetries: 1,
    }),
    coder2: addFlowNode(flow.id, {
      sessionId: 'coder-2', name: 'Coder 2', role: 'worker', maxRetries: 1,
    }),
    coder3: addFlowNode(flow.id, {
      sessionId: 'coder-3', name: 'Coder 3', role: 'worker', maxRetries: 0,
    }),
    reviewer: addFlowNode(flow.id, {
      sessionId: 'reviewer', name: 'Reviewer', role: 'reviewer', maxRetries: 1,
    }),
    qa: addFlowNode(flow.id, {
      sessionId: 'qa', name: 'QA', role: 'qa', approvalRequired: true, maxRetries: 0,
    }),
  };

  addFlowEdge(flow.id, nodes.intake.id, nodes.orchestrator.id, 'success');
  addFlowEdge(flow.id, nodes.orchestrator.id, nodes.coder1.id, 'success');
  addFlowEdge(flow.id, nodes.orchestrator.id, nodes.coder2.id, 'success');
  addFlowEdge(flow.id, nodes.orchestrator.id, nodes.coder3.id, 'success');
  addFlowEdge(flow.id, nodes.coder1.id, nodes.reviewer.id, 'success');
  addFlowEdge(flow.id, nodes.coder2.id, nodes.reviewer.id, 'success');
  addFlowEdge(flow.id, nodes.coder3.id, nodes.reviewer.id, 'success');
  addFlowEdge(flow.id, nodes.reviewer.id, nodes.coder1.id, 'reject');
  addFlowEdge(flow.id, nodes.reviewer.id, nodes.qa.id, 'success');

  let activeWorkers = 0;
  let maxActiveWorkers = 0;
  setFlowExecutorForTests(async (_flow: any, run: any, node: any, nodeRun: any) => {
    if (node.role === 'worker') {
      activeWorkers++;
      maxActiveWorkers = Math.max(maxActiveWorkers, activeWorkers);
      await new Promise((resolve) => setTimeout(resolve, 25));
      activeWorkers--;
    }
    const rejected = node.role === 'reviewer' && nodeRun.attempt === 1;
    const transientFailure = node.name === 'Coder 2' && nodeRun.attempt === 1;
    return {
      outcome: transientFailure ? 'failed' : rejected ? 'rejected' : 'completed',
      inputPath: path.join(root, `${node.id}-${nodeRun.attempt}-input.json`),
      outputPath: path.join(root, `${node.id}-${nodeRun.attempt}-output.md`),
      errorPath: null,
      error: null,
    };
  });
  configureFlowRuntime(() => {});

  const run = startFlow(flow.id);
  await waitFor(() => {
    const current = getFlow(flow.id).current_run;
    return current.node_runs.find((item: any) => item.node_id === nodes.qa.id)?.status === 'waiting_approval';
  });

  let current = getFlow(flow.id);
  const runByNode = new Map(
    current.current_run.node_runs.map((item: any) => [item.node_id, item])
  );
  check('three worker nodes fan out concurrently', maxActiveWorkers === 3, String(maxActiveWorkers));
  check('rejected review routes back to the configured coder',
    (runByNode.get(nodes.coder1.id) as any).attempt === 2);
  check('other fan-out workers are not rerun',
    (runByNode.get(nodes.coder3.id) as any).attempt === 1);
  check('a failed worker retries up to its configured limit',
    (runByNode.get(nodes.coder2.id) as any).attempt === 2);
  check('reviewer reruns after corrected worker output',
    (runByNode.get(nodes.reviewer.id) as any).attempt === 2);
  check('QA waits at its human approval gate',
    (runByNode.get(nodes.qa.id) as any).status === 'waiting_approval');

  decideFlowApproval(flow.id, nodes.qa.id, true);
  await waitFor(() => getFlow(flow.id).status === 'completed');
  current = getFlow(flow.id);
  check('approved QA executes once',
    current.current_run.node_runs.find((item: any) => item.node_id === nodes.qa.id)?.attempt === 1);
  check('flow completes after the terminal QA node passes', current.status === 'completed');
  check('run remains queryable with all node states', current.current_run.id === run.id);
  const artifactCount = db.prepare(
    'SELECT COUNT(*) AS count FROM agent_flow_artifacts WHERE run_id = ?'
  ).get(run.id) as { count: number };
  check('each attempt persists input and output artifact pointers', artifactCount.count === 20,
    String(artifactCount.count));
  const stillRunning = db.prepare(
    "SELECT COUNT(*) AS count FROM sessions WHERE status = 'running'"
  ).get() as { count: number };
  check('headless node sessions leave running state when work ends', stillRunning.count === 0);

  const fallback = createFlow('flow-tab', 'Fallback', 'Route a hard failure');
  const primary = addFlowNode(fallback.id, {
    sessionId: 'intake', name: 'Primary', role: 'worker', maxRetries: 0,
  });
  const recovery = addFlowNode(fallback.id, {
    sessionId: 'orchestrator', name: 'Recovery', role: 'worker', maxRetries: 0,
  });
  addFlowEdge(fallback.id, primary.id, recovery.id, 'failure');
  setFlowExecutorForTests(async (_flow: any, _run: any, node: any) => ({
    outcome: node.id === primary.id ? 'failed' : 'completed',
    inputPath: path.join(root, `${node.id}-fallback-input.json`),
    outputPath: path.join(root, `${node.id}-fallback-output.md`),
    errorPath: null,
    error: node.id === primary.id ? 'expected failure' : null,
  }));
  startFlow(fallback.id);
  await waitFor(() => ['completed', 'failed'].includes(getFlow(fallback.id).status));
  const recovered = getFlow(fallback.id);
  check('failure edge activates its recovery node',
    recovered.current_run.node_runs.find((item: any) => item.node_id === recovery.id)?.status === 'completed');
  check('successful fallback completes the flow', recovered.status === 'completed');

  const pausedFlow = createFlow('flow-tab', 'Paused run', 'Wait for approval');
  const pausedNode = addFlowNode(pausedFlow.id, {
    sessionId: 'qa',
    name: 'Approval gate',
    role: 'qa',
    approvalRequired: true,
  });
  startFlow(pausedFlow.id);
  await waitFor(
    () => getFlow(pausedFlow.id).current_run.node_runs
      .find((item: any) => item.node_id === pausedNode.id)?.status === 'waiting_approval'
  );
  setFlowPaused(pausedFlow.id, true);
  let pausedRestartError = '';
  try {
    startFlow(pausedFlow.id);
  } catch (error) {
    pausedRestartError = error instanceof Error ? error.message : String(error);
  }
  const pausedRunCount = db.prepare(
    'SELECT COUNT(*) AS count FROM agent_flow_runs WHERE flow_id = ?'
  ).get(pausedFlow.id) as { count: number };
  check(
    'paused flows atomically reject overlapping starts',
    pausedRestartError.includes('running or paused') && pausedRunCount.count === 1
  );

  db.prepare(
    `INSERT INTO sessions
       (id, name, tab_id, token, permission_mode)
     VALUES ('policy-change', 'Policy change', 'flow-tab', 'token-policy', 'workspace_tools')`
  ).run();
  const policyFlow = createFlow('flow-tab', 'Policy changed', 'Revalidate before execution');
  const policyNode = addFlowNode(policyFlow.id, {
    sessionId: 'policy-change',
    name: 'Guarded worker',
    role: 'worker',
    approvalRequired: true,
  });
  let policyExecutorCalls = 0;
  setFlowExecutorForTests(async () => {
    policyExecutorCalls++;
    return {
      outcome: 'completed',
      inputPath: '',
      outputPath: null,
      errorPath: null,
      error: null,
    };
  });
  startFlow(policyFlow.id);
  await waitFor(
    () => getFlow(policyFlow.id).current_run.node_runs
      .find((item: any) => item.node_id === policyNode.id)?.status === 'waiting_approval'
  );
  db.prepare(
    "UPDATE sessions SET permission_mode = 'ask' WHERE id = 'policy-change'"
  ).run();
  decideFlowApproval(policyFlow.id, policyNode.id, true);
  await waitFor(() => getFlow(policyFlow.id).status === 'failed');
  const rejectedNode = getFlow(policyFlow.id).current_run.node_runs.find(
    (item: any) => item.node_id === policyNode.id
  );
  check(
    'node execution revalidates a permission policy changed after flow start',
    policyExecutorCalls === 0
      && rejectedNode?.status === 'failed'
      && rejectedNode?.error?.includes('cannot run unattended')
  );

  db.prepare(
    `INSERT INTO sessions
       (id, name, status, tab_id, token, permission_mode,
        terminal_runtime_state, terminal_launch_generation,
        terminal_launch_started_at, active_permission_mode, active_no_ask_user)
     VALUES
       ('live-terminal-worker', 'Live terminal worker', 'waiting', 'flow-tab',
        'token-live-terminal', 'workspace_tools', 'waiting', 3,
        '2026-09-14T06:00:00.000Z', 'workspace_tools', 0)`
  ).run();
  const liveTerminalFlow = createFlow(
    'flow-tab',
    'Live terminal overlap',
    'Do not hide the native runtime'
  );
  addFlowNode(liveTerminalFlow.id, {
    sessionId: 'live-terminal-worker',
    name: 'Overlapping worker',
    role: 'worker',
  });
  setFlowExecutorForTests(async () => ({
    outcome: 'completed',
    inputPath: '',
    outputPath: null,
    errorPath: null,
    error: null,
  }));
  startFlow(liveTerminalFlow.id);
  await waitFor(() => getFlow(liveTerminalFlow.id).status === 'completed');
  const liveTerminalSession = db.prepare(
    `SELECT status, terminal_runtime_state, active_permission_mode
     FROM sessions WHERE id = 'live-terminal-worker'`
  ).get() as any;
  check(
    'flow completion restores live terminal truth instead of forcing the session idle',
    liveTerminalSession.status === 'waiting'
      && liveTerminalSession.terminal_runtime_state === 'waiting'
      && liveTerminalSession.active_permission_mode === 'workspace_tools'
  );

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${total - failed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
});
