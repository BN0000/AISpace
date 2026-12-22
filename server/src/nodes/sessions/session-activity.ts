import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { TextDecoder } from 'util';
import type { RequestHandler } from 'express';
import { getDb } from '../../db/db';
import {
  ACTIVITY_DETAIL_LIMITS, activityDetailStats, attachActivityDetails, redactActivityText,
  type ActivityExecutionDetails, type RecordedActivityInput,
} from './activity-details';

export const ACTIVITY_LIMITS = {
  maxReadBytes: 2 * 1024 * 1024,
  maxEvents: 400,
  maxLineBytes: 256 * 1024,
  ...ACTIVITY_DETAIL_LIMITS,
} as const;

const COPILOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[a-z0-9][a-z0-9._:-]{0,255}$/i;

export type ActivityKind = 'status' | 'tool' | 'process' | 'context_link' | 'turn';
export type ActivityState =
  | 'idle' | 'waiting' | 'running'
  | 'started' | 'updated' | 'completed' | 'failed' | 'stopped'
  | 'created' | 'removed' | 'active' | 'unknown';

export interface ActivityEvent {
  id: string;
  sequence: number;
  source: 'manager' | 'copilot';
  kind: ActivityKind;
  timestamp: string;
  title: string;
  detail: string;
  state: ActivityState;
  toolName: string | null;
  execution?: ActivityExecutionDetails;
}

export interface SessionActivity {
  linked: boolean;
  copilotSessionId: string | null;
  status: 'available' | 'empty' | 'unavailable';
  unavailableReason: string | null;
  scope: 'selected_session';
  privacyNotice: string;
  limits: typeof ACTIVITY_LIMITS;
  detailStats: ReturnType<typeof activityDetailStats>;
  window: {
    fileBytes: number | null;
    readBytes: number;
    startByte: number;
    endByte: number;
    eventCount: number;
    omittedEvents: number;
    malformedLines: number;
    oversizedLines: number;
    incompleteTail: boolean;
  };
  truncated: boolean;
  partial: boolean;
  warnings: Array<{ code: string; message: string }>;
  events: ActivityEvent[];
}

interface ControlActivityRow {
  id: string;
  kind: 'status' | 'context_link' | 'process';
  title: string;
  detail: string;
  state: ActivityState;
  occurred_at: string;
}

interface ActivitySession {
  id?: string;
  name?: string;
  status?: 'idle' | 'running' | 'waiting';
  created_at?: string;
  updated_at?: string;
  copilot_session_id: string | null;
}

function cleanLabel(value: unknown, fallback: string, max = 100): string {
  if (typeof value !== 'string') return fallback;
  const clean = redactActivityText(value).text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : fallback;
}

function timestamp(value: unknown): string {
  if (typeof value === 'string' && value.length <= 80 && Number.isFinite(Date.parse(value))) {
    return redactActivityText(value).text;
  }
  return new Date(0).toISOString();
}

function emptyActivity(copilotSessionId: string | null): SessionActivity {
  return {
    linked: copilotSessionId !== null,
    copilotSessionId,
    status: 'empty',
    unavailableReason: null,
    scope: 'selected_session',
    privacyNotice: 'Selected-session execution details and message excerpts are bounded and redacted on the server. Common credentials, binary/opaque payloads, and model reasoning are omitted; raw event JSON is never returned. Unrecorded information cannot be reconstructed. Redaction is best-effort, not a guarantee that every sensitive value can be recognized.',
    limits: ACTIVITY_LIMITS,
    detailStats: activityDetailStats([]),
    window: {
      fileBytes: null, readBytes: 0, startByte: 0, endByte: 0, eventCount: 0,
      omittedEvents: 0, malformedLines: 0, oversizedLines: 0, incompleteTail: false,
    },
    truncated: false,
    partial: false,
    warnings: [],
    events: [],
  };
}

function warn(result: SessionActivity, code: string, message: string, truncated = false): void {
  result.partial = true;
  result.truncated ||= truncated;
  result.warnings.push({ code, message });
}

