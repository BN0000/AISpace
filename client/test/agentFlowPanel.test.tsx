import fs from 'node:fs';
import {
  describeFlowActionError,
  getRootNodeIds,
  chooseSelectedRunId,
  isNearLogBottom,
  noRootNodeGuidance,
  orderRecentRuns,
} from '../src/components/panels/AgentFlowPanel';
import { fetchAgentFlowRun, fetchAgentFlowRuns } from '../src/lib/api/api';
import { handleWebSocketMessage } from '../src/hooks/useWebSocket';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { useStore } from '../src/lib/state/store';
import type { AgentFlowEdge, AgentFlowNode, AgentFlowRunSummary } from '../src/types';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function run(id: string, startedAt: string): AgentFlowRunSummary {
  return {
    id,
    flow_id: 'flow-1',
    goal: `${id} goal`,
    status: 'completed',
    started_at: startedAt,
    completed_at: startedAt,
    node_count: 1,
    completed_count: 1,
    failed_count: 0,
    active_count: 0,
  };
}

const older = run('older', '2026-09-13T08:00:00.000Z');
const newest = run('newest', '2026-09-13T10:00:00.000Z');
const middle = run('middle', '2026-09-13T09:00:00.000Z');
const ordered = orderRecentRuns([older, newest, middle]);

check(
  'recent runs are presented newest first',
  ordered.map((item) => item.id).join(',') === 'newest,middle,older'
);
check(
  'an explicit historical run selection is preserved',
  chooseSelectedRunId(ordered, 'older', 'newest') === 'older'
);
check(
  'a missing selection falls back to the current run',
  chooseSelectedRunId(ordered, 'missing', 'middle') === 'middle'
);
check(
  'an empty run list clears selection',
  chooseSelectedRunId([], 'older', 'newest') === null
);

check(
  'log following tolerates a small bottom offset',
  isNearLogBottom({ scrollHeight: 500, scrollTop: 275, clientHeight: 200 })
);
check(
  'scrolling away from the bottom disables automatic following',
  !isNearLogBottom({ scrollHeight: 500, scrollTop: 100, clientHeight: 200 })
);

const rootNodes = [
  { id: 'intake', flow_id: 'flow-1', session_id: 's1', name: 'Intake', role: 'intake',
    instructions: '', approval_required: 0, max_retries: 0, created_at: '' },
  { id: 'worker', flow_id: 'flow-1', session_id: 's2', name: 'Worker', role: 'worker',
    instructions: '', approval_required: 0, max_retries: 0, created_at: '' },
] as AgentFlowNode[];
const rootEdges = [
  { id: 'edge-1', flow_id: 'flow-1', source_node_id: 'intake', target_node_id: 'worker',
    trigger: 'success', created_at: '' },
] as AgentFlowEdge[];
check(
  'flow root indicator uses nodes with no incoming trigger edges',
  getRootNodeIds(rootNodes, rootEdges).join(',') === 'intake'
);
check(
  'cyclic flows are reported as having no visible root',
  getRootNodeIds(rootNodes, [
    ...rootEdges,
    { id: 'edge-2', flow_id: 'flow-1', source_node_id: 'worker', target_node_id: 'intake',
      trigger: 'success', created_at: '' },
  ] as AgentFlowEdge[]).length === 0
);
check(
  'bare no-root flow errors are replaced with guidance',
  describeFlowActionError('Flow has no root node') === noRootNodeGuidance
);

const panelSource = fs.readFileSync(
  new URL('../src/components/panels/AgentFlowPanel.tsx', import.meta.url),
  'utf8'
);
check(
  'run output is event-driven with reconnect recovery instead of interval polling',
  panelSource.includes('flowRunInvalidations')
    && panelSource.includes('realtimeEpoch')
    && !panelSource.includes('setInterval(')
);
check(
  'flow panel can be explicitly unpinned without hidden auto-reselection',
  panelSource.includes('const closeFlowPanel = () => {')
    && panelSource.includes('setActiveFlow(null);')
    && panelSource.includes('tooltip="Unpin and close flow"')
    && panelSource.includes('if (!showFlowPanel || !activeTabId) return;')
);

useStore.setState({ flowRunInvalidations: {} });
handleWebSocketMessage({ type: 'flow:run-updated', flowId: 'flow-1', runId: 'run-1' });
handleWebSocketMessage({ type: 'flow:run-updated', flowId: 'flow-1', runId: 'run-1' });
check(
  'live run messages invalidate only the addressed run',
  useStore.getState().flowRunInvalidations['run-1'] === 2
    && useStore.getState().flowRunInvalidations['run-2'] === undefined
);

async function finish() {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ input: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ input: String(input), init });
    if (String(input) === '/api/local-capability') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          capability: 'test-capability',
          header: 'X-CLI-Manager-Capability',
          realtimeProtocol: 'cli-manager.realtime.v1',
          realtimeCapabilityPrefix: 'cli-manager.capability.',
        }),
      } as Response;
    }
    const apiCallCount = calls.filter((call) => call.input !== '/api/local-capability').length;
    return {
      ok: true,
      status: 200,
      json: async () => apiCallCount === 1 ? [] : {
        id: 'run/id',
        flow_id: 'flow/id',
        goal: 'goal',
        status: 'completed',
        started_at: '2026-09-13T10:00:00Z',
        completed_at: '2026-09-13T10:01:00Z',
        node_runs: [],
        logs: [],
        logs_truncated: false,
      },
    } as Response;
  }) as typeof fetch;
  try {
    resetLocalCapability();
    await fetchAgentFlowRuns('flow/id', 7);
    await fetchAgentFlowRun('flow/id', 'run/id');
    const apiCalls = calls.filter((call) => call.input !== '/api/local-capability');
    check(
      'run APIs scope identifiers in the URL and disable caching',
      apiCalls[0]?.input === '/api/agent-flows/flow%2Fid/runs?limit=7'
        && apiCalls[1]?.input === '/api/agent-flows/flow%2Fid/runs/run%2Fid'
        && apiCalls.every((call) =>
          call.init?.cache === 'no-store'
          && new Headers(call.init.headers).get('Accept') === 'application/json'
          && new Headers(call.init.headers).get('X-CLI-Manager-Capability') === 'test-capability'
        )
    );
  } finally {
    resetLocalCapability();
    globalThis.fetch = originalFetch;
  }

  console.log(`\n${total - failed}/${total} agent-flow panel checks passed`);
  if (failed > 0) process.exit(1);
}

finish().catch((error) => {
  console.error(error);
  process.exit(1);
});
