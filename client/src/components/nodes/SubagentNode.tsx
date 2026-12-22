import React, { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { CANVAS_SUBAGENT_LAYOUT, type CanvasSubagentActivity } from '../../lib/graph/canvasSubagents';

type ActivityNode = Node<{
  activity: CanvasSubagentActivity;
  selected: boolean;
  dimmed?: boolean;
  onInspect: (id: string) => void;
}, 'subagent'>;

function SubagentNode({ data, id, sourcePosition = Position.Bottom, targetPosition = Position.Top }: NodeProps<ActivityNode>) {
  const { activity, selected, dimmed, onInspect } = data;
  const { item } = activity;
  const agent = item.agent;
  const status = agent?.status;
  const dot = status === 'running' ? 'bg-emerald-400'
    : status === 'completed' ? 'bg-slate-500'
      : status === 'failed' ? 'bg-rose-400' : 'bg-amber-400';
  return (
    <>
      <Handle type="target" position={targetPosition} isConnectable={false} className="!opacity-0 !pointer-events-none" />
      <button
        type="button"
        className={`nodrag nopan flex items-center gap-2 rounded-[5px] border px-2.5 text-left text-[11px] leading-none transition-[background-color,border-color,opacity] duration-150 hover:border-slate-500/60 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-canvas-accent ${selected ? 'border-canvas-accent/50 bg-canvas-accent/10 text-slate-100' : 'border-white/[0.08] bg-canvas-surface/95 text-slate-400'}`}
        style={{ width: CANVAS_SUBAGENT_LAYOUT.nodeWidth, height: CANVAS_SUBAGENT_LAYOUT.nodeHeight, opacity: dimmed ? 0.45 : 1 }}
        aria-label={`Inspect sub-agent ${item.name}, ${status ?? 'unresolved ancestry'}, from ${activity.sessionName}`}
        aria-pressed={selected}
        title={`${item.name}\n${agent ? `${agent.agentType} · ${agent.mode} · ${status}` : 'Unresolved ancestry'}\nFrom: ${item.parentLabel}\nObserved activity, not an editable session`}
        onClick={(event) => { event.stopPropagation(); onInspect(id); }}
      >
        <span aria-hidden="true" data-subagent-status={status ?? 'unresolved'} className={`h-[5px] w-[5px] shrink-0 rounded-full ${dot}`} />
        <span className="min-w-0 truncate">{item.name}</span>
      </button>
      <Handle type="source" position={sourcePosition} isConnectable={false} className="!opacity-0 !pointer-events-none" />
    </>
  );
}

export default memo(SubagentNode);
