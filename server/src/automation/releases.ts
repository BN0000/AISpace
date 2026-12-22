import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';
import {
  createAgent, getAgentRow, isAgentRunning, scheduleOf, startRun, validateAgentInput, ScheduledAgentError,
  type RunStatus, type ScheduledAgentRow,
} from './scheduled-agents';
import type { SessionWithAgents } from '../nodes/sessions/sessions';

/**
 * Feature switch releases: one row per switch, with the rings it moves
 * through. A scheduled agent can follow each release; at the end of a run it
 * writes a small `release-status` block that updates the row.
 */

export const RELEASE_HEALTH = ['unknown', 'on_track', 'at_risk', 'action_needed', 'blocked', 'paused', 'done'] as const;
export type ReleaseHealth = typeof RELEASE_HEALTH[number];
export const RING_STATES = ['off', 'planned', 'rolling', 'on', 'blocked', 'skipped'] as const;
export type RingState = typeof RING_STATES[number];
export interface RingPreset { id: string; name: string; rings: string[] }
export const RING_PRESETS: RingPreset[] = [
  { id: 'percent', name: 'Percent rollout', rings: ['Dev', 'Staging', '1%', '10%', '50%', '100%'] },
  { id: 'environments', name: 'Environments', rings: ['Dev', 'Test', 'Staging', 'Production'] },
  { id: 'canary', name: 'Canary rollout', rings: ['Dev', 'Beta', 'Canary 1', 'Canary 2', 'Production'] },
];
export const DEFAULT_RINGS = RING_PRESETS[0].rings;

const MAX_NAME = 120;
const MAX_NOTES = 4_000;
const MAX_URL = 2_000;
const MAX_RING_NAME = 40;
const MAX_RINGS = 12;
const MAX_RING_NOTE = 300;
const MAX_ACTION = 1_000;
const MAX_SUMMARY = 4_000;
export const DEFAULT_CHECK_MINUTES = 720;

export interface Ring { name: string; state: RingState; date: string | null; note: string | null }

export interface ReleaseRow {
  id: string;
  name: string;
  notes: string;
  flight_url: string | null;
  tracker_url: string | null;
  rings: string;
  health: ReleaseHealth;
  current_ring: string | null;
  next_ring: string | null;
  next_date: string | null;
  next_action: string | null;
  summary: string | null;
  agent_id: string | null;
  last_checked_at: string | null;
  last_run_id: string | null;
  check_problem: string | null;
  updated_by: string | null;
  status_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

export class ReleaseError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

let onChange: (() => void) | null = null;
export function configureReleases(hooks: { onChange?: () => void }): void {
  onChange = hooks.onChange ?? null;
}
function changed(): void {
  try { onChange?.(); } catch (error) { console.error('[releases] change hook failed', error); }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function cleanText(value: unknown, field: string, max: number, singleLine = false): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ReleaseError(`${field} must be text.`);
  // eslint-disable-next-line no-control-regex
  let text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (singleLine) text = text.replace(/\s+/g, ' ');
  text = text.trim();
  if (text.length > max) throw new ReleaseError(`${field} is too long (at most ${max} characters).`);
  return text || null;
}

function cleanUrl(value: unknown, field: string): string | null {
  const text = cleanText(value, field, MAX_URL, true);
  if (!text) return null;
  let url: URL;
  try { url = new URL(text); } catch { throw new ReleaseError(`${field} must be a full link (https://…).`); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ReleaseError(`${field} must be an http(s) link.`);
  return url.toString();
}

/** A day (YYYY-MM-DD) stays a day; anything with a time becomes an ISO timestamp. */
export function normalizeDate(value: unknown, field = 'Date'): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ReleaseError(`${field} must be a date.`);
  const text = value.trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const day = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) throw new ReleaseError(`${field} is not a real date.`);
    return text;
  }
  const time = new Date(text);
  if (Number.isNaN(time.getTime())) throw new ReleaseError(`${field} is not a valid date.`);
  return time.toISOString();
}

