import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-tab-close-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'tab-close.db');
process.env.CLI_MANAGER_FLOW_DIR = path.join(root, 'flow-artifacts');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');

const { getDb } = require('../src/db/db');
const { createContainer } = require('../src/relationships/containers');
const { createSession, getSession } = require('../src/nodes/sessions/sessions');
const { syncCopilotApp } = require('../src/cli/copilot-app-sync');
const {
  cleanupClosedCopilotProjectTabs,
  closeTab,
  createTab,
  getAllTabs,
  getGeneralTabId,
  getTab,
  getTabClosePlan,
} = require('../src/projects/tabs');
const { closeProjectTab } = require('../src/db/project-close');
const {
  addFlowNode,
  createFlow,
  getFlow,
  getFlowRunDetail,
  setFlowExecutorForTests,
  startFlow,
} = require('../src/automation/agent-flows');

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function setRuntime(sessionId: string, status: 'idle' | 'running' | 'waiting', windowId: number | null) {
  const runtimeState = windowId === null
    ? 'inactive'
    : status === 'idle'
      ? 'waiting'
      : status;
  getDb().prepare(
    `UPDATE sessions
     SET status = ?,
         terminal_window_id = ?,
         terminal_runtime_state = ?,
         terminal_launch_generation = CASE WHEN ? IS NULL THEN 0 ELSE 1 END,
         terminal_launch_started_at =
           CASE WHEN ? IS NULL THEN NULL ELSE '2026-09-14T06:00:00.000Z' END,
         active_permission_mode =
           CASE WHEN ? IS NULL THEN NULL ELSE permission_mode END,
         active_no_ask_user =
           CASE WHEN ? IS NULL THEN NULL ELSE no_ask_user END
     WHERE id = ?`
  ).run(
    status,
    windowId,
    runtimeState,
    windowId,
    windowId,
    windowId,
    windowId,
    sessionId
  );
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
  const generalId = getGeneralTabId();
  const stopped: string[] = [];
  const stopRuntime = async (session: any) => {
    stopped.push(session.id);
  };

  const choiceTab = createTab('Needs a choice');
  const choiceSession = createSession('Choice session', 10, 20, choiceTab.id);
  const cancelled = await closeProjectTab(choiceTab.id, undefined, stopRuntime);
  check(
    'a non-empty project requires an explicit choice',
    !cancelled.ok && cancelled.error === 'session_action_required'
  );
  check('cancelling makes no server-side changes', getTab(choiceTab.id)?.session_count === 1);
  check('cancelling never invokes runtime termination', stopped.length === 0);
  check('the cancelled session remains in its project', getSession(choiceSession.id)?.tab_id === choiceTab.id);
  const invalid = await (closeProjectTab as any)(choiceTab.id, 'discard', stopRuntime);
  check('invalid close actions are rejected explicitly', !invalid.ok && invalid.error === 'invalid_action');
  check('invalid close actions leave the project untouched', getTab(choiceTab.id)?.session_count === 1);

  const activeOnlyTab = createTab('Flow only');
  db.prepare(
    `INSERT INTO agent_flows (id, tab_id, name, goal, status)
     VALUES ('flow-only', ?, 'Flow only', 'Stay safe', 'paused')`
  ).run(activeOnlyTab.id);
  db.prepare(
    `INSERT INTO agent_flow_runs
       (id, flow_id, flow_name, tab_id, tab_name, goal, status)
     VALUES ('flow-only-run', 'flow-only', 'Flow only', ?, 'Flow only', 'Stay safe', 'paused')`
  ).run(activeOnlyTab.id);
  const activeOnlyBlocked = await closeProjectTab(activeOnlyTab.id, undefined, stopRuntime);
  check(
    'an active flow requires an explicit close choice even without sessions',
    !activeOnlyBlocked.ok
      && activeOnlyBlocked.error === 'flow_action_required'
      && activeOnlyBlocked.activeFlowIds?.includes('flow-only') === true
      && getTab(activeOnlyTab.id) !== null
  );
  const activeOnlyMoved = await closeProjectTab(activeOnlyTab.id, 'move', stopRuntime);
  check(
    'flow-only projects can preserve active runs by moving them to General',
    activeOnlyMoved.ok
      && getFlow('flow-only')?.tab_id === generalId
      && getFlow('flow-only')?.status === 'paused'
  );

  const moveTab = createTab('Move sessions');
  const movingA = createSession('Moving A', 10, 20, moveTab.id);
  const movingB = createSession('Moving B', 30, 40, moveTab.id);
  const movingContainer = createContainer('Moving container', 'context', {}, moveTab.id);
  db.prepare('UPDATE sessions SET container_id = ? WHERE id = ?').run(movingContainer.id, movingA.id);
  setRuntime(movingA.id, 'running', 501);
  setRuntime(movingB.id, 'waiting', 502);
  db.prepare(
    `INSERT INTO context_links
      (id, source_session_id, target_session_id, link_type)
     VALUES ('moving-link', ?, ?, 'full_history')`
  ).run(movingA.id, movingB.id);
  db.prepare(
    `INSERT INTO agent_flows (id, tab_id, name, goal, status)
     VALUES ('moving-flow', ?, 'Move flow', 'Test project close', 'paused')`
  ).run(moveTab.id);
  db.prepare(
    `INSERT INTO agent_flow_nodes (id, flow_id, session_id, name, role)
     VALUES ('moving-node', 'moving-flow', ?, 'Moving node', 'worker')`
  ).run(movingA.id);
  db.prepare(
    `INSERT INTO agent_flow_runs
       (id, flow_id, flow_name, tab_id, tab_name, goal, status)
     VALUES ('moving-run', 'moving-flow', 'Move flow', ?, 'Move sessions',
       'Test project close', 'paused')`
  ).run(moveTab.id);
  db.prepare(
    `INSERT INTO agent_flow_node_runs
       (run_id, node_id, node_name, node_role, session_id, session_name, status)
     VALUES ('moving-run', 'moving-node', 'Moving node', 'worker', ?, 'Moving A',
       'waiting_approval')`
  ).run(movingA.id);
  check(
    'close preflight identifies paused flows as active',
    getTabClosePlan(moveTab.id).activeFlowIds?.includes('moving-flow') === true
  );

  const moved = await closeProjectTab(moveTab.id, 'move', stopRuntime);
  check('move path closes the project', moved.ok && moved.result.action === 'move');
  check(
    'move path deletes the project row for a fresh tab read',
    getTab(moveTab.id) === null && !getAllTabs().some((tab: any) => tab.id === moveTab.id)
  );
  check('move path does not stop managed terminals', stopped.length === 0);
  check(
    'move path preserves live session state',
    getSession(movingA.id)?.tab_id === generalId
      && getSession(movingA.id)?.status === 'running'
      && getSession(movingA.id)?.terminal_window_id === 501
      && getSession(movingB.id)?.status === 'waiting'
  );
  check(
    'move path keeps containers and membership together in General',
    (db.prepare('SELECT tab_id FROM containers WHERE id = ?').get(movingContainer.id) as any)
      ?.tab_id === generalId
      && getSession(movingA.id)?.container_id === movingContainer.id
  );
  check(
    'move path preserves relationships between moved sessions',
    !!db.prepare("SELECT 1 FROM context_links WHERE id = 'moving-link'").get()
  );
  check(
    'move path preserves project-scoped flows and active runs in General',
    getFlow('moving-flow')?.tab_id === generalId
      && getFlow('moving-flow')?.status === 'paused'
      && moved.ok
      && moved.result.movedFlowIds.includes('moving-flow')
      && moved.result.deletedFlowIds.length === 0
  );

  const terminateTab = createTab('Terminate sessions');
  const terminatingA = createSession('Terminating A', 10, 20, terminateTab.id);
  const terminatingB = createSession('Terminating B', 30, 40, terminateTab.id);
  const terminatingContainer = createContainer('Terminating container', 'context', {}, terminateTab.id);
  const completedFlow = createFlow(terminateTab.id, 'Completed flow', 'Keep its history');
  const completedNode = addFlowNode(completedFlow.id, {
    sessionId: terminatingB.id,
    name: 'Completed node',
    role: 'worker',
  });
  const completedRunId = 'completed-close-run';
  const completedOutputDir = path.join(
    process.env.CLI_MANAGER_FLOW_DIR!,
    completedRunId,
    completedNode.id,
    'attempt-1'
  );
  const completedOutputPath = path.join(completedOutputDir, 'output.md');
  fs.mkdirSync(completedOutputDir, { recursive: true });
  fs.writeFileSync(completedOutputPath, 'completed output');
  db.prepare(
    `INSERT INTO agent_flow_runs
       (id, flow_id, flow_name, tab_id, tab_name, goal, status, completed_at)
     VALUES (?, ?, 'Completed flow', ?, 'Terminate sessions', 'Keep its history',
       'completed', datetime('now'))`
  ).run(completedRunId, completedFlow.id, terminateTab.id);
  db.prepare(
    `INSERT INTO agent_flow_node_runs
       (run_id, node_id, node_name, node_role, node_position,
        session_id, session_name, session_status_snapshot, status, attempt,
        output_path, completed_at)
     VALUES (?, ?, 'Completed node', 'worker', 0, ?, 'Terminating B', 'idle',
       'completed', 1, ?, datetime('now'))`
  ).run(completedRunId, completedNode.id, terminatingB.id, completedOutputPath);
  db.prepare(
    `INSERT INTO agent_flow_artifacts
       (id, run_id, node_id, attempt, kind, path)
     VALUES ('completed-close-artifact', ?, ?, 1, 'output', ?)`
  ).run(completedRunId, completedNode.id, completedOutputPath);
  db.prepare(
    `INSERT INTO agent_flow_logs
       (run_id, node_id, attempt, stream, message, created_at)
     VALUES (?, ?, 1, 'stdout', 'completed log', datetime('now'))`
  ).run(completedRunId, completedNode.id);
  setRuntime(terminatingA.id, 'running', 601);
  const terminated = await closeProjectTab(terminateTab.id, 'terminate', stopRuntime);
  check('terminate path closes the project', terminated.ok && terminated.result.action === 'terminate');
  check(
    'terminate path deletes the project row for a fresh tab read',
    getTab(terminateTab.id) === null && !getAllTabs().some((tab: any) => tab.id === terminateTab.id)
  );
  check(
    'terminate path uses the managed runtime lifecycle',
    stopped.includes(terminatingA.id) && !stopped.includes(terminatingB.id)
  );
  check(
    'terminate path removes all project sessions atomically',
    getSession(terminatingA.id) === null && getSession(terminatingB.id) === null
  );
  check(
    'terminate path removes project containers',
    !db.prepare('SELECT 1 FROM containers WHERE id = ?').get(terminatingContainer.id)
  );
  const retainedArtifact = db.prepare(
    "SELECT deleted_at FROM agent_flow_artifacts WHERE id = 'completed-close-artifact'"
  ).get() as { deleted_at: string | null } | undefined;
  const retainedHistory = getFlowRunDetail(completedFlow.id, completedRunId);
  check(
    'completed project close removes physical artifacts through shared cleanup',
    !fs.existsSync(path.join(process.env.CLI_MANAGER_FLOW_DIR!, completedRunId))
      && !!retainedArtifact?.deleted_at
  );
  check(
    'completed project close retains immutable run steps and logs',
    retainedHistory?.node_runs[0]?.node_name === 'Completed node'
      && retainedHistory.logs.some((entry: any) => entry.message === 'completed log')
      && retainedHistory.node_runs[0]?.output === null
  );

  const windowsTab = createTab('Windows managed runtime');
  const windowsSession = createSession('Windows worker', 10, 20, windowsTab.id);
  db.prepare(
    `UPDATE sessions
     SET status = 'waiting',
         terminal_runtime_state = 'waiting',
         terminal_launch_generation = 7,
         terminal_launch_started_at = '2026-09-14T06:00:00.000Z',
         terminal_runtime_id = 'AIGraph-windows-worker-launch',
         terminal_process_id = 4321,
         terminal_process_started_at = '2026-09-14T06:00:01.000Z',
         active_permission_mode = permission_mode,
         active_no_ask_user = no_ask_user
     WHERE id = ?`
  ).run(windowsSession.id);
  let stoppedWindowsIdentity = '';
  const windowsClosed = await closeProjectTab(
    windowsTab.id,
    'terminate',
    async (session: any) => {
      stoppedWindowsIdentity = [
        session.terminal_runtime_id,
        session.terminal_process_id,
        session.terminal_process_started_at,
      ].join(':');
    }
  );
  check(
    'Windows managed sessions terminate through their exact durable process identity',
    windowsClosed.ok &&
    stoppedWindowsIdentity ===
      'AIGraph-windows-worker-launch:4321:2026-09-14T06:00:01.000Z' &&
    getSession(windowsSession.id) === null
  );

  const emptyTab = createTab('Empty project');
  const emptyContainer = createContainer('Empty container', 'context', {}, emptyTab.id);
  const empty = await closeProjectTab(emptyTab.id, undefined, stopRuntime);
  check('zero-session projects close without a choice', empty.ok && empty.result.action === 'empty');
  check(
    'zero-session close preserves containers in General',
    (db.prepare('SELECT tab_id FROM containers WHERE id = ?').get(emptyContainer.id) as any)
      ?.tab_id === generalId
  );

  const failureTab = createTab('Runtime failure');
  const stoppedBeforeFailure = createSession('Stops successfully', 10, 20, failureTab.id);
  const failedRuntime = createSession('Cannot stop', 30, 40, failureTab.id);
  setRuntime(stoppedBeforeFailure.id, 'running', 701);
  setRuntime(failedRuntime.id, 'running', 702);
  const runtimeFailure = await closeProjectTab(
    failureTab.id,
    'terminate',
    async (session: any) => {
      if (session.id === failedRuntime.id) throw new Error('Terminal refused to close');
    }
  );
  check(
    'runtime failure is explicit',
    !runtimeFailure.ok
      && runtimeFailure.error === 'session_termination_failed'
      && runtimeFailure.failedSessionIds?.includes(failedRuntime.id) === true
      && runtimeFailure.stoppedSessionIds?.includes(stoppedBeforeFailure.id) === true
  );
  check('runtime failure leaves the project and records intact', getTab(failureTab.id)?.session_count === 2);
  check(
    'successful partial shutdown is recorded while the failed runtime stays live',
    getSession(stoppedBeforeFailure.id)?.status === 'idle'
      && getSession(stoppedBeforeFailure.id)?.terminal_window_id === null
      && getSession(failedRuntime.id)?.status === 'running'
      && getSession(failedRuntime.id)?.terminal_window_id === 702
  );

  const unmanagedTab = createTab('Unmanaged live project');
  const unmanaged = createSession('External live session', 10, 20, unmanagedTab.id);
  setRuntime(unmanaged.id, 'waiting', null);
  let unmanagedStopCalls = 0;
  const unmanagedResult = await closeProjectTab(
    unmanagedTab.id,
    'terminate',
    async () => { unmanagedStopCalls++; }
  );
  check(
    'unmanaged live sessions block destructive close before side effects',
    !unmanagedResult.ok
      && unmanagedResult.error === 'unmanaged_live_sessions'
      && unmanagedStopCalls === 0
  );
  check('blocked unmanaged session remains unchanged', getSession(unmanaged.id)?.status === 'waiting');

  const activeTab = createTab('Active flow termination');
  const activeSession = createSession('Tracked flow worker', 10, 20, activeTab.id);
  const activeSessionB = createSession('Second tracked worker', 30, 40, activeTab.id);
  db.prepare(
    `UPDATE sessions SET permission_mode = 'workspace_tools'
     WHERE id IN (?, ?)`
  ).run(activeSession.id, activeSessionB.id);
  const activeFlow = createFlow(activeTab.id, 'Tracked flow', 'Wait to be cancelled');
  addFlowNode(activeFlow.id, {
    sessionId: activeSession.id,
    name: 'Tracked worker',
    role: 'worker',
  });
  addFlowNode(activeFlow.id, {
    sessionId: activeSessionB.id,
    name: 'Second tracked worker',
    role: 'worker',
  });
  let cancellationsObserved = 0;
  let executorsSettled = 0;
  setFlowExecutorForTests(async (
    _flow: any,
    run: any,
    node: any,
    nodeRun: any,
    signal: AbortSignal
  ) => {
    const artifactDir = path.join(
      process.env.CLI_MANAGER_FLOW_DIR!,
      run.id,
      node.id,
      `attempt-${nodeRun.attempt}`
    );
    fs.mkdirSync(artifactDir, { recursive: true });
    const outputPath = path.join(artifactDir, 'output.md');
    fs.writeFileSync(outputPath, 'partial output');
    return await new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        cancellationsObserved++;
        setTimeout(() => {
          executorsSettled++;
          resolve({
            outcome: 'failed',
            inputPath: '',
            outputPath,
            errorPath: null,
            error: 'cancelled',
          });
        }, 25);
      }, { once: true });
    });
  });
  const activeRun = startFlow(activeFlow.id);
  await waitFor(
    () => getFlow(activeFlow.id)?.current_run?.node_runs
      .filter((nodeRun: any) => nodeRun.status === 'running').length === 2
  );
  const activeClose = await closeProjectTab(activeTab.id, 'terminate', stopRuntime);
  check(
    'terminate close cancels and awaits every tracked flow executor before deletion',
    activeClose.ok && cancellationsObserved === 2 && executorsSettled === 2
  );
  check(
    'terminated active flow leaves failed history but no process artifacts',
    getFlow(activeFlow.id) === null
      && getSession(activeSession.id) === null
      && getSession(activeSessionB.id) === null
      && getFlowRunDetail(activeFlow.id, activeRun.id)?.status === 'failed'
      && !fs.existsSync(path.join(process.env.CLI_MANAGER_FLOW_DIR!, activeRun.id))
  );

  const bypassTab = createTab('Lifecycle required');
  const bypassSession = createSession('Still live', 10, 20, bypassTab.id);
  setRuntime(bypassSession.id, 'running', 750);
  const bypass = closeTab(bypassTab.id, 'terminate', [bypassSession.id]);
  check(
    'destructive database close refuses sessions that bypassed lifecycle shutdown',
    'error' in bypass && bypass.error === 'sessions_not_stopped'
  );
  check('lifecycle guard preserves the live project', getTab(bypassTab.id)?.session_count === 1);

  const changedTab = createTab('Changed during close');
  const changedSession = createSession('Original session', 10, 20, changedTab.id);
  setRuntime(changedSession.id, 'running', 801);
  const changed = await closeProjectTab(
    changedTab.id,
    'terminate',
    async () => {
      createSession('Late session', 30, 40, changedTab.id);
    }
  );
  check(
    'a changed session set aborts the database close explicitly',
    !changed.ok && changed.error === 'sessions_changed'
  );
  check('session-set conflict leaves the project intact', getTab(changedTab.id)?.session_count === 2);

  const rollbackTab = createTab('Rollback project');
  const rollbackSession = createSession('Rollback session', 10, 20, rollbackTab.id);
  db.exec(`
    CREATE TRIGGER reject_project_close
    BEFORE DELETE ON tabs
    WHEN OLD.id = '${rollbackTab.id}'
    BEGIN
      SELECT RAISE(ABORT, 'forced close failure');
    END;
  `);
  const rollback = await closeProjectTab(rollbackTab.id, 'move', stopRuntime);
  check('database close failures are explicit', !rollback.ok && rollback.error === 'close_failed');
  check(
    'failed database close rolls back session relocation',
    getSession(rollbackSession.id)?.tab_id === rollbackTab.id && getTab(rollbackTab.id) !== null
  );
  db.exec('DROP TRIGGER reject_project_close');

  const copilotTab = createTab('Copilot project');
  const copilotSession = createSession('Copilot project session', 10, 20, copilotTab.id);
  db.prepare(
    `UPDATE tabs
     SET copilot_project_id = 'copilot-project-closed',
         copilot_project_path = '/redacted/project'
     WHERE id = ?`
  ).run(copilotTab.id);
  const closedCopilot = await closeProjectTab(copilotTab.id, 'move', stopRuntime);
  check(
    'closing a Copilot-backed project still moves sessions to General',
    closedCopilot.ok && getSession(copilotSession.id)?.tab_id === generalId
  );
  const copilotSnapshot = {
    available: true,
    projects: [{
      id: 'copilot-project-closed',
      name: 'Copilot project',
      path: '/redacted/project',
      position: 0,
    }],
    chats: [{
      sessionId: '11111111-1111-4111-8111-111111111111',
      title: 'Restored chat',
      projectId: 'copilot-project-closed',
      workspaceId: 'workspace-restored',
      branch: 'main',
      status: 'idle',
      updatedAt: '2026-09-15T00:00:00.000Z',
    }],
  };
  const automaticResync = syncCopilotApp(null, copilotSnapshot);
  const automaticChat = getSession(
    (db.prepare(
      `SELECT id FROM sessions WHERE copilot_session_id = '11111111-1111-4111-8111-111111111111'`
    ).get() as any)?.id
  );
  check(
    'closed Copilot-backed project tabs are not resurrected by automatic app sync',
    automaticResync.changed
      && !getAllTabs().some((tab: any) => tab.copilot_project_id === 'copilot-project-closed')
      && automaticChat?.tab_id === generalId
  );
  db.prepare(
    `INSERT INTO tabs
      (id, name, position, copilot_project_id, copilot_project_path, agent_pool_mode)
     VALUES ('resynced-copilot-tab', 'Copilot project', 99,
       'copilot-project-closed', '/redacted/project', 'selected')`
  ).run();
  const resyncedSession = createSession('Resynced session', 30, 40, 'resynced-copilot-tab');
  const cleaned = cleanupClosedCopilotProjectTabs();
  check(
    'closed Copilot-backed project tabs are not resurrected by later app sync',
    cleaned.includes('resynced-copilot-tab')
      && getTab('resynced-copilot-tab') === null
      && getSession(resyncedSession.id)?.tab_id === generalId
  );
  const explicitReadd = syncCopilotApp(
    '11111111-1111-4111-8111-111111111111',
    copilotSnapshot
  );
  const restoredTab = getAllTabs().find(
    (tab: any) => tab.copilot_project_id === 'copilot-project-closed'
  );
  const restoredChat = getSession(automaticChat!.id);
  const followUpSync = syncCopilotApp(null, copilotSnapshot);
  const survivedTab = getAllTabs().find(
    (tab: any) => tab.copilot_project_id === 'copilot-project-closed'
  );
  check(
    'explicit Copilot re-add clears the tombstone and restores the project tab',
    explicitReadd.changed
      && !!restoredTab
      && restoredChat?.tab_id === restoredTab.id
      && !(db.prepare(
        `SELECT 1 FROM closed_copilot_project_tabs
         WHERE copilot_project_id = 'copilot-project-closed'`
      ).get())
  );
  check(
    'explicitly re-added Copilot project survives later automatic syncs',
    followUpSync.changed === false && survivedTab?.id === restoredTab?.id
  );
  db.prepare(
    `INSERT OR IGNORE INTO closed_copilot_project_tabs (copilot_project_id)
     VALUES ('copilot-project-gone')`
  ).run();
  syncCopilotApp(null, copilotSnapshot);
  check(
    'stale Copilot project tombstones are pruned when absent from the app snapshot',
    !db.prepare(
      `SELECT 1 FROM closed_copilot_project_tabs
       WHERE copilot_project_id = 'copilot-project-gone'`
    ).get()
  );

  check('tab close leaves foreign keys consistent', (db.pragma('foreign_key_check') as unknown[]).length === 0);
}

main()
  .then(() => {
    fs.rmSync(root, { recursive: true, force: true });
    console.log(`\n${total - failed}/${total} project close checks passed`);
    if (failed > 0) process.exit(1);
  })
  .catch((error) => {
    fs.rmSync(root, { recursive: true, force: true });
    console.error(error);
    process.exit(1);
  });
