import type { AgentSchedule, ScheduledRunStatus } from './scheduledAgents';

export type ReleaseHealth = 'unknown' | 'on_track' | 'at_risk' | 'action_needed' | 'blocked' | 'paused' | 'done';
export type RingState = 'off' | 'planned' | 'rolling' | 'on' | 'blocked' | 'skipped';

export interface Ring { name: string; state: RingState; date: string | null; note: string | null }

export interface ReleaseAgent {
  id: string;
  name: string;
  avatar: string | null;
  enabled: boolean;
  schedule: AgentSchedule;
  nextRunAt: string | null;
  running: boolean;
  lastRun: { id: string; status: ScheduledRunStatus; startedAt: string; finishedAt: string | null } | null;
}

export interface Release {
  id: string;
  name: string;
  notes: string;
  flightUrl: string | null;
  trackerUrl: string | null;
  rings: Ring[];
  health: ReleaseHealth;
  currentRing: string | null;
  nextRing: string | null;
  nextDate: string | null;
  nextAction: string | null;
  summary: string | null;
  lastCheckedAt: string | null;
  lastRunId: string | null;
  checkProblem: string | null;
  updatedBy: string | null;
  statusUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  agent: ReleaseAgent | null;
}

export interface RingPreset { id: string; name: string; rings: string[] }
export interface ReleasesOverview { releases: Release[]; defaultRings: string[]; ringPresets?: RingPreset[] }

export const HEALTH_OPTIONS: ReleaseHealth[] = ['unknown', 'on_track', 'at_risk', 'action_needed', 'blocked', 'paused', 'done'];
export const RING_STATE_OPTIONS: RingState[] = ['off', 'planned', 'rolling', 'on', 'blocked', 'skipped'];
export const RING_PRESETS: RingPreset[] = [
  { id: 'percent', name: 'Percent rollout', rings: ['Dev', 'Staging', '1%', '10%', '50%', '100%'] },
  { id: 'environments', name: 'Environments', rings: ['Dev', 'Test', 'Staging', 'Production'] },
  { id: 'canary', name: 'Canary rollout', rings: ['Dev', 'Beta', 'Canary 1', 'Canary 2', 'Production'] },
];
export const DEFAULT_RINGS = RING_PRESETS[0].rings;

/** True when two ring lists have the same names in the same order (case and spacing ignored). */
export function sameRings(a: readonly string[], b: readonly string[]): boolean {
  const key = (name: string) => name.trim().toLowerCase();
  return a.length === b.length && a.every((name, i) => key(name) === key(b[i]));
}