const RING_STATE_WORDS: Record<string, RingState> = {
  off: 'off', not_started: 'off', notstarted: 'off', pending: 'off', none: 'off', disabled: 'off',
  planned: 'planned', scheduled: 'planned', next: 'planned',
  rolling: 'rolling', in_progress: 'rolling', inprogress: 'rolling', requested: 'rolling', deploying: 'rolling', rolling_out: 'rolling',
  on: 'on', enabled: 'on', done: 'on', complete: 'on', completed: 'on', live: 'on', deployed: 'on',
  blocked: 'blocked', failed: 'blocked', rolled_back: 'blocked', rollback: 'blocked',
  skipped: 'skipped', skip: 'skipped', not_applicable: 'skipped', na: 'skipped', 'n/a': 'skipped',
};

export function parseRingState(value: unknown): RingState | null {
  if (typeof value !== 'string') return null;
  return RING_STATE_WORDS[value.trim().toLowerCase().replace(/[\s-]+/g, '_')] ?? null;
}

const HEALTH_WORDS: Record<string, ReleaseHealth> = {
  unknown: 'unknown', on_track: 'on_track', ontrack: 'on_track', ok: 'on_track', healthy: 'on_track', green: 'on_track',
  at_risk: 'at_risk', atrisk: 'at_risk', risk: 'at_risk', late: 'at_risk', yellow: 'at_risk',
  action_needed: 'action_needed', act_now: 'action_needed', action: 'action_needed', needs_action: 'action_needed',
  blocked: 'blocked', red: 'blocked',
  paused: 'paused', on_hold: 'paused', hold: 'paused',
  done: 'done', complete: 'done', completed: 'done', released: 'done', shipped: 'done',
};

export function parseHealth(value: unknown): ReleaseHealth | null {
  if (typeof value !== 'string') return null;
  return HEALTH_WORDS[value.trim().toLowerCase().replace(/[\s-]+/g, '_')] ?? null;
}

const RING_ALIASES: Record<string, string> = { c1: 'canary1', c2: 'canary2', prod: 'production' };
export function ringKey(name: string): string {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return RING_ALIASES[key] ?? key;
}

function ringName(value: unknown): string {
  const name = cleanText(value, 'Ring name', MAX_RING_NAME, true);
  if (!name) throw new ReleaseError('Each ring needs a name.');
  return name;
}

/** Ring list from names (new release) or full ring objects (edit). */
export function validateRings(value: unknown): Ring[] {
  if (value === undefined || value === null) return DEFAULT_RINGS.map((name) => ({ name, state: 'off', date: null, note: null }));
  if (!Array.isArray(value)) throw new ReleaseError('Rings must be a list.');
  const rings: Ring[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const raw = typeof item === 'string' ? { name: item } : item;
    if (!raw || typeof raw !== 'object') throw new ReleaseError('Each ring must have a name.');
    const name = ringName(raw.name);
    const key = ringKey(name);
    if (seen.has(key)) throw new ReleaseError(`The ring "${name}" is listed twice.`);
    seen.add(key);
    const state = raw.state === undefined || raw.state === null ? 'off' : parseRingState(raw.state);
    if (!state) throw new ReleaseError(`Unknown state for ring "${name}".`);
    rings.push({
      name, state,
      date: normalizeDate(raw.date, `Date for ${name}`),
      note: cleanText(raw.note, `Note for ${name}`, MAX_RING_NOTE),
    });
  }
  if (!rings.length) throw new ReleaseError('Add at least one ring.');
  if (rings.length > MAX_RINGS) throw new ReleaseError(`A release can have at most ${MAX_RINGS} rings.`);
  return rings;
}

export interface StatusPatch {
  health?: ReleaseHealth;
  currentRing?: string | null;
  nextRing?: string | null;
  nextDate?: string | null;
  nextAction?: string | null;
  summary?: string | null;
  rings?: Record<string, { state?: RingState; date?: string | null; note?: string | null }>;
}

/**
 * Reads a status update. `lenient` (agent reports) skips bad fields and lists
 * them as warnings instead of failing the whole update.
 */