function normalizedCopilotEvent(
  value: Record<string, unknown>,
  offset: number
): Omit<ActivityEvent, 'sequence'> | null {
  const type = typeof value.type === 'string' ? value.type : '';
  const data = value.data && typeof value.data === 'object' && !Array.isArray(value.data)
    ? value.data as Record<string, unknown>
    : {};
  const eventId = typeof value.id === 'string' && SAFE_ID.test(value.id)
    && redactActivityText(value.id).text === value.id
    ? value.id
    : `offset-${offset}`;
  const base = {
    id: `copilot:${eventId}`,
    source: 'copilot' as const,
    timestamp: timestamp(value.timestamp),
    detail: '',
    toolName: null,
  };

  if (type === 'user.message') {
    return { ...base, kind: 'turn', title: 'User turn received', state: 'started' };
  }
  if (type === 'assistant.turn_start') {
    return { ...base, kind: 'turn', title: 'Assistant turn started', state: 'running' };
  }
  if (type === 'assistant.message' || type === 'assistant.message_delta') {
    return { ...base, kind: 'turn', title: 'Assistant response updated', state: 'updated' };
  }
  if (type === 'assistant.turn_end') {
    return { ...base, kind: 'turn', title: 'Assistant turn completed', state: 'completed' };
  }
  if (type === 'session.start' || type === 'session.resume') {
    return { ...base, kind: 'process', title: type === 'session.start' ? 'Copilot process started' : 'Copilot process resumed', state: 'started' };
  }
  if (type === 'session.shutdown') {
    return { ...base, kind: 'process', title: 'Copilot process stopped', state: 'stopped' };
  }
  if (type === 'subagent.started') {
    return {
      ...base, kind: 'process', title: 'Subagent started', state: 'running',
    };
  }
  if (type === 'subagent.completed') {
    return {
      ...base, kind: 'process', title: 'Subagent completed', state: 'completed',
    };
  }
  if (type === 'subagent.failed' || type === 'session.error') {
    return { ...base, kind: 'process', title: type === 'subagent.failed' ? 'Subagent failed' : 'Copilot session error', state: 'failed' };
  }
  if (type === 'subagent.configured') {
    return { ...base, kind: 'process', title: 'Subagent configured', state: 'updated' };
  }
  if (type === 'tool.execution_start') {
    const name = cleanLabel(data.toolName, 'Tool');
    return {
      ...base, kind: 'tool', title: `${name} started`, state: 'started', toolName: name,
    };
  }
  if (type === 'tool.execution_complete') {
    const name = cleanLabel(data.toolName, 'Tool');
    const failed = data.success === false;
    const completed = data.success === true;
    return {
      ...base, kind: 'tool', title: `${name} ${failed ? 'failed' : completed ? 'completed' : 'finished (outcome unknown)'}`,
      state: failed ? 'failed' : completed ? 'completed' : 'unknown', toolName: name,
    };
  }
  return null;
}

function stableActivity(events: Array<Omit<ActivityEvent, 'sequence'> | ActivityEvent>): ActivityEvent[] {
  const byId = new Map<string, Omit<ActivityEvent, 'sequence'> | ActivityEvent>();
  for (const event of events) byId.set(event.id, event);
  return [...byId.values()]
    .map((event, order) => ({ event, order }))
    .sort((left, right) =>
      Date.parse(left.event.timestamp) - Date.parse(right.event.timestamp)
      || left.order - right.order
    )
    .slice(-ACTIVITY_LIMITS.maxEvents)
    .map(({ event }, index) => ({ ...event, sequence: index + 1 }));
}

export function mergeActivityEvents(
  control: Array<Omit<ActivityEvent, 'sequence'> | ActivityEvent>,
  copilot: Array<Omit<ActivityEvent, 'sequence'> | ActivityEvent>
): ActivityEvent[] {
  return stableActivity([...control, ...copilot]);
}