export const HEALTH_META: Record<ReleaseHealth, { label: string; className: string }> = {
  unknown: { label: 'Not checked', className: 'border-canvas-border text-canvas-muted' },
  on_track: { label: 'On track', className: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300' },
  at_risk: { label: 'At risk', className: 'border-amber-500/50 bg-amber-500/10 text-amber-300' },
  action_needed: { label: 'Action needed', className: 'border-orange-500/60 bg-orange-500/15 text-orange-300' },
  blocked: { label: 'Blocked', className: 'border-red-500/60 bg-red-500/15 text-red-300' },
  paused: { label: 'Paused', className: 'border-slate-500/50 bg-slate-500/10 text-slate-300' },
  done: { label: 'Done', className: 'border-sky-500/50 bg-sky-500/10 text-sky-300' },
};

export const RING_STATE_META: Record<RingState, { label: string; className: string }> = {
  off: { label: 'Not started', className: 'border-canvas-border text-canvas-muted' },
  planned: { label: 'Planned', className: 'border-sky-500/50 text-sky-300' },
  rolling: { label: 'Rolling out', className: 'border-amber-500/60 bg-amber-500/15 text-amber-200' },
  on: { label: 'On', className: 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200' },
  blocked: { label: 'Blocked', className: 'border-red-500/60 bg-red-500/20 text-red-200' },
  skipped: { label: 'Skipped', className: 'border-canvas-border text-canvas-muted line-through' },
};

const SHORT_RING: Record<string, string> = { 'canary 1': 'C1', 'canary 2': 'C2', production: 'Prod' };

export function ringShort(name: string): string {
  return SHORT_RING[name.trim().toLowerCase()] ?? (name.length > 6 ? `${name.slice(0, 5)}…` : name);
}

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function localDay(value: string): Date {
  if (DAY_ONLY.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const date = new Date(value);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** "Mon, Dec 7" for a day, plus the time when the date has one. */
export function releaseDateLabel(value: string | null): string {
  if (!value) return '—';
  if (DAY_ONLY.test(value)) return localDay(value).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return new Date(value).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** How far the next step is: "today", "in 3 days", "2 days late". */
export function dueLabel(value: string | null, now = new Date()): { text: string; overdue: boolean } | null {
  if (!value) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((localDay(value).getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return { text: 'today', overdue: !DAY_ONLY.test(value) && new Date(value).getTime() < now.getTime() };
  if (days === 1) return { text: 'tomorrow', overdue: false };
  if (days === -1) return { text: '1 day late', overdue: true };
  if (days < 0) return { text: `${-days} days late`, overdue: true };
  return { text: `in ${days} days`, overdue: false };
}

export function needsAttention(release: Pick<Release, 'health'>): boolean {
  return release.health === 'action_needed' || release.health === 'blocked';
}

export function attentionCount(releases: readonly Pick<Release, 'health'>[]): number {
  return releases.filter(needsAttention).length;
}

export type ReleaseFilter = 'active' | 'attention' | 'done' | 'all';

export function filterReleases(releases: readonly Release[], filter: ReleaseFilter, query: string): Release[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return releases.filter((release) => {
    if (filter === 'active' && release.health === 'done') return false;
    if (filter === 'done' && release.health !== 'done') return false;
    if (filter === 'attention' && !needsAttention(release)) return false;
    if (!words.length) return true;
    const text = [release.name, release.notes, release.nextAction, release.currentRing, release.nextRing, release.agent?.name]
      .filter(Boolean).join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export type AgentMode = 'keep' | 'new' | 'existing' | 'none';
export type CheckEvery = 'every12h' | 'daily9' | 'weekdays9' | 'manual';

export const CHECK_EVERY_OPTIONS: { value: CheckEvery; label: string }[] = [
  { value: 'every12h', label: 'Every 12 hours' },
  { value: 'daily9', label: 'Every day at 9:00' },
  { value: 'weekdays9', label: 'Weekdays at 9:00' },
  { value: 'manual', label: 'Only when I click Check now' },
];

export function scheduleFor(every: CheckEvery) {
  switch (every) {
    case 'every12h': return { kind: 'interval', intervalMinutes: 720 };
    case 'daily9': return { kind: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] };
    case 'weekdays9': return { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] };
    case 'manual': return { kind: 'manual' };
  }
}

export interface ReleaseDraft {
  name: string;
  notes: string;
  flightUrl: string;
  trackerUrl: string;
  rings: Ring[];
  agentMode: AgentMode;
  agentId: string;
  checkEvery: CheckEvery;
  health: ReleaseHealth;
  currentRing: string;
  nextRing: string;
  nextDate: string;
  nextAction: string;
}

export function emptyReleaseDraft(defaultRings: readonly string[] = DEFAULT_RINGS): ReleaseDraft {
  return {
    name: '', notes: '', flightUrl: '', trackerUrl: '',
    rings: defaultRings.map((name) => ({ name, state: 'off', date: null, note: null })),
    agentMode: 'new', agentId: '', checkEvery: 'every12h',
    health: 'unknown', currentRing: '', nextRing: '', nextDate: '', nextAction: '',
  };
}

export function draftFromRelease(release: Release): ReleaseDraft {
  return {
    name: release.name, notes: release.notes, flightUrl: release.flightUrl ?? '', trackerUrl: release.trackerUrl ?? '',
    rings: release.rings.map((ring) => ({ ...ring })),
    agentMode: release.agent ? 'keep' : 'none', agentId: release.agent?.id ?? '', checkEvery: 'every12h',
    health: release.health, currentRing: release.currentRing ?? '', nextRing: release.nextRing ?? '',
    nextDate: release.nextDate ? release.nextDate.slice(0, 10) : '', nextAction: release.nextAction ?? '',
  };
}

const isHttp = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());

/** What is still missing in the form, in plain words. */
export function releaseDraftProblem(draft: ReleaseDraft): string | null {
  if (!draft.name.trim()) return 'Write the feature switch name.';
  if (draft.flightUrl.trim() && !isHttp(draft.flightUrl)) return 'The feature flag link must start with https://';
  if (draft.trackerUrl.trim() && !isHttp(draft.trackerUrl)) return 'The tracking issue link must start with https://';
  const names = draft.rings.map((ring) => ring.name.trim().toLowerCase());
  if (!names.length) return 'Add at least one ring.';
  if (names.some((name) => !name)) return 'Every ring needs a name.';
  if (new Set(names).size !== names.length) return 'Two rings have the same name.';
  if (draft.agentMode === 'existing' && !draft.agentId) return 'Pick the agent that follows this release.';
  return null;
}

/** The request body. Status fields are sent only when editing (and only when they changed). */
export function releasePayload(draft: ReleaseDraft, existing: Release | null): Record<string, unknown> {
  const text = (value: string) => value.trim() || null;
  const body: Record<string, unknown> = {
    name: draft.name.trim(),
    notes: draft.notes.trim(),
    flightUrl: text(draft.flightUrl),
    trackerUrl: text(draft.trackerUrl),
    rings: draft.rings.map((ring) => ({ name: ring.name.trim(), state: ring.state, date: ring.date || null, note: ring.note?.trim() || null })),
  };
  if (draft.agentMode === 'new') body.agent = { mode: 'new', schedule: scheduleFor(draft.checkEvery) };
  else if (draft.agentMode === 'existing') body.agent = { mode: 'existing', agentId: draft.agentId };
  else if (draft.agentMode === 'none') body.agent = { mode: 'none' };
  if (existing) {
    // Rings the agent changed while the form was open must not be put back.
    const sameRings = JSON.stringify(body.rings) === JSON.stringify(existing.rings.map((ring) => ({ name: ring.name, state: ring.state, date: ring.date, note: ring.note })));
    if (sameRings) delete body.rings;
    if (existing.agent?.id && draft.agentMode === 'existing' && draft.agentId === existing.agent.id) delete body.agent;
    const status: [keyof ReleaseDraft, keyof Release][] = [
      ['health', 'health'], ['currentRing', 'currentRing'], ['nextRing', 'nextRing'], ['nextAction', 'nextAction'],
    ];
    for (const [field, key] of status) {
      const value = String(draft[field]).trim() || null;
      if (value !== (existing[key] ?? null)) body[key] = value ?? (key === 'health' ? 'unknown' : null);
    }
    const before = existing.nextDate ? existing.nextDate.slice(0, 10) : '';
    if (draft.nextDate !== before) body.nextDate = draft.nextDate || null;
  }
  return body;
}
