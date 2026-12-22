import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Cloud, Database, Lock } from 'lucide-react';
import type { DatabaseNode as DatabaseNodeData } from '../../types';
import { CARD_COLORS } from '../../lib/graph/nodeLook';

export const DATABASE_COLOR = '#f472b6';
export const REMOTE_DATABASE_COLOR = '#38bdf8';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const SIZES: Record<string, { width: number; height: number }> = {
  small: { width: 112, height: 148 },
  medium: { width: 140, height: 184 },
  large: { width: 184, height: 240 },
};

const LOCAL_LOOK = { side: ['#3b1730', '#5b2149', '#3a1631', '#1c0d19'], cap: ['#9d3b7d', '#4a1a3d'], stroke: 'rgba(244, 114, 182, 0.75)', selected: '#fbcfe8', icon: 'text-pink-200', handle: '!bg-pink-400' };
const REMOTE_LOOK = { side: ['#132b3f', '#1d4466', '#14304a', '#0b1724'], cap: ['#3a7fb5', '#173a5a'], stroke: 'rgba(56, 189, 248, 0.75)', selected: '#bae6fd', icon: 'text-sky-200', handle: '!bg-sky-400' };

/**
 * A database on the canvas, drawn as an upright cylinder: pink for SQLite on this computer,
 * sky blue for a remote server from Machines. Session → database reads and writes; database → session only reads.
 */
export default function DatabaseNode({ data, selected }: NodeProps) {
  const database = data.database as DatabaseNodeData;
  const { width, height } = SIZES[database.card_size ?? 'medium'] ?? SIZES.medium;
  const tint = CARD_COLORS.find((color) => color.id === database.card_color)?.tint;
  const id = React.useId().replace(/:/g, '');
  const remote = database.kind === 'remote';
  const look = remote ? REMOTE_LOOK : LOCAL_LOOK;
  const stroke = selected ? look.selected : look.stroke;
  const pad = 1.5;
  const rx = width / 2 - pad;
  const ry = Math.round(width * 0.13);
  const cx = width / 2;
  const top = ry + pad;
  const bottom = height - ry - pad;
  const body = `M${pad},${top} V${bottom} A${rx},${ry} 0 0 0 ${width - pad},${bottom} V${top} Z`;
  const band = (y: number) => `M${pad},${y} A${rx},${ry} 0 0 0 ${width - pad},${y}`;
  const firstBand = top + (bottom - top) * 0.62;
  const secondBand = top + (bottom - top) * 0.82;
  return (
    <div
      data-database-id={database.id}
      data-card-size={database.card_size ?? 'medium'}
      data-card-color={database.card_color ?? 'default'}
      data-database-kind={remote ? 'remote' : 'local'}
      className="relative"
      style={{ width, height, filter: 'drop-shadow(0 10px 14px rgba(0,0,0,0.45))' }}
      title={database.description || (remote ? `${database.name} · ${database.remote ? `${database.remote.engine_label} on ${database.remote.host}` : 'not connected'}` : database.name)}
    >
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} aria-hidden>
        <defs>
          <linearGradient id={`${id}-side`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor={look.side[0]} />
            <stop offset="0.28" stopColor={look.side[1]} />
            <stop offset="0.55" stopColor={look.side[2]} />
            <stop offset="1" stopColor={look.side[3]} />
          </linearGradient>
          <radialGradient id={`${id}-cap`} cx="0.4" cy="0.35" r="0.75">
            <stop offset="0" stopColor={look.cap[0]} />
            <stop offset="1" stopColor={look.cap[1]} />
          </radialGradient>
        </defs>
        <path d={body} fill={`url(#${id}-side)`} />
        {tint && <path d={body} fill={tint} />}
        <path d={band(firstBand)} fill="none" stroke={stroke} strokeOpacity={0.45} strokeWidth={1.5} />
        <path d={band(secondBand)} fill="none" stroke={stroke} strokeOpacity={0.45} strokeWidth={1.5} />
        <path d={body} fill="none" stroke={stroke} strokeWidth={selected ? 2.5 : 1.75} />
        <ellipse cx={cx} cy={top} rx={rx} ry={ry} fill={`url(#${id}-cap)`} stroke={stroke} strokeWidth={selected ? 2.5 : 1.75} />
        {tint && <ellipse cx={cx} cy={top} rx={rx} ry={ry} fill={tint} />}
        <ellipse cx={cx - rx * 0.25} cy={top - ry * 0.2} rx={rx * 0.45} ry={ry * 0.35} fill="white" fillOpacity={0.12} />
      </svg>
      <Handle type="target" position={Position.Left} className={`!w-3 !h-3 ${look.handle} !border-2 !border-canvas-bg`} />
      <Handle type="source" position={Position.Right} className={`!w-3 !h-3 ${look.handle} !border-2 !border-canvas-bg`} />
      <div className="absolute inset-x-0 flex flex-col items-center justify-center gap-1 px-3 text-center" style={{ top: top + ry + 2, height: firstBand - top - ry - 2 }}>
        {remote ? <Cloud size={16} className={`shrink-0 ${look.icon}`} /> : <Database size={16} className={`shrink-0 ${look.icon}`} />}
        <span className="line-clamp-2 w-full break-words text-[13px] font-semibold leading-tight text-white drop-shadow">{database.name}</span>
      </div>
      {remote && (
        <div className="absolute inset-x-0 flex justify-center px-2" style={{ top: firstBand + 6 }}>
          <span className={`flex min-w-0 items-center gap-1 rounded px-1.5 text-[9px] font-semibold uppercase tracking-wide ${database.remote ? 'bg-sky-500/20 text-sky-100' : 'bg-amber-500/20 text-amber-200'}`}
            data-database-engine={database.remote?.engine ?? 'none'} title={database.remote?.read_only ? 'Read only' : undefined}>
            {database.remote?.read_only && <Lock size={8} className="shrink-0" aria-label="Read only" />}
            <span className="truncate">{database.remote ? database.remote.engine_label : 'Not connected'}</span>
          </span>
        </div>
      )}
    </div>
  );
}
