import { sanitizeFlowText } from '../../automation/agent-flows';

export const ACTIVITY_DETAIL_LIMITS = {
  maxFieldChars: 8_000,
  messageExcerptChars: 2_000,
  maxDetailBytes: 256 * 1024,
  maxFieldsPerEvent: 8,
  maxCollectionEntries: 40,
  maxDetailDepth: 5,
  maxNodesPerField: 250,
} as const;

export interface ActivityDetailField {
  name: string;
  label: string;
  format: 'text' | 'json';
  value: string;
  state: 'available' | 'empty' | 'unavailable' | 'redacted' | 'omitted';
  redacted: boolean;
  truncated: boolean;
}

export type ActivityExecutionDetails =
  | { status: 'omitted'; reason: string }
  | {
      status: 'available';
      eventType: string;
      recordedAt: string | null;
      identifiers: Record<string, string>;
      correlation: 'matched' | 'unmatched' | 'ambiguous' | 'out_of_order' | 'not_applicable';
      relatedEventId: string | null;
      startedAt: string | null;
      completedAt: string | null;
      durationMs: number | null;
      fields: ActivityDetailField[];
      notes: string[];
      redacted: boolean;
      truncated: boolean;
    };

export interface RecordedActivityInput {
  id: string;
  offset: number;
  type: string;
  timestamp: unknown;
  recordedId: unknown;
  agentId: unknown;
  data: Record<string, unknown>;
}

const REDACTED = '[REDACTED]';
const OMITTED = '[OMITTED: binary or opaque data]';
const OMITTED_DETAILS: ActivityExecutionDetails = {
  status: 'omitted', reason: 'The snapshot detail budget was reached. Newest event details are prioritized.',
};

function secretKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /authorization|cookie|password|passwd|passphrase|secret|credential|privatekey|apikey|accesskey/.test(name)
    || /token$/.test(name) || /^(?:auth|sig|signature|connectionstring)$/.test(name);
}

function opaqueKey(key: string): boolean {
  return /^(?:reasoning.*|thinking.*|encryptedcontent|.*base64.*|binary.*|blob|bytes|(?:image|audio|video)(?:data|content|bytes|buffer|url)?)$/i
    .test(key.replace(/[^a-z0-9]/gi, ''));
}

