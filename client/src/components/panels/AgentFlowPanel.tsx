import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock, FileText, GitBranch, Loader2, Pause, Play, Plus, RefreshCw,
  ScrollText, ShieldCheck, Trash2, Workflow, XCircle,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  addAgentFlowEdge, addAgentFlowNode, createAgentFlow, decideAgentFlowNode,
  deleteAgentFlow, deleteAgentFlowEdge, deleteAgentFlowNode, fetchAgentFlowRun,
  fetchAgentFlowRuns, pauseAgentFlow, retryAgentFlowNode,
  startAgentFlow,
} from '../../lib/api/api';
import type {
  AgentFlowEdge, AgentFlowNode, AgentFlowRunDetail, AgentFlowRunSummary,
  FlowNodeRole, FlowTrigger,
} from '../../types';
import IconButton from '../common/IconButton';
import RightPanelFrame from './RightPanelFrame';
import { PromptTemplatesButton } from '../dialogs/PromptTemplates';

const roles: FlowNodeRole[] =
  ['intake', 'orchestrator', 'worker', 'reviewer', 'qa', 'custom'];
const triggers: FlowTrigger[] = ['success', 'reject', 'failure'];

const statusColor: Record<string, string> = {
  pending: 'text-gray-400',
  ready: 'text-blue-300',
  waiting_approval: 'text-yellow-300',
  running: 'text-green-300',
  completed: 'text-indigo-300',
  rejected: 'text-orange-300',
  failed: 'text-red-400',
};

export const noRootNodeGuidance =
  'Flow has no root node. A root is any node with no incoming trigger edge. Pick the step that should run first and click "Set as root" on that node to remove its incoming edges, or delete an incoming edge in Trigger edges.';

export function getRootNodeIds(nodes: AgentFlowNode[], edges: AgentFlowEdge[]): string[] {
  const targets = new Set(edges.map((edge) => edge.target_node_id));
  return nodes.filter((node) => !targets.has(node.id)).map((node) => node.id);
}

export function describeFlowActionError(message: string): string {
  if (message === 'Flow has no root node') return noRootNodeGuidance;
  if (message === 'Every flow node must be reachable from a root node') {
    return `${message}. Connect disconnected/cyclic nodes so every step can be reached from a node marked Root.`;
  }
  return message;
}

function timestampValue(value: string): number {
  const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function orderRecentRuns(runs: AgentFlowRunSummary[]): AgentFlowRunSummary[] {
  return runs
    .map((run, index) => ({ run, index }))
    .sort((left, right) =>
      timestampValue(right.run.started_at) - timestampValue(left.run.started_at)
      || left.index - right.index
    )
    .map(({ run }) => run);
}

export function chooseSelectedRunId(
  runs: AgentFlowRunSummary[],
  selectedRunId: string | null,
  currentRunId?: string | null
): string | null {
  if (selectedRunId && runs.some((run) => run.id === selectedRunId)) return selectedRunId;
  if (currentRunId && runs.some((run) => run.id === currentRunId)) return currentRunId;
  return runs[0]?.id ?? null;
}

export function isNearLogBottom(
  metrics: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
  threshold = 32
): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold;
}

function formatTimestamp(value: string | null): string {
  if (!value) return '—';
  const timestamp = timestampValue(value);
  return timestamp
    ? new Date(timestamp).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : value;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
}