export function recordSessionActivity(
  sessionIds: string[],
  event: Pick<ControlActivityRow, 'kind' | 'title' | 'detail' | 'state'>,
  occurredAt = new Date().toISOString()
): void {
  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO session_activity_events
      (id, session_id, kind, title, detail, state, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const write = db.transaction(() => {
    for (const sessionId of [...new Set(sessionIds)]) {
      insert.run(randomUUID(), sessionId, event.kind, event.title, event.detail, event.state, occurredAt);
    }
  });
  write();
}

export function getControlActivity(session: ActivitySession): ActivityEvent[] {
  if (!session.id) return [];
  const db = getDb();
  const rows = db.prepare(
    `SELECT id, kind, title, detail, state, occurred_at
     FROM session_activity_events
     WHERE session_id = ?
     ORDER BY occurred_at DESC, id DESC
     LIMIT ?`
  ).all(session.id, ACTIVITY_LIMITS.maxEvents) as ControlActivityRow[];
  const links = db.prepare(
    `SELECT cl.id, cl.link_type, cl.created_at,
            cl.source_session_id, cl.target_session_id
     FROM context_links cl
     WHERE cl.source_session_id = ? OR cl.target_session_id = ?`
  ).all(session.id, session.id) as Array<{
    id: string; link_type: string; created_at: string;
    source_session_id: string; target_session_id: string;
  }>;
  const synthesized: Array<Omit<ActivityEvent, 'sequence'>> = [{
    id: `manager:created:${session.id}`,
    source: 'manager',
    kind: 'process',
    timestamp: timestamp(session.created_at),
    title: 'Session created',
    detail: '',
    state: 'created',
    toolName: null,
  }, {
    id: `manager:status-snapshot:${session.id}`,
    source: 'manager',
    kind: 'status',
    timestamp: timestamp(session.created_at),
    title: `Session is ${session.status ?? 'idle'}`,
    detail: 'Current authoritative status',
    state: session.status ?? 'idle',
    toolName: null,
  }];
  for (const link of links) {
    const outgoing = link.source_session_id === session.id;
    synthesized.push({
      id: `manager:link-active:${link.id}`,
      source: 'manager',
      kind: 'context_link',
      timestamp: timestamp(link.created_at),
      title: `${cleanLabel(link.link_type, 'Context')} link active`,
      detail: outgoing ? 'Outgoing context relationship' : 'Incoming context relationship',
      state: 'active',
      toolName: null,
    });
  }
  return stableActivity([
    ...rows.map((row) => ({
      id: `manager:${row.id}`,
      source: 'manager' as const,
      kind: row.kind,
      timestamp: timestamp(row.occurred_at),
      title: cleanLabel(row.title, 'Session activity'),
      detail: cleanLabel(row.detail, '', 180),
      state: row.state,
      toolName: null,
    })),
    ...synthesized,
  ]);
}

export async function readSessionActivity(
  copilotSessionId: string,
  stateDir = process.env.CLI_MANAGER_SESSION_STATE_DIR || path.join(os.homedir(), '.copilot', 'session-state')
): Promise<SessionActivity> {
  const result = emptyActivity(copilotSessionId);
  if (!COPILOT_ID.test(copilotSessionId)) {
    result.status = 'unavailable';
    result.unavailableReason = 'The linked Copilot session ID is not valid.';
    return result;
  }

  let handle: fs.promises.FileHandle | undefined;
  try {
    const root = await fs.promises.realpath(stateDir);
    const directory = path.join(root, copilotSessionId);
    const directoryStat = await fs.promises.lstat(directory);
    const file = path.join(directory, 'events.jsonl');
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()
      || await fs.promises.realpath(directory) !== directory) {
      throw Object.assign(new Error('unsafe directory'), { code: 'EINVAL' });
    }
    const fileStat = await fs.promises.lstat(file);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw Object.assign(new Error('unsafe file'), { code: 'EINVAL' });
    }
    handle = await fs.promises.open(file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    const currentDirectory = await fs.promises.lstat(directory);
    if (!stat.isFile() || stat.ino !== fileStat.ino || stat.dev !== fileStat.dev
      || currentDirectory.ino !== directoryStat.ino || currentDirectory.dev !== directoryStat.dev
      || await fs.promises.realpath(directory) !== directory
      || !Number.isSafeInteger(stat.size) || stat.size < 0) {
      throw new Error('Activity path changed while opening');
    }
    result.window.fileBytes = stat.size;
    result.window.startByte = Math.max(0, stat.size - ACTIVITY_LIMITS.maxReadBytes);
    const size = Math.min(stat.size, ACTIVITY_LIMITS.maxReadBytes);
    const buffer = Buffer.alloc(size);
    let bytesRead = 0;
    while (bytesRead < size) {
      const part = await handle.read(buffer, bytesRead, size - bytesRead, result.window.startByte + bytesRead);
      if (!part.bytesRead) break;
      bytesRead += part.bytesRead;
    }
    result.window.readBytes = bytesRead;
    result.window.endByte = result.window.startByte + bytesRead;
    if (result.window.startByte > 0) {
      warn(result, 'earlier_bytes_omitted', 'Earlier activity was omitted by the bounded read window.', true);
    }

    const firstBoundary = result.window.startByte > 0
      ? buffer.subarray(0, bytesRead).indexOf(10)
      : -1;
    let cursor = result.window.startByte > 0
      ? firstBoundary < 0 ? bytesRead : firstBoundary + 1
      : 0;
    const events: Array<Omit<ActivityEvent, 'sequence'>> = [];
    const recorded = new Map<string, RecordedActivityInput>();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    while (cursor < bytesRead) {
      const newline = buffer.indexOf(10, cursor);
      const end = newline < 0 ? bytesRead : newline;
      const offset = result.window.startByte + cursor;
      const length = end - cursor;
      cursor = end + 1;
      if (length > ACTIVITY_LIMITS.maxLineBytes) {
        result.window.oversizedLines++;
        continue;
      }
      try {
        const line = decoder.decode(buffer.subarray(offset - result.window.startByte, end)).trim();
        if (!line) continue;
        const value = JSON.parse(line);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
        const normalized = normalizedCopilotEvent(value, offset);
        if (normalized) {
          events.push(normalized);
          recorded.set(normalized.id, {
            id: normalized.id, offset, type: value.type, timestamp: value.timestamp,
            recordedId: value.id, agentId: value.agentId,
            data: value.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data : {},
          });
        }
      } catch {
        if (newline < 0) result.window.incompleteTail = true;
        else result.window.malformedLines++;
      }
    }
    result.window.omittedEvents = Math.max(0, events.length - ACTIVITY_LIMITS.maxEvents);
    result.events = stableActivity(events);
    attachActivityDetails(result.events, recorded);
    result.detailStats = activityDetailStats(result.events);
    if (result.detailStats.truncatedEvents || result.detailStats.omittedEvents) {
      warn(result, 'detail_limits', 'Some execution details were shortened or omitted by the field, structure, or snapshot budgets.', true);
    }
    const after = await handle.stat();
    if (bytesRead !== size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      warn(result, 'log_changed', 'The activity file changed during this bounded snapshot; a live refresh may contain newer data.');
    }
    result.window.eventCount = result.events.length;
    result.status = result.events.length ? 'available' : 'empty';
    if (result.window.omittedEvents) {
      warn(result, 'event_limit', `Earlier normalized events were omitted; only the latest ${ACTIVITY_LIMITS.maxEvents} are returned.`, true);
    }
    if (result.window.malformedLines) warn(result, 'malformed_entries', 'Malformed activity records were skipped.');
    if (result.window.oversizedLines) warn(result, 'oversized_entries', 'Oversized activity records were skipped.', true);
    if (result.window.incompleteTail) warn(result, 'incomplete_tail', 'A partially written final event was skipped.');
  } catch {
    result.status = 'unavailable';
    result.unavailableReason = 'No safely readable activity log is available for the linked Copilot session.';
  } finally {
    await handle?.close();
  }
  return result;
}

