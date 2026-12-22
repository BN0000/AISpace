import React, { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { ArrowLeftRight, Mail, Pause } from 'lucide-react';
import { routedPath, type RouteOffset } from '../../lib/graph/edgeLanes';

export const MESSAGE_EDGE_COLOR = '#a78bfa';

function MessageEdge({
  id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, markerStart, selected,
}: EdgeProps) {
  const route = (data?.routeOffset as RouteOffset | undefined) ??
    { x: 0, y: 0, lane: 0, grouped: false, labelT: 0.5, loop: 0 };
  const [path, labelX, labelY] =
    routedPath(sourceX, sourceY, targetX, targetY, route) ??
    getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const pending = Number(data?.pending) || 0;
  const paused = data?.paused === true;
  const active = data?.active === true;
  const onOpen = data?.onOpen as (() => void) | undefined;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        markerStart={markerStart}
        className={active ? 'message-edge-active' : undefined}
        style={{
          stroke: MESSAGE_EDGE_COLOR,
          strokeWidth: selected ? 2.5 : 1.5,
          strokeDasharray: '2 6',
          strokeLinecap: 'round',
          opacity: paused ? 0.35 : 0.9,
        }}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); onOpen?.(); }}
          aria-label={`Messages on this connection${pending ? `: ${pending} waiting` : ''}${paused ? ' (paused)' : ''}`}
          title={paused ? 'Two-way messaging connection (paused)' : 'Two-way messaging connection: both sessions can message each other · click to open messages'}
          className="nodrag nopan absolute flex items-center gap-0.5 rounded-full border bg-canvas-surface px-1 py-px text-[9px] font-semibold pointer-events-auto"
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            zIndex: Number(data?.labelZIndex) || undefined,
            borderColor: `${MESSAGE_EDGE_COLOR}99`,
            color: MESSAGE_EDGE_COLOR,
          }}
        >
          {paused ? <Pause size={8} /> : <Mail size={8} className={active ? 'animate-pulse' : undefined} />}
          <ArrowLeftRight size={8} aria-hidden="true" data-two-way="" />
          {pending > 0 && <span>{pending}</span>}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

export default memo(MessageEdge);