export function validateStatus(body: any, lenient = false): { patch: StatusPatch; warnings: string[] } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReleaseError('Send the status as a JSON object.');
  const patch: StatusPatch = {};
  const warnings: string[] = [];
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  const attempt = (field: string, fn: () => void) => {
    try { fn(); } catch (error) {
      if (!lenient) throw error;
      warnings.push(`${field}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (has('health')) attempt('health', () => {
    const health = parseHealth(body.health);
    if (!health) throw new ReleaseError(`health must be one of ${RELEASE_HEALTH.join(', ')}.`);
    patch.health = health;
  });
  if (has('currentRing')) attempt('currentRing', () => { patch.currentRing = cleanText(body.currentRing, 'currentRing', MAX_RING_NAME, true); });
  if (has('nextRing')) attempt('nextRing', () => { patch.nextRing = cleanText(body.nextRing, 'nextRing', MAX_RING_NAME, true); });
  if (has('nextDate')) attempt('nextDate', () => { patch.nextDate = normalizeDate(body.nextDate, 'nextDate'); });
  if (has('nextAction')) attempt('nextAction', () => { patch.nextAction = cleanText(body.nextAction, 'nextAction', MAX_ACTION); });
  if (has('summary')) attempt('summary', () => { patch.summary = cleanText(body.summary, 'summary', MAX_SUMMARY); });
  if (has('rings')) attempt('rings', () => {
    const value = body.rings;
    const entries: [string, unknown][] = Array.isArray(value)
      ? value.map((item: any) => [item?.name, item] as [string, unknown])
      : value && typeof value === 'object' ? Object.entries(value) : [];
    if (!Array.isArray(value) && (!value || typeof value !== 'object')) throw new ReleaseError('rings must be an object of ring name to state.');
    const rings: NonNullable<StatusPatch['rings']> = {};
    for (const [rawName, rawValue] of entries.slice(0, MAX_RINGS * 2)) {
      attempt(`rings.${String(rawName)}`, () => {
        const name = ringName(rawName);
        const item: any = typeof rawValue === 'string' ? { state: rawValue } : rawValue;
        if (!item || typeof item !== 'object') throw new ReleaseError('Give a state, or an object with state and date.');
        const update: { state?: RingState; date?: string | null; note?: string | null } = {};
        if (item.state !== undefined) {
          const state = parseRingState(item.state);
          if (!state) throw new ReleaseError(`Unknown ring state "${String(item.state)}". Use ${RING_STATES.join(', ')}.`);
          update.state = state;
        }
        if (Object.prototype.hasOwnProperty.call(item, 'date')) update.date = normalizeDate(item.date, `Date for ${name}`);
        if (Object.prototype.hasOwnProperty.call(item, 'note')) update.note = cleanText(item.note, `Note for ${name}`, MAX_RING_NOTE);
        rings[name] = update;
      });
    }
    patch.rings = rings;
  });
  return { patch, warnings };
}

export function mergeRings(current: Ring[], updates: NonNullable<StatusPatch['rings']>): Ring[] {
  const rings = current.map((ring) => ({ ...ring }));
  for (const [name, update] of Object.entries(updates)) {
    let ring = rings.find((r) => ringKey(r.name) === ringKey(name));
    if (!ring) {
      if (rings.length >= MAX_RINGS) continue;
      ring = { name, state: 'off', date: null, note: null };
      rings.push(ring);
    }
    if (update.state) ring.state = update.state;
    if (update.date !== undefined) ring.date = update.date;
    if (update.note !== undefined) ring.note = update.note;
  }
  return rings;
}

// ---------------------------------------------------------------------------
// Agent report protocol
// ---------------------------------------------------------------------------

const STATUS_BLOCK = /(^|\n)[ \t]*```[ \t]*(?:json[ \t]+)?release-status[^\n]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?=\n|$)/gi;

/** Finds the last `release-status` block and returns the report without any of them. */
export function extractReleaseStatus(report: string): { report: string; raw: string | null } {
  let raw: string | null = null;
  const cleaned = report.replace(STATUS_BLOCK, (_match, lead: string, body: string) => { raw = body; return lead; });
  return { report: raw === null ? report : cleaned.replace(/\n{3,}/g, '\n\n').trim(), raw };
}

export function parseRings(row: Pick<ReleaseRow, 'rings'>): Ring[] {
  try {
    const parsed = JSON.parse(row.rings);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function dateLabel(value: string | null): string {
  return value ?? 'not set';
}

/** The section added to a release agent's prompt. */
export function releasePromptSection(row: ReleaseRow): string {
  const rings = parseRings(row);
  const ringLines = rings.map((ring) => `- ${ring.name}: ${ring.state}${ring.date ? ` (${ring.date})` : ''}${ring.note ? ` — ${ring.note}` : ''}`);
  return [
    '## Release status table',
    `You follow the release of feature switch "${row.name}" for the Releases table in AI Space.`,
    ...(row.flight_url ? [`Feature flag link: ${row.flight_url}`] : []),
    ...(row.tracker_url ? [`Tracking issue: ${row.tracker_url}`] : []),
    ...(row.notes.trim() ? ['Notes from the user (follow them):', row.notes.trim()] : []),
    'What the table shows now:',
    `- Status: ${row.health}; current ring: ${row.current_ring ?? 'not set'}; next ring: ${row.next_ring ?? 'not set'} on ${dateLabel(row.next_date)}`,
    `- Next action: ${row.next_action ?? 'not set'}`,
    'Rings, in order:',
    ...ringLines,
    '',
    'At the end of your report, just before the NOTIFY line, add this block with what you found.',
    'Include only fields you checked; use null to clear one. Use the ring names listed above.',
    'AI Space removes the block from your report and updates the table. Example:',
    '```release-status',
    '{"health": "on_track", "currentRing": "10%", "nextRing": "50%", "nextDate": "2026-12-07T09:00:00Z",',
    ' "nextAction": "Ask the owner to approve 50% by 6 Dec.", "summary": "One or two plain sentences.",',
    ' "rings": {"Staging": "on", "10%": {"state": "on", "date": "2026-11-30"}, "50%": {"state": "planned", "date": "2026-12-07"}}}',
    '```',
    'health: on_track, at_risk, action_needed (the user must act soon), blocked, paused, or done (fully rolled out).',
    'Ring state: off (not started), planned, rolling (requested or deploying), on (enabled there), blocked, or skipped.',
    'Dates: ISO 8601 with a time zone when you know the time, otherwise YYYY-MM-DD.',
  ].join('\n');
}

export function releaseAgentInstructions(input: { name: string; flightUrl: string | null; trackerUrl: string | null }): string {
  return [
    `Follow the release of feature switch \`${input.name}\`.`,
    input.flightUrl ? `Feature flag link: ${input.flightUrl}` : 'Feature flag link: (not linked yet; find it from the tracking issue if you can)',
    input.trackerUrl ? `Tracking issue: ${input.trackerUrl}` : 'Tracking issue: (not linked yet)',
    '',
    '1. Open both links with the tools you have (for example GitHub, Azure DevOps, Jira, or the feature flag service). Read the state, rollout plan and dates, comments and linked items (approvals, PRs, deployments). If you cannot open a link, say so.',
    '2. Work out which ring the switch is on now, which ring comes next and its planned date.',
    '3. Decide if I must act in the next 24 hours to stay on plan (for example ask for approval or request the next ring), or if it is late or blocked.',
    '',
    'Report: current ring, next ring and planned date, and a clear yes/no on "act now". If yes, say exactly what to do.',
    'Notify me only when I need to act or the plan is at risk.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export function getRelease(id: string): ReleaseRow | null {
  return (getDb().prepare('SELECT * FROM feature_releases WHERE id = ?').get(id) as ReleaseRow | undefined) ?? null;
}

function requireRelease(id: string): ReleaseRow {
  const row = getRelease(id);
  if (!row) throw new ReleaseError('Release not found.', 404);
  return row;
}

export function releaseForAgent(agentId: string): ReleaseRow | null {
  return (getDb().prepare('SELECT * FROM feature_releases WHERE agent_id = ?').get(agentId) as ReleaseRow | undefined) ?? null;
}

/** Forget agents that were deleted in the scheduled agents space. */
function dropMissingAgents(): void {
  getDb().prepare('UPDATE feature_releases SET agent_id = NULL WHERE agent_id IS NOT NULL AND agent_id NOT IN (SELECT id FROM scheduled_agents)').run();
}

const HEALTH_ORDER: Record<ReleaseHealth, number> = {
  action_needed: 0, blocked: 1, at_risk: 2, unknown: 3, on_track: 4, paused: 5, done: 6,
};

export function listReleases(): ReleaseRow[] {
  dropMissingAgents();
  const rows = getDb().prepare('SELECT * FROM feature_releases').all() as ReleaseRow[];
  return rows.sort((a, b) =>
    HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health]
    || (a.next_date ?? '9999').localeCompare(b.next_date ?? '9999')
    || a.name.localeCompare(b.name));
}

function checkAgentFree(agentId: string, releaseId: string | null): ScheduledAgentRow {
  const agent = getAgentRow(agentId);
  if (!agent) throw new ReleaseError('That scheduled agent does not exist.', 404);
  const other = releaseForAgent(agentId);
  if (other && other.id !== releaseId) throw new ReleaseError(`"${agent.name}" already follows "${other.name}". Pick another agent.`, 409);
  return agent;
}

interface AgentChoice { mode: 'none' | 'existing' | 'new'; agentId?: string; schedule?: unknown; model?: unknown }

function readAgentChoice(value: unknown): AgentChoice | null {
  if (value === undefined) return null;
  if (value === null) return { mode: 'none' };
  if (typeof value !== 'object') throw new ReleaseError('agent must be an object.');
  const choice = value as any;
  if (!['none', 'existing', 'new'].includes(choice.mode)) throw new ReleaseError('agent.mode must be none, existing or new.');
  if (choice.mode === 'existing' && typeof choice.agentId !== 'string') throw new ReleaseError('Pick the agent that follows this release.');
  return choice as AgentChoice;
}

function createReleaseAgent(row: Pick<ReleaseRow, 'name' | 'flight_url' | 'tracker_url'>, choice: AgentChoice): ScheduledAgentRow {
  try {
    const input = validateAgentInput({
      name: `FS release: ${row.name}`.slice(0, 80),
      description: `Follows the ${row.name} feature switch release and updates its row in Releases.`.slice(0, 300),
      instructions: releaseAgentInstructions({ name: row.name, flightUrl: row.flight_url, trackerUrl: row.tracker_url }),
      schedule: choice.schedule ?? { kind: 'interval', intervalMinutes: DEFAULT_CHECK_MINUTES },
      permissionMode: 'workspace_tools_network',
      model: typeof choice.model === 'string' ? choice.model : null,
      notifyMode: 'when_needed',
      channels: ['desktop'],
      tags: ['Release'],
      dynamicSchedule: true,
    });
    return createAgent(input);
  } catch (error) {
    if (error instanceof ScheduledAgentError) throw new ReleaseError(error.message, error.status);
    throw error;
  }
}

function applyAgentChoice(release: ReleaseRow, choice: AgentChoice | null): string | null {
  if (!choice) return release.agent_id;
  if (choice.mode === 'none') return null;
  if (choice.mode === 'existing') return checkAgentFree(choice.agentId!, release.id).id;
  return createReleaseAgent(release, choice).id;
}

export function createRelease(body: any, now = new Date()): { row: ReleaseRow; agentCreated: boolean } {
  if (!body || typeof body !== 'object') throw new ReleaseError('Send the release as JSON.');
  const name = cleanText(body.name, 'Feature switch name', MAX_NAME, true);
  if (!name) throw new ReleaseError('Write the feature switch name.');
  const duplicate = getDb().prepare('SELECT id FROM feature_releases WHERE lower(name) = lower(?)').get(name);
  if (duplicate) throw new ReleaseError(`"${name}" is already in the table.`, 409);
  const notes = cleanText(body.notes, 'Notes', MAX_NOTES) ?? '';
  const flightUrl = cleanUrl(body.flightUrl, 'Feature flag link');
  const trackerUrl = cleanUrl(body.trackerUrl, 'Tracking issue link');
  const rings = validateRings(body.rings);
  const choice = readAgentChoice(body.agent) ?? { mode: 'none' };
  if (choice.mode === 'existing') checkAgentFree(choice.agentId!, null);
  const id = uuid();
  const timestamp = now.toISOString();
  const db = getDb();
  let agentCreated = false;
  db.transaction(() => {
    db.prepare(`
      INSERT INTO feature_releases (id, name, notes, flight_url, tracker_url, rings, health, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?, ?)
    `).run(id, name, notes, flightUrl, trackerUrl, JSON.stringify(rings), timestamp, timestamp);
    const agentId = applyAgentChoice(getRelease(id)!, choice);
    agentCreated = choice.mode === 'new';
    db.prepare('UPDATE feature_releases SET agent_id = ? WHERE id = ?').run(agentId, id);
  })();
  changed();
  return { row: getRelease(id)!, agentCreated };
}

function writeStatus(row: ReleaseRow, patch: StatusPatch, by: string, timestamp: string, extra: Partial<ReleaseRow> = {}): void {
  const rings = patch.rings ? mergeRings(parseRings(row), patch.rings) : parseRings(row);
  const pick = <K extends keyof StatusPatch>(key: K, current: unknown) => (patch[key] !== undefined ? patch[key] : current);
  getDb().prepare(`
    UPDATE feature_releases SET health = ?, current_ring = ?, next_ring = ?, next_date = ?, next_action = ?, summary = ?,
      rings = ?, updated_by = ?, status_updated_at = ?, updated_at = ?,
      last_checked_at = ?, last_run_id = ?, check_problem = ?
    WHERE id = ?
  `).run(
    pick('health', row.health), pick('currentRing', row.current_ring), pick('nextRing', row.next_ring),
    pick('nextDate', row.next_date), pick('nextAction', row.next_action), pick('summary', row.summary),
    JSON.stringify(rings), by, timestamp, timestamp,
    extra.last_checked_at !== undefined ? extra.last_checked_at : row.last_checked_at,
    extra.last_run_id !== undefined ? extra.last_run_id : row.last_run_id,
    extra.check_problem !== undefined ? extra.check_problem : row.check_problem,
    row.id,
  );
}

export function updateRelease(id: string, body: any, now = new Date()): ReleaseRow {
  const row = requireRelease(id);
  if (!body || typeof body !== 'object') throw new ReleaseError('Send the changes as JSON.');
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  const timestamp = now.toISOString();
  const db = getDb();
  db.transaction(() => {
    let name = row.name;
    if (has('name')) {
      name = cleanText(body.name, 'Feature switch name', MAX_NAME, true) ?? '';
      if (!name) throw new ReleaseError('Write the feature switch name.');
      const duplicate = db.prepare('SELECT id FROM feature_releases WHERE lower(name) = lower(?) AND id != ?').get(name, id);
      if (duplicate) throw new ReleaseError(`"${name}" is already in the table.`, 409);
    }
    const notes = has('notes') ? cleanText(body.notes, 'Notes', MAX_NOTES) ?? '' : row.notes;
    const flightUrl = has('flightUrl') ? cleanUrl(body.flightUrl, 'Feature flag link') : row.flight_url;
    const trackerUrl = has('trackerUrl') ? cleanUrl(body.trackerUrl, 'Tracking issue link') : row.tracker_url;
    const rings = has('rings') ? JSON.stringify(validateRings(body.rings)) : row.rings;
    db.prepare(`
      UPDATE feature_releases SET name = ?, notes = ?, flight_url = ?, tracker_url = ?, rings = ?, updated_at = ? WHERE id = ?
    `).run(name, notes, flightUrl, trackerUrl, rings, timestamp, id);
    const agentId = applyAgentChoice(getRelease(id)!, readAgentChoice(body.agent));
    db.prepare('UPDATE feature_releases SET agent_id = ? WHERE id = ?').run(agentId, id);
    const statusKeys = ['health', 'currentRing', 'nextRing', 'nextDate', 'nextAction', 'summary'];
    if (statusKeys.some(has)) {
      const { patch } = validateStatus(Object.fromEntries(statusKeys.filter(has).map((key) => [key, body[key]])));
      writeStatus(getRelease(id)!, patch, 'user', timestamp);
    }
  })();
  changed();
  return getRelease(id)!;
}

export function deleteRelease(id: string): string | null {
  const row = requireRelease(id);
  getDb().prepare('DELETE FROM feature_releases WHERE id = ?').run(id);
  changed();
  return row.agent_id;
}

/** A status update from a session (through the agent API). */
export function updateReleaseStatusFromSession(id: string, body: any, sessionName: string, now = new Date()): { row: ReleaseRow; warnings: string[] } {
  const row = requireRelease(id);
  const { patch, warnings } = validateStatus(body);
  writeStatus(row, patch, `session:${sessionName}`.slice(0, 120), now.toISOString());
  changed();
  return { row: getRelease(id)!, warnings };
}

// ---------------------------------------------------------------------------
// Scheduler hooks
// ---------------------------------------------------------------------------

export function releasePromptForAgent(agentId: string): string | null {
  const row = releaseForAgent(agentId);
  return row ? releasePromptSection(row) : null;
}

/**
 * Called when a release agent's run ends. Applies its status block and
 * returns the report without the block.
 */
export function applyReleaseRun(input: {
  agentId: string; runId: string; status: RunStatus; report: string | null; error: string | null; finishedAt: string;
}): string | null {
  const row = releaseForAgent(input.agentId);
  if (!row || input.status === 'cancelled') return input.report;
  const db = getDb();
  if (input.status !== 'succeeded' || input.report === null) {
    db.prepare('UPDATE feature_releases SET last_run_id = ?, check_problem = ?, updated_at = ? WHERE id = ?')
      .run(input.runId, `The last check failed: ${(input.error ?? 'unknown error').slice(0, 300)}`, input.finishedAt, row.id);
    changed();
    return input.report;
  }
  const { report, raw } = extractReleaseStatus(input.report);
  if (raw === null) {
    db.prepare('UPDATE feature_releases SET last_run_id = ?, last_checked_at = ?, check_problem = ?, updated_at = ? WHERE id = ?')
      .run(input.runId, input.finishedAt, 'The agent finished without a status block, so the row was not updated. Open its report.', input.finishedAt, row.id);
    changed();
    return report;
  }
  let problem: string | null = null;
  let patch: StatusPatch = {};
  try {
    const result = validateStatus(JSON.parse(raw), true);
    patch = result.patch;
    if (result.warnings.length) problem = `Some fields were skipped: ${result.warnings.join('; ')}`.slice(0, 600);
  } catch (error) {
    problem = `The agent's status block could not be read (${error instanceof Error ? error.message : String(error)}).`.slice(0, 600);
  }
  writeStatus(row, patch, 'agent', input.finishedAt, { last_checked_at: input.finishedAt, last_run_id: input.runId, check_problem: problem });
  changed();
  return report;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export function publicRelease(row: ReleaseRow) {
  const agent = row.agent_id ? getAgentRow(row.agent_id) : null;
  const lastRun = agent
    ? getDb().prepare(
      'SELECT id, status, started_at AS startedAt, finished_at AS finishedAt FROM scheduled_agent_runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1'
    ).get(agent.id) ?? null
    : null;
  return {
    id: row.id,
    name: row.name,
    notes: row.notes,
    flightUrl: row.flight_url,
    trackerUrl: row.tracker_url,
    rings: parseRings(row),
    health: row.health,
    currentRing: row.current_ring,
    nextRing: row.next_ring,
    nextDate: row.next_date,
    nextAction: row.next_action,
    summary: row.summary,
    lastCheckedAt: row.last_checked_at,
    lastRunId: row.last_run_id,
    checkProblem: row.check_problem,
    updatedBy: row.updated_by,
    statusUpdatedAt: row.status_updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    agent: agent ? {
      id: agent.id,
      name: agent.name,
      avatar: agent.avatar ?? null,
      enabled: agent.enabled === 1,
      schedule: scheduleOf(agent),
      nextRunAt: agent.next_run_at,
      running: isAgentRunning(agent.id),
      lastRun,
    } : null,
  };
}

function handler(fn: (req: any, res: any) => unknown) {
  return async (req: any, res: any, next: any) => {
    try { await fn(req, res); }
    catch (error) {
      if (error instanceof ReleaseError) res.status(error.status).json({ error: error.message });
      else if (error instanceof ScheduledAgentError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

export function releasesRouter(hooks: { deleteAgent: (agentId: string) => void }): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.get('/', handler((_req, res) => res.json({ releases: listReleases().map(publicRelease), defaultRings: DEFAULT_RINGS, ringPresets: RING_PRESETS })));
  router.post('/', handler((req, res) => {
    const { row, agentCreated } = createRelease(req.body);
    // A new agent checks right away, so the row fills in without waiting for the schedule.
    if (agentCreated && row.agent_id && req.body?.checkNow !== false) {
      try { startRun(row.agent_id, 'manual'); } catch (error) { console.error('[releases] first check failed to start', error); }
    }
    res.status(201).json(publicRelease(getRelease(row.id)!));
  }));
  router.patch('/:id', handler((req, res) => res.json(publicRelease(updateRelease(String(req.params.id), req.body)))));
  router.delete('/:id', handler((req, res) => {
    const agentId = deleteRelease(String(req.params.id));
    if (agentId && req.query.deleteAgent === '1') hooks.deleteAgent(agentId);
    res.status(204).end();
  }));
  router.post('/:id/check', handler((req, res) => {
    const row = requireRelease(String(req.params.id));
    if (!row.agent_id || !getAgentRow(row.agent_id)) throw new ReleaseError('No agent follows this release yet. Add one first.', 409);
    const run = startRun(row.agent_id, 'manual');
    changed();
    res.status(202).json({ runId: run.id, release: publicRelease(getRelease(row.id)!) });
  }));
  return router;
}

/**
 * Sessions can read the table, update a release's status like a release agent
 * does, and add a feature switch they introduced. Adding always creates the
 * release's own flight agent, which checks right away.
 */
export function agentReleasesRouter(authenticate: (req: any, res: any) => SessionWithAgents | null): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.get('/', handler((req, res) => {
    if (!authenticate(req, res)) return;
    res.json({ releases: listReleases().map(publicRelease) });
  }));
  router.post('/', handler((req, res) => {
    const session = authenticate(req, res);
    if (!session) return;
    if (session.kind === 'document') throw new ReleaseError('Documents cannot add releases.', 403);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const notes = cleanText(body.notes, 'Notes', MAX_NOTES);
    const addedBy = `Added by session "${session.name}".`;
    const { row } = createRelease({
      name: body.name,
      notes: notes ? `${notes}\n\n${addedBy}` : addedBy,
      flightUrl: body.flightUrl,
      trackerUrl: body.trackerUrl,
      rings: body.rings,
      agent: { mode: 'new', schedule: body.schedule, model: body.model },
    });
    if (row.agent_id && body.checkNow !== false) {
      try { startRun(row.agent_id, 'manual'); } catch (error) { console.error('[releases] first check failed to start', error); }
    }
    res.status(201).json({ release: publicRelease(getRelease(row.id)!) });
  }));
  router.patch('/:id', handler((req, res) => {
    const session = authenticate(req, res);
    if (!session) return;
    if (session.kind === 'document') throw new ReleaseError('Documents cannot update releases.', 403);
    const { row, warnings } = updateReleaseStatusFromSession(String(req.params.id), req.body, session.name);
    res.json({ release: publicRelease(row), warnings });
  }));
  return router;
}
