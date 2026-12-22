import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  Background,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { Focus, Home, ZoomIn, ZoomOut } from 'lucide-react';
import {
  ancestryLabels,
  buildSubagentGraph,
  SUBAGENT_NODE_HEIGHT,
  SUBAGENT_NODE_WIDTH,
  type SubagentGraphNode,
} from '../../lib/graph/subagentGraph';
import type { Subagent, SubagentSummary } from '../../types';

const statusClasses: Record<Subagent['status'], string> = {
  running: 'border-green-500/70 bg-green-950 text-green-200',
  completed: 'border-sky-500/60 bg-slate-900 text-sky-200',
  failed: 'border-red-500/70 bg-red-950 text-red-200',
};

type ActivityNode = Node<{
  item: SubagentGraphNode;
  selected: boolean;
  onSelect: (id: string) => void;
}, 'activity'>;

function ActivityCard({ data }: NodeProps<ActivityNode>) {
  const { item, selected, onSelect } = data;
  const agent = item.agent;
  const uncertain = item.lineageStatus && !['root', 'linked'].includes(item.lineageStatus);
  const classes = agent ? statusClasses[agent.status] : item.kind === 'session'
    ? 'border-indigo-400 bg-indigo-950 text-indigo-100'
    : 'border-dashed border-amber-500/70 bg-slate-900 text-amber-200';
  return (
    <>
      {item.kind !== 'session' && <Handle type="target" position={Position.Top} isConnectable={false} />}
      <button
        type="button"
        onClick={() => onSelect(item.id)}
        aria-pressed={selected}
        aria-label={`${item.name}${agent ? `, ${agent.agentType}, ${agent.status}` : `, ${item.kind}`}. ${item.parentLabel}. View details`}
        title={`${item.name}${agent ? ` · ${agent.agentType} · ${agent.status}` : ''}`}
        className={`nodrag nopan rounded-lg border px-2.5 py-2 text-left shadow-sm ${classes} ${selected ? 'ring-2 ring-canvas-accent ring-offset-2 ring-offset-gray-950' : ''} focus-visible:outline focus-visible:outline-2 focus-visible:outline-white`}
        style={{ width: SUBAGENT_NODE_WIDTH, height: SUBAGENT_NODE_HEIGHT }}
      >
        <span className="block truncate text-xs font-semibold">{item.name}</span>
        <span className="mt-1 block truncate text-[10px] opacity-90">
          {agent ? `${agent.agentType} · ${agent.mode}` : item.kind === 'session' ? 'Selected session' : 'Not a known agent'}
        </span>
        <span className="mt-1 flex items-center justify-between gap-1 text-[10px]">
          <span>{agent?.status ?? (item.kind === 'session' ? 'Graph root' : 'Unresolved ancestry')}</span>
          {agent && uncertain && <span className="truncate text-amber-300">{ancestryLabels[item.lineageStatus!]}</span>}
        </span>
      </button>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </>
  );
}

const nodeTypes = { activity: ActivityCard };