export default function AgentFlowPanel() {
  const {
    showFlowPanel, setShowFlowPanel, flows, removeFlow,
    activeFlowId, setActiveFlow, activeTabId, sessions, flowRunInvalidations,
    invalidateFlowRun, realtimeEpoch,
  } = useStore();
  const tabFlows = flows.filter((flow) => flow.tab_id === activeTabId);
  const flow = tabFlows.find((item) => item.id === activeFlowId) ?? tabFlows[0] ?? null;
  const rootNodeIds = useMemo(
    () => flow ? getRootNodeIds(flow.nodes, flow.edges) : [],
    [flow?.nodes, flow?.edges]
  );
  const rootNodeIdSet = useMemo(() => new Set(rootNodeIds), [rootNodeIds]);
  const hasNoRootNode = !!flow && flow.nodes.length > 0 && rootNodeIds.length === 0;
  const tabSessions = sessions.filter((session) => session.tab_id === activeTabId && session.kind !== 'document');
  const availableSessions = tabSessions.filter(
    (session) => !flow?.nodes.some((node) => node.session_id === session.id)
  );

  const [creating, setCreating] = useState(false);
  const [flowName, setFlowName] = useState('');
  const [goal, setGoal] = useState('');
  const [runGoal, setRunGoal] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [role, setRole] = useState<FlowNodeRole>('worker');
  const [instructions, setInstructions] = useState('');
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [maxRetries, setMaxRetries] = useState(1);
  const [sourceNodeId, setSourceNodeId] = useState('');
  const [targetNodeId, setTargetNodeId] = useState('');
  const [trigger, setTrigger] = useState<FlowTrigger>('success');
  const [error, setError] = useState<string | null>(null);
  const [recentRuns, setRecentRuns] = useState<AgentFlowRunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<AgentFlowRunDetail | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runRefresh, setRunRefresh] = useState(0);
  const [followLogs, setFollowLogs] = useState(true);
  const logsRef = useRef<HTMLDivElement>(null);
  const currentRunId = flow?.current_run?.id ?? null;
  const currentRunRevision = currentRunId
    ? flowRunInvalidations[currentRunId] ?? 0
    : 0;
  const selectedRunRevision = selectedRunId
    ? flowRunInvalidations[selectedRunId] ?? 0
    : 0;
  const scopedRecentRuns = flow
    ? recentRuns.filter((run) => run.flow_id === flow.id)
    : [];
  const selectedRun = scopedRecentRuns.find((run) => run.id === selectedRunId) ?? null;

  useEffect(() => {
    if (!showFlowPanel || !activeTabId) return;
    if (flow && flow.id !== activeFlowId) setActiveFlow(flow.id);
  }, [showFlowPanel, activeTabId, flow?.id, activeFlowId]);

  useEffect(() => {
    if (!availableSessions.some((session) => session.id === sessionId)) {
      setSessionId(availableSessions[0]?.id ?? '');
    }
  }, [flow?.id, availableSessions.length]);

  useEffect(() => {
    setRunGoal('');
  }, [flow?.id]);

  useEffect(() => {
    if (!showFlowPanel || !flow) {
      setRecentRuns([]);
      setSelectedRunId(null);
      setRunDetail(null);
      setRunError(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setRunsLoading(true);
    setRunError(null);
    fetchAgentFlowRuns(flow.id, 25, controller.signal)
      .then((runs) => {
        if (cancelled) return;
        const ordered = orderRecentRuns(runs);
        setRecentRuns(ordered);
        setSelectedRunId((selected) =>
          chooseSelectedRunId(ordered, selected, flow.current_run?.id)
        );
      })
      .catch((reason) => {
        if (!cancelled) {
          setRunError(reason instanceof Error ? reason.message : String(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setRunsLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [showFlowPanel, flow?.id, currentRunId, currentRunRevision, runRefresh, realtimeEpoch]);

  useEffect(() => {
    if (!showFlowPanel || !flow || !selectedRun) {
      setRunDetail(null);
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setDetailLoading(true);
    setRunError(null);
    setRunDetail((current) => current?.id === selectedRun.id ? current : null);
    fetchAgentFlowRun(flow.id, selectedRun.id, controller.signal)
      .then((detail) => {
        if (!cancelled) setRunDetail(detail);
      })
      .catch((reason) => {
        if (!cancelled) {
          setRunError(reason instanceof Error ? reason.message : String(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [showFlowPanel, flow?.id, selectedRun?.id, selectedRunRevision, realtimeEpoch]);

  useEffect(() => {
    if (!runDetail) {
      setSelectedNodeId(null);
      return;
    }
    setSelectedNodeId((selected) => {
      if (selected && runDetail.node_runs.some((nodeRun) => nodeRun.node_id === selected)) {
        return selected;
      }
      return runDetail.node_runs.find((nodeRun) =>
        ['running', 'waiting_approval', 'failed', 'rejected'].includes(nodeRun.status)
      )?.node_id ?? runDetail.node_runs[0]?.node_id ?? null;
    });
  }, [runDetail?.id]);

  const visibleLogs = useMemo(
    () => runDetail?.logs.filter((entry) =>
      selectedNodeId === null || entry.node_id === null || entry.node_id === selectedNodeId
    ) ?? [],
    [runDetail?.logs, selectedNodeId]
  );
  const runNodeNames = useMemo(
    () => new Map(runDetail?.node_runs.map((nodeRun) => [nodeRun.node_id, nodeRun.node_name]) ?? []),
    [runDetail?.node_runs]
  );

  useEffect(() => {
    if (!followLogs || !logsRef.current) return;
    logsRef.current.scrollTop = logsRef.current.scrollHeight;
  }, [visibleLogs, followLogs]);

  const displayedNodeRuns = runDetail?.node_runs
    ?? (selectedRunId === currentRunId ? flow?.current_run?.node_runs : null)
    ?? [];
  const runByNode = useMemo(
    () => new Map(displayedNodeRuns.map((item) => [item.node_id, item])),
    [displayedNodeRuns]
  );
  const selectedNodeRun = runDetail?.node_runs.find(
    (nodeRun) => nodeRun.node_id === selectedNodeId
  ) ?? null;
  const selectedRunIsCurrent = !!selectedRunId && selectedRunId === currentRunId;
  const editable = !!flow && flow.status !== 'running' && flow.status !== 'paused';

  if (!showFlowPanel) return null;

  const act = async (operation: () => Promise<unknown>) => {
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(describeFlowActionError(reason instanceof Error ? reason.message : String(reason)));
    }
  };

  const closeFlowPanel = () => {
    setError(null);
    setActiveFlow(null);
    setShowFlowPanel(false);
  };

  const handleCreate = () => act(async () => {
    if (!activeTabId) throw new Error('Select a project tab first');
    const created = await createAgentFlow(activeTabId, flowName.trim(), goal.trim());
    setActiveFlow(created.id);
    setFlowName('');
    setGoal('');
    setCreating(false);
  });

  const handleAddNode = () => act(async () => {
    if (!flow || !sessionId) return;
    const session = tabSessions.find((item) => item.id === sessionId)!;
    await addAgentFlowNode(flow.id, {
      sessionId,
      name: session.name,
      role,
      instructions,
      approvalRequired,
      maxRetries,
    });
    setInstructions('');
    setApprovalRequired(false);
    setRole('worker');
  });

  const handleAddEdge = () => act(async () => {
    if (!flow || !sourceNodeId || !targetNodeId) return;
    await addAgentFlowEdge(flow.id, sourceNodeId, targetNodeId, trigger);
  });

  const handleSetRoot = (nodeId: string) => act(async () => {
    if (!flow) return;
    const incomingEdges = flow.edges.filter((edge) => edge.target_node_id === nodeId);
    await Promise.all(incomingEdges.map((edge) => deleteAgentFlowEdge(flow.id, edge.id)));
    setSourceNodeId('');
    setTargetNodeId('');
  });

  return (
    <RightPanelFrame
      panel="agent-flow"
      title="Agent Flow"
      subtitle={flow ? `${flow.name} · ${flow.status}` : 'Build and run agent workflows'}
      icon={<Workflow size={16} className="text-orange-400" />}
      widthClass="w-[390px]"
      onClose={closeFlowPanel}
    >
      <div className="p-4 space-y-4">
        <div className="flex gap-2">
          <select
            value={flow?.id ?? ''}
            onChange={(event) => setActiveFlow(event.target.value || null)}
            className="flex-1 bg-canvas-bg border border-canvas-border rounded-lg px-2 py-1.5 text-xs text-canvas-text"
          >
            <option value="">Select a flow</option>
            {tabFlows.map((item) => (
              <option key={item.id} value={item.id}>{item.name} · {item.status}</option>
            ))}
          </select>
          <IconButton
            onClick={closeFlowPanel}
            className="p-2 rounded-lg border border-canvas-border text-canvas-muted hover:text-canvas-text"
            tooltip="Unpin and close flow"
          >
            <XCircle size={14} />
          </IconButton>
          <IconButton
            onClick={() => setCreating(!creating)}
            className="p-2 rounded-lg border border-canvas-border text-canvas-muted hover:text-canvas-text"
            tooltip="Create a flow"
          >
            <Plus size={14} />
          </IconButton>
        </div>

        {creating && (
          <div className="rounded-lg border border-orange-500/30 bg-orange-500/5 p-3 space-y-2">
            <input
              value={flowName}
              onChange={(event) => setFlowName(event.target.value)}
              placeholder="Flow name"
              className="w-full bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
            />
            <textarea
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              placeholder="Overall goal passed to every node"
              rows={3}
              className="w-full bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text resize-y"
            />
            <PromptTemplatesButton value={goal} onChange={setGoal} />
            <button
              disabled={!flowName.trim() || !goal.trim()}
              onClick={handleCreate}
              className="w-full rounded bg-orange-500 disabled:opacity-40 px-3 py-1.5 text-xs font-semibold text-white"
            >
              Create flow
            </button>
          </div>
        )}

        {!flow && !creating && (
          <div className="rounded-lg border border-dashed border-canvas-border px-3 py-8 text-center">
            <Workflow size={24} className="mx-auto mb-2 text-canvas-muted" />
            <p className="text-xs text-canvas-text">No agent flows in this project</p>
            <p className="mt-1 text-[10px] text-canvas-muted">
              Create a flow to connect sessions and inspect its run output.
            </p>
          </div>
        )}

        {flow && (
          <>
            <section className="rounded-lg border border-canvas-border p-3 space-y-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-canvas-text truncate">{flow.name}</h3>
                  <p className="text-[11px] text-canvas-muted mt-1 whitespace-pre-wrap">{flow.goal}</p>
                </div>
                <span className="ml-auto text-[10px] uppercase text-orange-300">{flow.status}</span>
              </div>
              <div className="flex gap-2">
                {flow.status === 'running' ? (
                  <button
                    onClick={() => act(() => pauseAgentFlow(flow.id, true))}
                    className="flex-1 flex items-center justify-center gap-1 rounded border border-yellow-500/40 px-2 py-1.5 text-xs text-yellow-300"
                  >
                    <Pause size={12} /> Pause scheduling
                  </button>
                ) : flow.status === 'paused' ? (
                  <button
                    onClick={() => act(() => pauseAgentFlow(flow.id, false))}
                    className="flex-1 flex items-center justify-center gap-1 rounded border border-green-500/40 px-2 py-1.5 text-xs text-green-300"
                  >
                    <Play size={12} /> Resume
                  </button>
                ) : (
                  <div className="flex-1 space-y-2">
                    <textarea
                      value={runGoal}
                      onChange={(event) => setRunGoal(event.target.value)}
                      placeholder="Describe the concrete task for this run: what to build, fix, or investigate"
                      rows={3}
                      className="w-full bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text resize-y"
                    />
                    <PromptTemplatesButton value={runGoal} onChange={setRunGoal} />
                    <button
                      disabled={flow.nodes.length === 0 || !runGoal.trim() || hasNoRootNode}
                      onClick={() => act(async () => {
                        if (hasNoRootNode) throw new Error('Flow has no root node');
                        const updated = await startAgentFlow(flow.id, runGoal.trim());
                        setSelectedRunId(updated.current_run?.id ?? null);
                      })}
                      className="w-full flex items-center justify-center gap-1 rounded bg-green-600 disabled:opacity-40 px-2 py-1.5 text-xs text-white"
                    >
                      <Play size={12} /> {flow.current_run ? 'Run again' : 'Start flow'}
                    </button>
                  </div>
                )}
                {flow.status !== 'running' && flow.status !== 'paused' && (
                  <IconButton
                    onClick={() => act(async () => {
                      await deleteAgentFlow(flow.id);
                      removeFlow(flow.id);
                    })}
                    className="p-2 rounded border border-red-500/30 text-red-400"
                    tooltip="Delete flow"
                  >
                    <Trash2 size={13} />
                  </IconButton>
                )}
              </div>
            </section>

            {hasNoRootNode && (
              <section className="rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-3 text-[11px] text-yellow-200">
                <p className="font-semibold">Choose a root node before starting this flow.</p>
                <p className="mt-1">
                  The root is the node with no incoming trigger edge. Every node currently has an
                  incoming edge, so this flow has no starting step. Click <span className="font-semibold">Set as root</span>
                  {' '}on the node that should run first, or delete one of its incoming edges below.
                </p>
              </section>
            )}

            <section
              className="rounded-lg border border-canvas-border p-3 space-y-2"
              aria-busy={runsLoading}
            >
              <div className="flex items-center gap-2">
                <Clock size={12} className="text-canvas-muted" />
                <h3 className="text-[11px] uppercase tracking-wider text-canvas-muted font-semibold">
                  Recent runs
                </h3>
                <IconButton
                  onClick={() => {
                    setRunRefresh((value) => value + 1);
                    if (selectedRunId) invalidateFlowRun(selectedRunId);
                  }}
                  className="ml-auto p-1 rounded text-canvas-muted hover:text-canvas-text"
                  tooltip="Refresh run output"
                >
                  <RefreshCw size={12} className={runsLoading || detailLoading ? 'animate-spin' : ''} />
                </IconButton>
              </div>
              {runsLoading && scopedRecentRuns.length === 0 ? (
                <div className="flex items-center gap-2 py-2 text-[11px] text-canvas-muted" role="status">
                  <Loader2 size={12} className="animate-spin" /> Loading runs…
                </div>
              ) : scopedRecentRuns.length === 0 ? (
                <p className="py-2 text-[11px] text-canvas-muted">
                  No runs yet. Enter a concrete task above to start one.
                </p>
              ) : (
                <>
                  <select
                    aria-label="Selected agent flow run"
                    value={selectedRunId ?? ''}
                    onChange={(event) => {
                      setSelectedRunId(event.target.value || null);
                      setFollowLogs(true);
                    }}
                    className="w-full bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
                  >
                    {scopedRecentRuns.map((run, index) => (
                      <option key={run.id} value={run.id}>
                        {index === 0 ? 'Latest · ' : ''}
                        {formatTimestamp(run.started_at)} · {run.status}
                      </option>
                    ))}
                  </select>
                  {selectedRun && (
                    <div className="space-y-1 text-[10px] text-canvas-muted">
                      <p className="line-clamp-2 text-canvas-text">{selectedRun.goal}</p>
                      <div className="flex flex-wrap gap-x-3 gap-y-1">
                        <span>{selectedRun.completed_count}/{selectedRun.node_count} completed</span>
                        <span>Started {formatTimestamp(selectedRun.started_at)}</span>
                        {selectedRun.completed_at && (
                          <span>Finished {formatTimestamp(selectedRun.completed_at)}</span>
                        )}
                        {selectedRun.active_count > 0 && (
                          <span className="text-green-300">{selectedRun.active_count} active</span>
                        )}
                        {selectedRun.failed_count > 0 && (
                          <span className="text-red-400">{selectedRun.failed_count} failed/rejected</span>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
              {runError && (
                <div
                  role="alert"
                  className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-[10px] text-red-300"
                >
                  Could not load run activity: {runError}
                  {runDetail && <span> Showing the last successful snapshot.</span>}
                </div>
              )}
            </section>

            <section className="space-y-2">
              <h3 className="text-[11px] uppercase tracking-wider text-canvas-muted font-semibold">
                Nodes
              </h3>
              {flow.nodes.map((node) => {
                const nodeRun = runByNode.get(node.id);
                const sessionStatus =
                  nodeRun && 'session_status' in nodeRun ? nodeRun.session_status : null;
                const selected = selectedNodeId === node.id;
                const isRoot = rootNodeIdSet.has(node.id);
                return (
                  <div
                    key={node.id}
                    className={`rounded-lg border px-3 py-2 ${
                      selected ? 'border-orange-500/50 bg-orange-500/5' : 'border-canvas-border'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedNodeId(node.id)}
                      className="w-full flex items-center gap-2 text-left"
                      aria-pressed={selected}
                    >
                      <span className="text-xs text-canvas-text font-medium truncate">{node.name}</span>
                      <span className="text-[9px] text-canvas-muted uppercase">{node.role}</span>
                      {isRoot && (
                        <span className="rounded bg-orange-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-orange-200">
                          Root
                        </span>
                      )}
                      <span className={`ml-auto text-[10px] ${statusColor[nodeRun?.status ?? 'pending']}`}>
                        {nodeRun?.status.replace('_', ' ') ?? 'not run'}
                        {nodeRun?.attempt ? ` · #${nodeRun.attempt}` : ''}
                      </span>
                    </button>
                    {(nodeRun?.started_at || nodeRun?.completed_at || sessionStatus) && (
                      <p className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-canvas-muted">
                        {sessionStatus && <span>Session: {sessionStatus}</span>}
                        {nodeRun?.started_at && <span>Started {formatTimestamp(nodeRun.started_at)}</span>}
                        {nodeRun?.completed_at && (
                          <span>Finished {formatTimestamp(nodeRun.completed_at)}</span>
                        )}
                      </p>
                    )}
                    {nodeRun?.error && (
                      <p className="mt-1 text-[10px] text-red-400 line-clamp-2">{nodeRun.error}</p>
                    )}
                    <div className="mt-2 flex gap-1">
                      {selectedRunIsCurrent && nodeRun?.status === 'waiting_approval' && (
                        <>
                          <button
                            onClick={() => act(() => decideAgentFlowNode(flow.id, node.id, true))}
                            className="flex items-center gap-1 rounded bg-green-600/20 px-2 py-1 text-[10px] text-green-300"
                          >
                            <ShieldCheck size={10} /> Approve
                          </button>
                          <button
                            onClick={() => act(() => decideAgentFlowNode(flow.id, node.id, false))}
                            className="flex items-center gap-1 rounded bg-red-600/20 px-2 py-1 text-[10px] text-red-300"
                          >
                            <XCircle size={10} /> Reject
                          </button>
                        </>
                      )}
                      {selectedRunIsCurrent &&
                        (nodeRun?.status === 'failed' || nodeRun?.status === 'rejected') &&
                        nodeRun.attempt < node.max_retries + 1 && (
                          <button
                            onClick={() => act(() => retryAgentFlowNode(flow.id, node.id))}
                            className="flex items-center gap-1 rounded bg-blue-600/20 px-2 py-1 text-[10px] text-blue-300"
                          >
                            <RefreshCw size={10} /> Retry
                          </button>
                        )}
                      {editable && (
                        <>
                          {!isRoot && (
                            <button
                              onClick={() => handleSetRoot(node.id)}
                              className="text-[10px] text-orange-300"
                            >
                              Set as root
                            </button>
                          )}
                          <button
                            onClick={() => act(() => deleteAgentFlowNode(flow.id, node.id))}
                            className="ml-auto text-[10px] text-red-400"
                          >
                            Remove
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {editable && availableSessions.length > 0 && (
                <div className="rounded-lg border border-dashed border-canvas-border p-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={sessionId}
                      onChange={(event) => setSessionId(event.target.value)}
                      className="bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
                    >
                      {availableSessions.map((session) => (
                        <option key={session.id} value={session.id}>{session.name}</option>
                      ))}
                    </select>
                    <select
                      value={role}
                      onChange={(event) => setRole(event.target.value as FlowNodeRole)}
                      className="bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
                    >
                      {roles.map((item) => <option key={item}>{item}</option>)}
                    </select>
                  </div>
                  <textarea
                    value={instructions}
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder="Node-specific instructions"
                    rows={2}
                    className="w-full bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text resize-y"
                  />
                  <PromptTemplatesButton value={instructions} onChange={setInstructions} />
                  <div className="flex items-center gap-3 text-[10px] text-canvas-muted">
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={approvalRequired}
                        onChange={(event) => setApprovalRequired(event.target.checked)}
                      />
                      Require approval
                    </label>
                    <label className="flex items-center gap-1 ml-auto">
                      Retries
                      <input
                        type="number"
                        min={0}
                        max={10}
                        value={maxRetries}
                        onChange={(event) => setMaxRetries(Number(event.target.value))}
                        className="w-12 bg-canvas-bg border border-canvas-border rounded px-1 py-0.5"
                      />
                    </label>
                  </div>
                  <button
                    onClick={handleAddNode}
                    className="w-full rounded border border-orange-500/40 px-2 py-1.5 text-xs text-orange-300"
                  >
                    Add session as node
                  </button>
                </div>
              )}
            </section>

            {selectedRunId && (
              <section
                className="rounded-lg border border-canvas-border p-3 space-y-3"
                aria-busy={detailLoading}
              >
                <div className="flex items-center gap-2">
                  <FileText size={12} className="text-canvas-muted" />
                  <h3 className="text-[11px] uppercase tracking-wider text-canvas-muted font-semibold">
                    Execution output
                  </h3>
                  {detailLoading && <Loader2 size={11} className="ml-auto animate-spin text-canvas-muted" />}
                </div>

                {detailLoading && !runDetail ? (
                  <div className="flex items-center gap-2 py-4 text-[11px] text-canvas-muted" role="status">
                    <Loader2 size={12} className="animate-spin" /> Loading output…
                  </div>
                ) : runDetail ? (
                  <>
                    <div className="flex gap-1 overflow-x-auto pb-1">
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(null)}
                        className={`shrink-0 rounded px-2 py-1 text-[10px] ${
                          selectedNodeId === null
                            ? 'bg-orange-500/20 text-orange-200'
                            : 'bg-canvas-bg text-canvas-muted'
                        }`}
                      >
                        All logs
                      </button>
                      {runDetail.node_runs.map((nodeRun) => (
                        <button
                          key={nodeRun.node_id}
                          type="button"
                          onClick={() => setSelectedNodeId(nodeRun.node_id)}
                          className={`shrink-0 rounded px-2 py-1 text-[10px] ${
                            selectedNodeId === nodeRun.node_id
                              ? 'bg-orange-500/20 text-orange-200'
                              : 'bg-canvas-bg text-canvas-muted'
                          }`}
                        >
                          {nodeRun.node_name}
                        </button>
                      ))}
                    </div>

                    {selectedNodeRun ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-canvas-muted">
                          <span className={statusColor[selectedNodeRun.status]}>
                            {selectedNodeRun.status.replace('_', ' ')}
                          </span>
                          <span>Session: {selectedNodeRun.session_name} · {selectedNodeRun.session_status}</span>
                          <span>Attempt {selectedNodeRun.attempt || '—'}</span>
                          <span>{formatTimestamp(selectedNodeRun.started_at)}</span>
                        </div>
                        {selectedNodeRun.output ? (
                          <>
                            {selectedNodeRun.output.truncated && (
                              <p className="text-[9px] text-yellow-300">
                                Showing the latest {formatBytes(selectedNodeRun.output.displayed_bytes)}
                                {' '}of {formatBytes(selectedNodeRun.output.total_bytes)}.
                              </p>
                            )}
                            <pre
                              data-flow-output
                              className="max-h-56 overflow-auto rounded bg-black/30 p-2 text-[10px] leading-relaxed text-canvas-text whitespace-pre-wrap break-words"
                            >
                              {selectedNodeRun.output.text || 'No textual output was captured.'}
                            </pre>
                          </>
                        ) : (
                          <div className="rounded bg-canvas-bg px-2 py-3 text-[10px] text-canvas-muted">
                            {['pending', 'ready', 'waiting_approval', 'running'].includes(selectedNodeRun.status)
                              ? 'Output will appear here while this step runs.'
                              : 'No output was captured for this step.'}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-[10px] text-canvas-muted">
                        Showing timestamped activity across every step in this run.
                      </p>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <ScrollText size={11} className="text-canvas-muted" />
                        <span className="text-[10px] font-medium text-canvas-text">Logs</span>
                        <label className="ml-auto flex items-center gap-1 text-[9px] text-canvas-muted">
                          <input
                            type="checkbox"
                            checked={followLogs}
                            onChange={(event) => setFollowLogs(event.target.checked)}
                          />
                          Follow
                        </label>
                      </div>
                      <div
                        ref={logsRef}
                        data-flow-logs
                        role="log"
                        aria-live="polite"
                        onScroll={(event) => {
                          if (followLogs && !isNearLogBottom(event.currentTarget)) {
                            setFollowLogs(false);
                          }
                        }}
                        className="max-h-64 overflow-auto rounded bg-black/40 p-2 font-mono text-[9px] leading-relaxed"
                      >
                        {visibleLogs.length === 0 ? (
                          <p className="font-sans text-canvas-muted">
                            No log entries have been recorded yet.
                          </p>
                        ) : visibleLogs.map((entry) => (
                          <div
                            key={entry.id}
                            className={
                              entry.stream === 'stderr'
                                ? 'text-red-300'
                                : entry.stream === 'stdout'
                                  ? 'text-canvas-text'
                                  : 'text-blue-300'
                            }
                          >
                            <time className="mr-1.5 text-canvas-muted">
                              [{formatTimestamp(entry.created_at)}]
                            </time>
                            <span className="mr-1.5 uppercase text-canvas-muted">
                              {entry.stream}
                            </span>
                            {entry.node_id && (
                              <span className="mr-1.5 text-canvas-muted">
                                {runNodeNames.get(entry.node_id) ?? 'Step'}
                                {entry.attempt > 0 ? ` #${entry.attempt}` : ''}
                              </span>
                            )}
                            <span className="whitespace-pre-wrap break-words">{entry.message || ' '}</span>
                          </div>
                        ))}
                      </div>
                      {runDetail.logs_truncated && (
                        <p className="text-[9px] text-yellow-300">
                          Older log entries were omitted to keep run data bounded.
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="py-3 text-[10px] text-canvas-muted">
                    Run details are unavailable.
                  </p>
                )}
              </section>
            )}

            {flow.nodes.length > 1 && (
              <section className="space-y-2">
                <h3 className="text-[11px] uppercase tracking-wider text-canvas-muted font-semibold">
                  Trigger edges
                </h3>
                {flow.edges.map((edge) => {
                  const source = flow.nodes.find((node) => node.id === edge.source_node_id);
                  const target = flow.nodes.find((node) => node.id === edge.target_node_id);
                  return (
                    <div key={edge.id} className="flex items-center gap-1.5 text-[10px] text-canvas-muted">
                      <span className="truncate">{source?.name}</span>
                      <GitBranch size={10} className="text-orange-400 shrink-0" />
                      <span className="text-orange-300">{edge.trigger}</span>
                      <span>→</span>
                      <span className="truncate">{target?.name}</span>
                      {editable && (
                        <button
                          onClick={() => act(() => deleteAgentFlowEdge(flow.id, edge.id))}
                          className="ml-auto text-red-400"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
                {editable && (
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={sourceNodeId}
                      onChange={(event) => setSourceNodeId(event.target.value)}
                      className="bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
                    >
                      <option value="">From node</option>
                      {flow.nodes.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
                    </select>
                    <select
                      value={targetNodeId}
                      onChange={(event) => setTargetNodeId(event.target.value)}
                      className="bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
                    >
                      <option value="">To node</option>
                      {flow.nodes.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
                    </select>
                    <select
                      value={trigger}
                      onChange={(event) => setTrigger(event.target.value as FlowTrigger)}
                      className="bg-canvas-bg border border-canvas-border rounded px-2 py-1.5 text-xs text-canvas-text"
                    >
                      {triggers.map((item) => <option key={item}>{item}</option>)}
                    </select>
                    <button
                      disabled={!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId}
                      onClick={handleAddEdge}
                      className="rounded border border-orange-500/40 disabled:opacity-40 px-2 py-1.5 text-xs text-orange-300"
                    >
                      Add edge
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
            {error}
          </div>
        )}
      </div>
    </RightPanelFrame>
  );
}