type ActivitySessionLookup = (id: string) => ActivitySession | undefined | null;

export function createSessionActivityHandler(
  getSession: ActivitySessionLookup,
  readActivity: (copilotId: string) => Promise<SessionActivity> = readSessionActivity,
  readControl: (session: ActivitySession) => ActivityEvent[] = getControlActivity
): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (typeof req.params.id !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,199}$/i.test(req.params.id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    try {
      const session = getSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }
      const control = readControl(session);
      const result = session.copilot_session_id
        ? await readActivity(session.copilot_session_id)
        : emptyActivity(null);
      const uniqueBeforeLimit = new Set([...control, ...result.events].map((event) => event.id)).size;
      result.events = mergeActivityEvents(control, result.events);
      result.detailStats = activityDetailStats(result.events);
      const mergeOmissions = Math.max(0, uniqueBeforeLimit - result.events.length);
      if (mergeOmissions > 0) {
        result.window.omittedEvents += mergeOmissions;
        warn(result, 'combined_event_limit',
          `${mergeOmissions} earlier normalized event(s) were omitted after combining AI Space and Copilot activity.`, true);
      }
      result.window.eventCount = result.events.length;
      result.status = result.events.length ? 'available' : result.status;
      result.unavailableReason = result.events.length ? null : result.unavailableReason;
      res.json(result);
    } catch {
      res.status(503).json({ error: 'Could not load session activity. Please retry.' });
    }
  };
}
