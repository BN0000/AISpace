import type { SpaceLogCategory, SpaceLogEntry, SpaceLogPage } from '../api/api';

export type SpaceLogLevelFilter = 'important' | 'all' | 'errors';

export interface SpaceLogFilters {
  level: SpaceLogLevelFilter;
  category: SpaceLogCategory | null;
  q: string;
  nodeId: string | null;
}

export const SPACE_LOG_TYPES: { value: SpaceLogCategory; label: string; hint: string }[] = [
  { value: 'changes', label: 'Changes', hint: 'Created, deleted, renamed, moved, linked' },
  { value: 'sessions', label: 'Sessions', hint: 'Status, opening and launch errors' },
  { value: 'runs', label: 'Runs', hint: 'Scheduled agents, flows, reviews and the Captain' },
  { value: 'messages', label: 'Messages', hint: 'Messages between sessions and group chats' },
  { value: 'nodes', label: 'Nodes', hint: 'Triggers, queues, functions and databases' },
];

/** The query string for the log API. */
export function spaceLogQuery(filters: SpaceLogFilters, extra: { before?: string | null; limit?: number } = {}): string {
  const params = new URLSearchParams();
  params.set('level', filters.level);
  if (filters.category) params.set('type', filters.category);
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.nodeId) params.set('node', filters.nodeId);
  if (extra.before) params.set('before', extra.before);
  if (extra.limit) params.set('limit', String(extra.limit));
  return params.toString();
}

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** "Today", "Yesterday", or a short date, in the user's own time zone. */
export function spaceLogDayLabel(at: string, now = new Date()): string {
  const date = new Date(at);
  if (dayKey(date) === dayKey(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(date) === dayKey(yesterday)) return 'Yesterday';
  return date.toLocaleDateString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Entries grouped by day, keeping their newest-first order. */
export function groupSpaceLogByDay(entries: SpaceLogEntry[], now = new Date()): { label: string; entries: SpaceLogEntry[] }[] {
  const groups: { key: string; label: string; entries: SpaceLogEntry[] }[] = [];
  for (const entry of entries) {
    const key = dayKey(new Date(entry.at));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.entries.push(entry);
    else groups.push({ key, label: spaceLogDayLabel(entry.at, now), entries: [entry] });
  }
  return groups.map(({ label, entries: list }) => ({ label, entries: list }));
}

/** Adds newly fetched entries to the ones already shown, without repeats. */
export function mergeSpaceLog(current: SpaceLogEntry[], incoming: SpaceLogEntry[]): SpaceLogEntry[] {
  const seen = new Set<string>();
  const merged: SpaceLogEntry[] = [];
  for (const entry of [...incoming, ...current]) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    merged.push(entry);
  }
  return merged.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** True when a fresh first page joins up with the entries already shown, so merging leaves no gap. */
export function refreshReaches(current: SpaceLogEntry[], page: SpaceLogPage): boolean {
  if (current.length === 0 || page.next === null || page.entries.length === 0) return true;
  return page.entries[page.entries.length - 1].at <= current[0].at;
}