export function SubagentGraphDetails({ node }: { node: SubagentGraphNode }) {
  const agent = node.agent;
  return (
    <div className="rounded-lg border border-canvas-border bg-canvas-bg/40 p-2.5 text-[11px]" aria-label="Selected agent details">
      <p className="break-words font-semibold text-canvas-text">{node.name}</p>
      {agent ? (
        <>
          <p className="mt-1 break-words text-canvas-muted">{agent.agentType} · {agent.mode} · {agent.status}</p>
          <p className="mt-1 break-words"><span className="text-canvas-muted">Parent: </span>{node.parentLabel}</p>
          <p className="mt-1 text-canvas-muted">
            Evidence: {agent.lineage?.source === 'correlation' ? 'time/cwd correlation only (unproven)' : agent.lineage?.source ?? 'not recorded'}
          </p>
          {agent.startedAt && <p className="mt-1 break-all text-canvas-muted">Started: <time dateTime={agent.startedAt}>{agent.startedAt}</time></p>}
          {agent.finishedAt && <p className="break-all text-canvas-muted">Finished: <time dateTime={agent.finishedAt}>{agent.finishedAt}</time></p>}
          {agent.resultPreview && (
            <div className="mt-2">
              <p className="text-canvas-muted">Result preview</p>
              <p className="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap break-words">{agent.resultPreview}</p>
            </div>
          )}
          <details className="mt-2 text-canvas-muted">
            <summary className="cursor-pointer">Recorded identifiers</summary>
            <dl className="mt-1 space-y-1 break-all">
              <div><dt className="inline">Tool call: </dt><dd className="inline">{agent.toolCallId}</dd></div>
              {agent.sourceSessionId && <div><dt className="inline">Source session: </dt><dd className="inline">{agent.sourceSessionId}</dd></div>}
              {agent.agentId && <div><dt className="inline">Agent: </dt><dd className="inline">{agent.agentId}</dd></div>}
              {agent.childSessionId && <div><dt className="inline">Child session: </dt><dd className="inline">{agent.childSessionId}</dd></div>}
              {agent.lineage?.parentToolCallId && <div><dt className="inline">Recorded parent tool: </dt><dd className="inline">{agent.lineage.parentToolCallId}</dd></div>}
              {agent.lineage?.parentAgentId && <div><dt className="inline">Recorded parent agent: </dt><dd className="inline">{agent.lineage.parentAgentId}</dd></div>}
              {agent.lineage?.parentSessionId && <div><dt className="inline">Recorded parent session: </dt><dd className="inline">{agent.lineage.parentSessionId}</dd></div>}
            </dl>
          </details>
        </>
      ) : <p className="mt-1 text-canvas-muted">{node.parentLabel}</p>}
      {node.detail && <p className="mt-2 break-words text-amber-200/90">{node.detail}</p>}
    </div>
  );
}

interface Props {
  sessionId: string;
  sessionName: string;
  summary: SubagentSummary;
}

