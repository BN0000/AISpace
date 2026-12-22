import React, { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { routedPath, type RouteOffset } from '../../lib/graph/edgeLanes';

const colors: Record<string, string> = {
  success: '#f97316',
  reject: '#eab308',
  failure: '#ef4444',
};

function FlowEdge({
  id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd,
}: EdgeProps) {
  const route = (data?.routeOffset as RouteOffset | undefined) ??
    { x: 0, y: 0, lane: 0, grouped: false, labelT: 0.5, loop: 0 };
  const [path, labelX, labelY] =
    routedPath(sourceX, sourceY, targetX, targetY, route) ??
    getBezierPath({
      sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
    });
  const trigger = typeof data?.trigger === 'string' ? data.trigger : 'success';
  const color = colors[trigger] ?? colors.success;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{ stroke: color, strokeWidth: 3, strokeDasharray: trigger === 'success' ? undefined : '7 4' }}
      />
      <EdgeLabelRenderer>
        <span
          className="absolute rounded-full border bg-canvas-surface px-2 py-0.5 text-[9px] uppercase font-semibold pointer-events-none"
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            zIndex: Number(data?.labelZIndex) || undefined,
            borderColor: color,
            color,
          }}
        >
          {trigger}
        </span>
      </EdgeLabelRenderer>
    </>
  );
}

export default memo(FlowEdge);