export function redactActivityText(value: string): { text: string; redacted: boolean; omitted: boolean } {
  let text = value
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001B[@-_]/g, '');
  const before = text;
  // Mask escaped/unterminated quoted credentials before the shared sanitizer
  // can remove their opening delimiter and leave a trailing fragment behind.
  text = text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi, REDACTED)
    .replace(/\b(?:data:[\w.+/-]+(?:;[\w=.+/-]+)*;base64,)[a-z0-9+/=_-]+/gi, OMITTED)
    .replace(/\b(Bearer|Basic)[ \t]+[a-z0-9+/_=.~:-]+/gi, `$1 ${REDACTED}`)
    .replace(/(\b[\w.-]{0,80}(?:authorization|cookie|api[_-]?key|token|password|secret)[\w.-]{0,80}\\+["']\s*[:=]\s*)[^\r\n]*/gi, `$1${REDACTED}`)
    .replace(/(["'\\]*\b(?:reasoning\w{0,40}|thinking\w{0,40}|encrypted[_-]?content|base64|binary)["'\\]*\s*[:=]\s*)[^\r\n]*/gi, `$1${OMITTED}`)
    .replace(/(["']?\b(?:proxy-authorization|authorization|cookie|set-cookie|x-cli-manager-token|x-api-key)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*(?:"|(?=\r?\n|$))|'(?:\\.|[^'\\\r\n])*(?:'|(?=\r?\n|$))|[^\r\n"']*(?:\r?\n[ \t]+[^\r\n]*)*)/gi, `$1${REDACTED}`)
    .replace(/(["']?\b[\w.-]{0,80}(?:api[_-]?key|access[_-]?key|private[_-]?key|connection[_-]?string|token|password|passwd|passphrase|secret|credential|signature)[\w.-]{0,80}["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*(?:"|(?=\r?\n|$))|'(?:\\.|[^'\\\r\n])*(?:'|(?=\r?\n|$))|[^\s,;&}"']+)/gi, `$1${REDACTED}`)
    .replace(/(--(?:[\w-]{0,80}(?:api-key|token|password|passwd|passphrase|secret|credential)|(?:proxy-)?user)(?:\s+|=))(?:"(?:\\.|[^"\\\r\n])*(?:"|(?=\r?\n|$))|'(?:\\.|[^'\\\r\n])*(?:'|(?=\r?\n|$))|[^\s]+)/gi, `$1${REDACTED}`)
    .replace(/(\s-u\s+)(?:"[^"\r\n]*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s]+)/g, `$1${REDACTED}`)
    .replace(/\b((?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/)[^/\s@]+@/gi, `$1${REDACTED}@`)
    .replace(/([?&](?:sig|signature|key|code)=)[^&\s"']+/gi, `$1${REDACTED}`)
    .replace(/\b[a-z0-9+/_-]{100,}={0,2}\b/gi, OMITTED);
  text = sanitizeFlowText(text);
  return {
    text,
    redacted: text !== before || /\[REDACTED(?:[^\]]*)\]/.test(text),
    omitted: text.includes(OMITTED),
  };
}

interface SanitizedValue {
  value: unknown;
  redacted: boolean;
  truncated: boolean;
  omitted: boolean;
}

function sanitizeValue(value: unknown): SanitizedValue {
  const result: SanitizedValue = { value: null, redacted: false, truncated: false, omitted: false };
  const seen = new WeakSet<object>();
  let nodes = ACTIVITY_DETAIL_LIMITS.maxNodesPerField as number;
  const visit = (item: unknown, depth: number): unknown => {
    if (nodes-- <= 0 || depth >= ACTIVITY_DETAIL_LIMITS.maxDetailDepth) {
      result.truncated = true;
      return '[Structured value limit reached]';
    }
    if (typeof item === 'string') {
      const safe = redactActivityText(item);
      result.redacted ||= safe.redacted;
      result.omitted ||= safe.omitted;
      result.truncated ||= safe.text.length > ACTIVITY_DETAIL_LIMITS.maxFieldChars;
      return safe.text.slice(0, ACTIVITY_DETAIL_LIMITS.maxFieldChars);
    }
    if (item === null || typeof item === 'boolean' || typeof item === 'number') return item;
    if (typeof item !== 'object') return '[Unsupported recorded value]';
    if (seen.has(item)) {
      result.truncated = true;
      return '[Circular value omitted]';
    }
    seen.add(item);
    if (Array.isArray(item)) {
      const count = Math.min(item.length, ACTIVITY_DETAIL_LIMITS.maxCollectionEntries, Math.max(0, nodes));
      const output: unknown[] = [];
      for (let index = 0; index < count && nodes > 0; index++) output.push(visit(item[index], depth + 1));
      result.truncated ||= output.length < item.length;
      return output;
    }
    const source = item as Record<string, unknown>;
    if (source.encoding === 'base64' || source.type === 'Buffer'
      || (typeof source.type === 'string' && /^(?:image|image_url|input_image|audio|input_audio|video|blob)$/i.test(source.type))
      || (typeof source.mimeType === 'string' && /^(?:image|audio|video)\/|^application\/(?:octet-stream|pdf|zip)/i.test(source.mimeType))) {
      result.omitted = true;
      return OMITTED;
    }
    const output: Record<string, unknown> = Object.create(null);
    const keys = Object.keys(source).filter((key) => source[key] !== undefined);
    const count = Math.min(keys.length, ACTIVITY_DETAIL_LIMITS.maxCollectionEntries, Math.max(0, nodes));
    result.truncated ||= count < keys.length;
    for (const key of keys.slice(0, count)) {
      if (nodes <= 0) {
        result.truncated = true;
        break;
      }
      const label = redactActivityText(key);
      const safeKey = label.text.slice(0, 100);
      result.redacted ||= label.redacted;
      result.truncated ||= label.text.length > 100;
      if (secretKey(key)) {
        output[safeKey] = REDACTED;
        result.redacted = true;
        nodes--;
      } else if (opaqueKey(key)) {
        output[safeKey] = OMITTED;
        result.omitted = true;
        nodes--;
      } else {
        output[safeKey] = visit(source[key], depth + 1);
      }
    }
    return output;
  };
  result.value = visit(value, 0);
  return result;
}

function field(name: string, label: string, value: unknown, maxChars = ACTIVITY_DETAIL_LIMITS.maxFieldChars as number): ActivityDetailField {
  if (value === undefined || value === null) {
    return { name, label, format: 'text', value: '', state: 'unavailable', redacted: false, truncated: false };
  }
  const safe = sanitizeValue(value);
  const format = typeof safe.value === 'string' ? 'text' : 'json';
  const serialized = format === 'text' ? safe.value as string : JSON.stringify(safe.value, null, 2);
  const rendered = serialized.slice(0, maxChars);
  return {
    name, label, format, value: rendered,
    state: serialized === REDACTED ? 'redacted' : serialized === OMITTED ? 'omitted'
      : serialized === '' || serialized === '{}' || serialized === '[]' ? 'empty' : 'available',
    redacted: safe.redacted,
    truncated: safe.truncated || serialized.length > maxChars,
  };
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function textOutput(value: unknown): unknown {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.slice(0, ACTIVITY_DETAIL_LIMITS.maxCollectionEntries + 1).map((item) => {
      if (typeof item === 'string') return item;
      const entry = object(item);
      return entry.type === 'text' && typeof entry.text === 'string' ? entry.text : OMITTED;
    });
  }
  const data = object(value);
  if (data.type && data.type !== 'text') return OMITTED;
  const pieces: Record<string, unknown> = {};
  for (const key of ['content', 'text', 'stdout', 'stderr', 'output', 'detailedContent']) {
    if (typeof data[key] === 'string' || Array.isArray(data[key])) pieces[key] = textOutput(data[key]);
  }
  if (!Object.keys(pieces).length) return value === undefined ? undefined : OMITTED;
  return Object.keys(pieces).length === 1 ? Object.values(pieces)[0] : pieces;
}

function id(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
}

function time(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 80
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value)) ? value : null;
}

interface Pairing {
  correlation: Extract<ActivityExecutionDetails, { status: 'available' }>['correlation'];
  other?: RecordedActivityInput;
}

function phase(input: RecordedActivityInput): 'start' | 'complete' | null {
  if (input.type === 'tool.execution_start' || input.type === 'subagent.started') return 'start';
  if (['tool.execution_complete', 'subagent.completed', 'subagent.failed'].includes(input.type)) return 'complete';
  return null;
}

function pairInputs(inputs: RecordedActivityInput[]): Map<string, Pairing> {
  const result = new Map<string, Pairing>();
  const groups = new Map<string, RecordedActivityInput[]>();
  for (const input of inputs) {
    if (!phase(input)) continue;
    result.set(input.id, { correlation: 'unmatched' });
    const data = input.data;
    const call = input.type.startsWith('subagent.') ? data.agentId ?? data.toolCallId : data.toolCallId;
    const tool = input.type.startsWith('tool.');
    const agent = input.agentId ?? (tool ? data.agentId : undefined);
    const parent = data.parentToolCallId;
    if (tool && input.agentId != null && data.agentId != null && input.agentId !== data.agentId) {
      result.set(input.id, { correlation: 'ambiguous' });
      continue;
    }
    if (!id(call) || [agent, parent].some((value) => value != null && !id(value))) continue;
    const key = JSON.stringify([input.type.startsWith('subagent.') ? 'subagent' : 'tool', call, agent ?? null, parent ?? null]);
    const group = groups.get(key) ?? [];
    group.push(input);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const starts = group.filter((input) => phase(input) === 'start');
    const ends = group.filter((input) => phase(input) === 'complete');
    if (starts.length > 1 || ends.length > 1) {
      for (const input of group) result.set(input.id, { correlation: 'ambiguous' });
      continue;
    }
    if (starts.length !== 1 || ends.length !== 1) continue;
    const [start] = starts;
    const [end] = ends;
    if (start.data.turnId != null && end.data.turnId != null && start.data.turnId !== end.data.turnId) {
      result.set(start.id, { correlation: 'ambiguous' });
      result.set(end.id, { correlation: 'ambiguous' });
    } else if (start.offset >= end.offset) {
      result.set(start.id, { correlation: 'out_of_order' });
      result.set(end.id, { correlation: 'out_of_order' });
    } else {
      result.set(start.id, { correlation: 'matched', other: end });
      result.set(end.id, { correlation: 'matched', other: start });
    }
  }
  return result;
}

function buildDetails(input: RecordedActivityInput, pairing?: Pairing): ActivityExecutionDetails {
  const other = pairing?.other;
  const start = phase(input) === 'start' ? input : other;
  const end = phase(input) === 'complete' ? input : other;
  const startData = start?.data ?? input.data;
  const endData = end?.data ?? (phase(input) === null ? input.data : {});
  const data = input.data;
  const args = object(startData.arguments);
  const fields: ActivityDetailField[] = [];
  const notes: string[] = [];
  if (input.type.startsWith('tool.')) {
    fields.push(
      field('purpose', 'Purpose / description', startData.description ?? startData.toolDescription ?? args.description),
      field('command', 'Command / script', args.command ?? startData.command ?? args.cmd ?? args.script),
      field('arguments', 'Structured tool arguments', startData.arguments),
      field('output', 'Textual tool output', textOutput(endData.result ?? endData.output)),
      field('error', 'Recorded error', endData.error ?? object(endData.result).error),
    );
    const result = object(endData.result);
    const exitCode = endData.exitCode ?? endData.exit_code ?? result.exitCode ?? result.exit_code;
    const signal = endData.signal ?? result.signal;
    fields.push(field('exit', 'Exit details', exitCode !== undefined || signal !== undefined ? { exitCode, signal } : undefined));
  } else if (['user.message', 'assistant.message', 'assistant.message_delta'].includes(input.type)) {
    fields.push(field('message', 'Message excerpt — full conversation is in Conversation',
      textOutput(data.content ?? data.deltaContent), ACTIVITY_DETAIL_LIMITS.messageExcerptChars));
  } else if (input.type.startsWith('subagent.')) {
    fields.push(
      field('agent', 'Recorded subagent identity', {
        name: data.agentDisplayName ?? data.agentName ?? data.name,
        agentType: data.agentType ?? data.agent_type,
        description: data.description,
        mode: data.mode,
        model: data.model,
      }),
      field('output', 'Recorded subagent output', textOutput(endData.result)),
      field('error', 'Recorded subagent error', endData.error),
    );
  } else if (input.type === 'session.error') {
    fields.push(field('error', 'Recorded session error', data.error ?? data.message));
  } else {
    fields.push(field('lifecycle', 'Recorded lifecycle details', {
      model: data.model, reason: data.reason, exitCode: data.exitCode,
    }));
  }
  const identifiers: Record<string, string> = {};
  let redacted = false;
  let truncated = false;
  for (const [key, value] of Object.entries({
    eventId: input.recordedId, callId: data.toolCallId,
    agentId: input.agentId ?? (input.type.startsWith('tool.') ? data.agentId : undefined),
    parentToolCallId: data.parentToolCallId, turnId: data.turnId,
    subagentId: input.type.startsWith('subagent.') ? data.agentId : undefined,
    parentAgentId: data.parentAgentId,
  })) {
    if (typeof value !== 'string' || !value) continue;
    const safe = redactActivityText(value);
    identifiers[key] = safe.text.slice(0, 256);
    redacted ||= safe.redacted;
    truncated ||= safe.text.length > 256;
  }
  const correlation = pairing?.correlation ?? 'not_applicable';
  const startedAt = start ? time(start.timestamp) : null;
  const completedAt = end ? time(end.timestamp) : null;
  const elapsed = startedAt && completedAt ? Date.parse(completedAt) - Date.parse(startedAt) : null;
  const durationMs = correlation === 'matched' && elapsed !== null && Number.isSafeInteger(elapsed) && elapsed >= 0 ? elapsed : null;
  if (correlation === 'unmatched') notes.push('No matching start/completion in this displayed window. This is not proof of current liveness.');
  if (correlation === 'ambiguous') notes.push('Scoped IDs are reused or disagree in the read window; no pairing or duration is inferred.');
  if (correlation === 'out_of_order') notes.push('Completion precedes its start in file order; no pairing or duration is inferred.');
  if (correlation === 'matched' && durationMs === null) notes.push('A matching event is recorded, but missing/reversed timestamps prevent a trustworthy duration.');
  if (input.type === 'tool.execution_complete' && data.success !== true && data.success !== false) {
    notes.push('Completion is recorded, but its success/outcome is not recorded.');
  }
  return {
    status: 'available', eventType: input.type, recordedAt: time(input.timestamp), identifiers,
    correlation, relatedEventId: other?.id ?? null, startedAt, completedAt, durationMs,
    fields: fields.slice(0, ACTIVITY_DETAIL_LIMITS.maxFieldsPerEvent), notes,
    redacted: redacted || fields.some((item) => item.redacted),
    truncated: truncated || fields.some((item) => item.truncated),
  };
}

export function attachActivityDetails<T extends { id: string; execution?: ActivityExecutionDetails; title: string; toolName: string | null }>(
  events: T[],
  recorded: Map<string, RecordedActivityInput>
): void {
  const inputs = events.flatMap((event) => recorded.has(event.id) ? [recorded.get(event.id)!] : []);
  const visible = new Set(events.map((event) => event.id));
  const pairings = pairInputs([...recorded.values()]);
  const omissionBytes = Buffer.byteLength(JSON.stringify(OMITTED_DETAILS));
  let remaining = ACTIVITY_DETAIL_LIMITS.maxDetailBytes as number;
  let pending = inputs.length;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    const input = recorded.get(event.id);
    if (!input) continue;
    pending--;
    const candidate = pairings.get(event.id);
    const pairing = candidate?.other && !visible.has(candidate.other.id)
      ? { correlation: 'unmatched' as const } : candidate;
    if (input.type === 'tool.execution_complete' && pairing?.other) {
      const recordedName = pairing.other.data.toolName;
      const name = typeof recordedName === 'string'
        ? redactActivityText(recordedName).text.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Tool'
        : 'Tool';
      event.toolName = name;
      event.title = `${name} ${input.data.success === false ? 'failed' : input.data.success === true ? 'completed' : 'finished (outcome unknown)'}`;
    }
    const details = buildDetails(input, pairing);
    const bytes = Buffer.byteLength(JSON.stringify(details));
    if (bytes <= remaining - pending * omissionBytes) {
      event.execution = details;
      remaining -= bytes;
    } else {
      event.execution = { ...OMITTED_DETAILS };
      remaining -= omissionBytes;
    }
  }
}

export function activityDetailStats(events: Array<{ execution?: ActivityExecutionDetails }>) {
  let returnedBytes = 0;
  let redactedEvents = 0;
  let truncatedEvents = 0;
  let omittedEvents = 0;
  for (const { execution } of events) {
    if (!execution) continue;
    returnedBytes += Buffer.byteLength(JSON.stringify(execution));
    if (execution.status === 'omitted') omittedEvents++;
    else {
      if (execution.redacted) redactedEvents++;
      if (execution.truncated) truncatedEvents++;
    }
  }
  return { returnedBytes, redactedEvents, truncatedEvents, omittedEvents };
}
