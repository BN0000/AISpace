import type { CSSProperties } from 'react';

export type CardSize = 'small' | 'medium' | 'large';
export type CardColor = 'blue' | 'green' | 'amber' | 'rose';

export const CARD_SIZES: { id: CardSize; label: string; width: number | null }[] = [
  { id: 'small', label: 'S', width: 200 },
  { id: 'medium', label: 'M', width: null },
  { id: 'large', label: 'L', width: 340 },
];

export const CARD_COLORS: { id: CardColor; label: string; swatch: string; tint: string }[] = [
  { id: 'blue', label: 'Blue', swatch: '#3b82f6', tint: 'rgba(59, 130, 246, 0.2)' },
  { id: 'green', label: 'Green', swatch: '#22c55e', tint: 'rgba(34, 197, 94, 0.18)' },
  { id: 'amber', label: 'Amber', swatch: '#f59e0b', tint: 'rgba(245, 158, 11, 0.2)' },
  { id: 'rose', label: 'Rose', swatch: '#f43f5e', tint: 'rgba(244, 63, 94, 0.18)' },
];

export interface CardLook {
  card_size?: string | null;
  card_color?: string | null;
}

/** Width and background tint for a node card; the tint sits on top of the normal card background. */
export function cardLookStyle(look: CardLook): CSSProperties {
  const style: CSSProperties = {};
  const size = CARD_SIZES.find((item) => item.id === look.card_size);
  if (size?.width) {
    style.width = size.width;
    style.minWidth = size.width;
  }
  const color = CARD_COLORS.find((item) => item.id === look.card_color);
  if (color) style.backgroundImage = `linear-gradient(${color.tint}, ${color.tint})`;
  return style;
}

/** Parses server times, which are either ISO or SQLite "YYYY-MM-DD HH:MM:SS" in UTC. */
export function parseServerTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** The newest of the given server times, or null. */
export function latestTime(...values: (string | null | undefined)[]): number | null {
  const times = values.map(parseServerTime).filter((time): time is number => time !== null);
  return times.length ? Math.max(...times) : null;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function agoLabel(time: number | null, now = Date.now()): string {
  if (time === null) return 'unknown';
  const minutes = Math.floor(Math.max(0, now - time) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** The node plus every node joined to it by an edge. */
export function focusNodeIds(nodeId: string, edges: { source: string; target: string }[]): Set<string> {
  const ids = new Set([nodeId]);
  for (const edge of edges) {
    if (edge.source === nodeId) ids.add(edge.target);
    if (edge.target === nodeId) ids.add(edge.source);
  }
  return ids;
}

/** Local wall clock as HH:MM:SS. */
export function clockLabel(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
