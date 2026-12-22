import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ListOrdered } from 'lucide-react';
import type { WorkQueue } from '../../types';
import { cardLookStyle } from '../../lib/graph/nodeLook';

export const QUEUE_COLOR = '#2dd4bf';

/** A work queue on the canvas. Session → queue adds work; queue → session does it. */
export default function QueueNode({ data, selected }: NodeProps) {
  const queue = data.queue as WorkQueue;
  const workers = queue.links.filter((link) => link.role === 'worker').length;
  const producers = queue.links.filter((link) => link.role === 'producer').length;
  const state = queue.paused ? 'Paused' : queue.counts.taken > 0 ? 'Working' : queue.counts.waiting > 0 ? 'Waiting' : 'Empty';
  const stateStyle = queue.paused ? 'text-amber-300 border-amber-400/40'
    : queue.counts.taken > 0 ? 'text-sky-300 border-sky-400/40'
      : queue.counts.waiting > 0 ? 'text-teal-300 border-teal-400/40' : 'text-canvas-muted border-canvas-border';
  return (
    <div
      data-queue-id={queue.id}
      data-card-size={queue.card_size ?? 'medium'}
      data-card-color={queue.card_color ?? 'default'}
      style={cardLookStyle(queue)}
      className={`w-[230px] rounded-2xl border-2 bg-canvas-surface px-3 py-2.5 shadow-lg transition-colors ${selected ? 'border-teal-300' : 'border-teal-400/50'}`}
    >
      <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-teal-400 !border-2 !border-canvas-bg" />
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-teal-400 !border-2 !border-canvas-bg" />
      <div className="flex items-center gap-2">
        <ListOrdered size={15} className="shrink-0 text-teal-300" />
        <span className="truncate text-sm font-semibold text-canvas-text" title={queue.name}>{queue.name}</span>
        <span className={`ml-auto shrink-0 rounded-full border px-1.5 text-[9px] font-semibold uppercase ${stateStyle}`}>{state}</span>
      </div>
      {queue.description && <p className="mt-1 line-clamp-2 text-[11px] text-canvas-muted" title={queue.description}>{queue.description}</p>}
      <div className="mt-1.5 flex gap-1" aria-label="Item counts">
        {([['waiting', 'text-teal-300'], ['taken', 'text-sky-300'], ['done', 'text-emerald-300'], ['failed', 'text-rose-300']] as const).map(([status, color]) => (
          <span key={status} className="flex-1 rounded bg-canvas-bg/60 px-1 py-0.5 text-center" data-count={status}>
            <span className={`block text-xs font-semibold ${color}`}>{queue.counts[status]}</span>
            <span className="block text-[8px] uppercase text-canvas-muted">{status}</span>
          </span>
        ))}
      </div>
      <div className="mt-1.5 flex gap-2 text-[10px] text-canvas-muted">
        <span>{producers} producer{producers === 1 ? '' : 's'}</span>
        <span>{workers} worker{workers === 1 ? '' : 's'}</span>
      </div>
      {workers === 0 && (
        <p className="mt-1 text-[10px] text-teal-300/80">Connect the queue to a session to make it a worker.</p>
      )}
    </div>
  );
}