function GraphContent({ sessionId, sessionName, summary }: Props) {
  const graph = useMemo(
    () => buildSubagentGraph(summary.rootSessionId ?? sessionId, sessionName, summary.subagents),
    [sessionId, sessionName, summary.rootSessionId, summary.subagents]
  );
  const [selectedId, setSelectedId] = useState(graph.rootId);
  const { fitView, setCenter, zoomIn, zoomOut } = useReactFlow<ActivityNode>();
  const controlId = useId();
  const selectNode = useCallback((id: string) => setSelectedId(id), []);
  const selected = graph.nodes.find((node) => node.id === selectedId) ?? graph.nodes[0];
  useEffect(() => {
    if (!graph.nodes.some((node) => node.id === selectedId)) setSelectedId(graph.rootId);
  }, [graph, selectedId]);
  const nodes: ActivityNode[] = useMemo(() => graph.nodes.map((item) => ({
    id: item.id, type: 'activity', position: item.position,
    width: SUBAGENT_NODE_WIDTH, height: SUBAGENT_NODE_HEIGHT,
    data: { item, selected: item.id === selectedId, onSelect: selectNode },
    draggable: false, connectable: false, deletable: false,
  })), [graph, selectedId, selectNode]);
  const edges: Edge[] = useMemo(() => graph.edges.map((edge) => ({
    id: edge.id, source: edge.source, target: edge.target, type: 'smoothstep',
    ariaLabel: edge.description,
    markerEnd: edge.kind === 'unresolved' ? undefined : {
      type: MarkerType.ArrowClosed, color: edge.kind === 'spawn' ? '#94a3b8' : '#fbbf24',
    },
    style: { stroke: edge.kind === 'spawn' ? '#94a3b8' : '#fbbf24', strokeWidth: 1.5,
      ...(edge.kind !== 'spawn' ? { strokeDasharray: '5 4' } : {}) },
    deletable: false,
  })), [graph]);
  const focusNode = (id: string) => {
    const node = graph.nodes.find((item) => item.id === id);
    if (!node) return;
    setSelectedId(id);
    void setCenter(node.position.x + SUBAGENT_NODE_WIDTH / 2, node.position.y + SUBAGENT_NODE_HEIGHT / 2,
      { zoom: 1, duration: 200 });
  };
  const controlClass = 'rounded border border-canvas-border p-1.5 text-canvas-muted hover:text-canvas-text hover:bg-canvas-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-canvas-accent';
  return (
    <div className="space-y-2" aria-label={`Sub-agent graph for ${sessionName}`}>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Sub-agent graph controls">
        <button type="button" className={controlClass} onClick={() => { void zoomIn(); }} aria-label="Zoom in sub-agent graph" title="Zoom in"><ZoomIn size={13} /></button>
        <button type="button" className={controlClass} onClick={() => { void zoomOut(); }} aria-label="Zoom out sub-agent graph" title="Zoom out"><ZoomOut size={13} /></button>
        <button type="button" className={controlClass} onClick={() => { void fitView({ padding: 0.18, minZoom: 0.04, maxZoom: 1, duration: 200 }); }} aria-label="Fit all sub-agents in graph" title="Fit all"><Focus size={13} /></button>
        <button type="button" className={controlClass} onClick={() => focusNode(graph.rootId)} aria-label="Focus selected session in graph" title="Focus root"><Home size={13} /></button>
        <span className="ml-1 text-[10px] text-canvas-muted">Drag to pan · pinch/scroll to zoom</span>
      </div>
      <div
        className="overflow-hidden rounded-lg border border-canvas-border bg-gray-950"
        style={{ height: 320 }}
        role="region"
        aria-label="Directed sub-agent activity graph"
        aria-describedby={`${controlId}-legend`}
      >
        <ReactFlow<ActivityNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodeClick={(_event, node) => selectNode(node.id)}
          fitView
          fitViewOptions={{ nodes: graph.nodes.filter((node) => node.depth <= 2), padding: 0.15, minZoom: 0.5, maxZoom: 0.9 }}
          minZoom={0.04}
          maxZoom={2}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          colorMode="dark"
          proOptions={{ hideAttribution: true }}
        >
          <Background color="#334155" gap={18} size={1} />
        </ReactFlow>
      </div>
      <p id={`${controlId}-legend`} className="text-[10px] text-canvas-muted">
        Solid arrows: recorded parent → child. Dashed: missing/unknown ancestry, not a proven root child.
        {' '}All recorded statuses are shown; unreported descendants cannot be inferred.
      </p>
      {graph.unresolvedCount > 0 && (
        <p className="text-[10px] text-amber-300">{graph.unresolvedCount} agent{graph.unresolvedCount === 1 ? ' has' : 's have'} unresolved ancestry.</p>
      )}
      {summary.lineageWarnings?.map((warning) => <p key={warning} className="break-words text-[10px] text-amber-300">{warning}</p>)}
      <label htmlFor={`${controlId}-select`} className="block text-[10px] text-canvas-muted">Select and focus a node</label>
      <select
        id={`${controlId}-select`}
        className="w-full min-w-0 rounded border border-canvas-border bg-canvas-bg p-1.5 text-[11px] text-canvas-text"
        value={selected.id}
        onChange={(event) => focusNode(event.target.value)}
      >
        {graph.nodes.map((node) => (
          <option key={node.id} value={node.id}>{node.name}{node.agent ? ` · ${node.agent.agentType} · ${node.agent.status}` : ''}</option>
        ))}
      </select>
      <SubagentGraphDetails node={selected} />
      <details className="text-[11px]">
        <summary className="cursor-pointer text-canvas-muted">Text relationships ({summary.subagents.length} agents)</summary>
        <ul className="mt-2 max-h-52 space-y-1 overflow-y-auto">
          {graph.nodes.filter((node) => node.agent).map((node) => (
            <li key={node.id}>
              <button
                type="button"
                className="w-full rounded border border-canvas-border px-2 py-1.5 text-left hover:bg-canvas-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-canvas-accent"
                onClick={() => focusNode(node.id)}
                aria-current={selectedId === node.id ? 'true' : undefined}
              >
                <span className="block break-words">
                  {node.lineageStatus === 'root' || node.lineageStatus === 'linked'
                    ? `${node.parentLabel} → ${node.name}`
                    : `${node.name}: ${node.parentLabel}`}
                </span>
                <span className="text-[10px] text-canvas-muted">{node.agent!.agentType} · {node.agent!.status}</span>
              </button>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export default function SubagentGraph(props: Props) {
  return (
    <ReactFlowProvider key={props.sessionId}>
      <GraphContent {...props} />
    </ReactFlowProvider>
  );
}
