import React, { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from '@xyflow/react';
import { Pencil, X } from 'lucide-react';
import { deleteContextLink, updateCustomContextLink } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import IconButton from '../common/IconButton';
import { routedPath, type RouteOffset } from '../../lib/graph/edgeLanes';

const edgeStyles: Record<string, { stroke: string; strokeDasharray?: string; label: string }> = {
  full_history: { stroke: '#6366f1', label: 'History' },
  summary: { stroke: '#06b6d4', strokeDasharray: '8 4', label: 'Summary' },
  boundary: { stroke: '#ef4444', strokeDasharray: '4 4', label: 'Boundary' },
  worktree: { stroke: '#22c55e', strokeDasharray: '2 6', label: 'Worktree' },
  custom: { stroke: '#ffffff', label: 'Custom' },
};

function ContextEdge({
  id,
  sourceX, sourceY,
  targetX, targetY,
  sourcePosition, targetPosition,
  data,
  markerEnd,
}: EdgeProps) {
  const { setCustomEditor, addContextLink } = useStore();
  const linkType = (data?.linkType as string) || 'full_history';
  const style = edgeStyles[linkType] || edgeStyles.full_history;
  const customName = typeof data?.customName === 'string' ? data.customName : 'Custom';
  const customDefinition = typeof data?.customDefinition === 'string' ? data.customDefinition : '';
  const label = linkType === 'custom' ? customName : style.label;
  const route = (data?.routeOffset as RouteOffset | undefined) ??
    { x: 0, y: 0, lane: 0, grouped: false, labelT: 0.5, loop: 0 };

  // A lone edge keeps the stock bezier. Every route of a pair that carries
  // several relationships is drawn the same way, so the family stays evenly
  // spaced instead of one of them reverting to a differently shaped curve. The
  // control points still reach out from the handles, so a route leaves and
  // arrives the way React Flow's own edges do.
  let edgePath: string;
  let labelX: number;
  let labelY: number;

  const routed = routedPath(sourceX, sourceY, targetX, targetY, route);
  if (!routed) {
    [edgePath, labelX, labelY] = getBezierPath({
      sourceX, sourceY, sourcePosition,
      targetX, targetY, targetPosition,
    });
  } else {
    [edgePath, labelX, labelY] = routed;
  }

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (data?.linkId) {
      try {
        await deleteContextLink(data.linkId as string);
      } catch (error) {
        window.alert(error instanceof Error ? error.message : 'Could not remove the relationship.');
      }
    }
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: style.stroke,
          strokeWidth: linkType === 'worktree' ? 3 : 2,
          strokeDasharray: style.strokeDasharray,
        }}
        markerEnd={markerEnd}
      />
      <EdgeLabelRenderer>
        <div
          className="absolute pointer-events-auto flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border"
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            zIndex: Number(data?.labelZIndex) || undefined,
            backgroundColor: 'rgb(var(--canvas-surface))',
            borderColor: style.stroke,
            color: style.stroke,
          }}
        >
          {linkType === 'custom' ? (
            <IconButton
              tooltip={`Edit custom relationship: ${label}`}
              onClick={(event) => {
                event.stopPropagation();
                setCustomEditor({
                  kind: 'relationship',
                  initial: { name: customName, definition: customDefinition },
                  onApply: async (definition) => {
                    addContextLink(await updateCustomContextLink(id, definition));
                  },
                });
              }}
              className="flex items-center gap-1 max-w-48"
            >
              <span className="truncate" title={customDefinition}>{label}</span>
              <Pencil size={10} className="shrink-0" />
            </IconButton>
          ) : label}
          <IconButton
            onClick={handleDelete}
            className="ml-1 hover:opacity-100 opacity-60 transition-opacity"
            tooltip={`Remove ${label.toLowerCase()} link`}
          >
            <X size={10} />
          </IconButton>
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

export default memo(ContextEdge);
