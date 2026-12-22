import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { FunctionNode as FunctionNodeData } from '../../types';
import { CARD_COLORS } from '../../lib/graph/nodeLook';

export const FUNCTION_COLOR = '#a3e635';

export const DEFAULT_FUNCTION_CODE = `// Deterministic: same input, same output. No network, time or randomness.
function main(input) {
  return { sum: (input.a ?? 0) + (input.b ?? 0) };
}
`;

const SIZES: Record<string, { width: number; height: number }> = {
  small: { width: 128, height: 112 },
  medium: { width: 160, height: 140 },
  large: { width: 208, height: 182 },
};

/** A deterministic function on the canvas, drawn as a hexagon. Sessions pointing at it can call it. */
export default function FunctionNode({ data, selected }: NodeProps) {
  const fn = data.fn as FunctionNodeData;
  const { width, height } = SIZES[fn.card_size ?? 'medium'] ?? SIZES.medium;
  const tint = CARD_COLORS.find((color) => color.id === fn.card_color)?.tint;
  const id = React.useId().replace(/:/g, '');
  const stroke = selected ? '#d9f99d' : 'rgba(163, 230, 53, 0.75)';
  const pad = 1.5;
  const points = [
    [width * 0.25, pad], [width * 0.75, pad], [width - pad, height / 2],
    [width * 0.75, height - pad], [width * 0.25, height - pad], [pad, height / 2],
  ].map(([x, y]) => `${x},${y}`).join(' ');
  return (
    <div
      data-function-id={fn.id}
      data-card-size={fn.card_size ?? 'medium'}
      data-card-color={fn.card_color ?? 'default'}
      className="relative"
      style={{ width, height, filter: 'drop-shadow(0 10px 14px rgba(0,0,0,0.45))' }}
      title={fn.description || fn.name}
    >
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} aria-hidden>
        <defs>
          <linearGradient id={`${id}-face`} x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor="#3f5417" />
            <stop offset="0.5" stopColor="#26340d" />
            <stop offset="1" stopColor="#141c07" />
          </linearGradient>
        </defs>
        <polygon points={points} fill={`url(#${id}-face)`} />
        {tint && <polygon points={points} fill={tint} />}
        <polygon points={points} fill="none" stroke={stroke} strokeWidth={selected ? 2.5 : 1.75} strokeLinejoin="round" />
      </svg>
      <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-lime-400 !border-2 !border-canvas-bg" />
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-lime-400 !border-2 !border-canvas-bg" />
      <div className="absolute inset-y-0 flex flex-col items-center justify-center text-center" style={{ left: width * 0.18, right: width * 0.18 }}>
        <span className="font-serif text-[30px] italic leading-none text-lime-200" aria-hidden>ƒ</span>
        <span className="mt-1 line-clamp-2 w-full break-words text-[13px] font-semibold leading-tight text-white drop-shadow">{fn.name}</span>
        <span className="mt-0.5 text-[9px] text-lime-200/60">v{fn.version}</span>
      </div>
    </div>
  );
}
