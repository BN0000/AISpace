import { controlPlaneFetch } from './localSecurity';

export const SYSTEM_ALIVE_POLL_MS = 5_000;
export const SYSTEM_ALIVE_TIMEOUT_MS = 4_000;
/**
 * A few missed answers can be a server restart; about 30 seconds of silence
 * (six checks in a row, five seconds apart) means it is down.
 */
export const SYSTEM_DOWN_AFTER_FAILURES = 6;

/** Outcome of one health check. */
export type HealthResult = 'ok' | 'database-error' | 'unreachable';

/** `critical` is red: the server answers but disk, memory or size is at a dangerous level. */
export type SystemAliveLevel = 'checking' | 'alive' | 'degraded' | 'critical' | 'down';

export type ResourceLevel = 'ok' | 'warning' | 'critical';

export interface ResourceCheck {
  id: string;
  label: string;
  level: ResourceLevel;
  summary: string;
  advice?: string;
}

/** Disk, memory and size checks the server sends with each health answer. */
export interface ResourceHealth {
  level: ResourceLevel;
  checks: ResourceCheck[];
  oldSessions: { count: number; olderThanDays: number };
  checkedAt: string;
}

export interface SystemAliveInput {
  lastResult: HealthResult | null;
  consecutiveFailures: number;
  realtimeConnected: boolean;
  lastOkAt: number | null;
  now: number;
  resources?: ResourceHealth | null;
}

export interface SystemAliveState {
  level: SystemAliveLevel;
  label: string;
  detail: string;
  /** Resource checks that are not ok, worst first. */
  issues: ResourceCheck[];
}

function resourceIssues(resources: ResourceHealth | null | undefined): ResourceCheck[] {
  const rank: Record<ResourceLevel, number> = { ok: 0, warning: 1, critical: 2 };
  return (resources?.checks ?? [])
    .filter((check) => check.level !== 'ok')
    .sort((a, b) => rank[b.level] - rank[a.level]);
}

function issueText(issues: ResourceCheck[]): string {
  return issues.map((issue) => `${issue.label}: ${issue.summary}.`).join(' ');
}

function ago(lastOkAt: number | null, now: number): string {
  if (lastOkAt === null) return 'never';
  const seconds = Math.max(0, Math.round((now - lastOkAt) / 1000));
  if (seconds < 2) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.round(seconds / 60)}m ago`;
}

export function systemAliveState(input: SystemAliveInput): SystemAliveState {
  const lastOk = ago(input.lastOkAt, input.now);
  const state = (level: SystemAliveLevel, label: string, detail: string, issues: ResourceCheck[] = []) =>
    ({ level, label, detail, issues });

  if (input.lastResult === null) {
    return state('checking', 'Checking', 'Checking whether the server is alive…');
  }
  if (input.lastResult === 'unreachable') {
    return input.consecutiveFailures >= SYSTEM_DOWN_AFTER_FAILURES
      ? state('down', 'Down', `The server is not answering. Last answer: ${lastOk}.`)
      : state('degraded', 'Retrying', `The server is not answering (last answer: ${lastOk}). Retrying…`);
  }
  if (input.lastResult === 'database-error') {
    return state('degraded', 'Database problem', 'The server answers, but its database does not.');
  }
  const issues = resourceIssues(input.resources);
  if (issues.some((issue) => issue.level === 'critical')) {
    return state('critical', 'Needs attention', `The system is at risk. ${issueText(issues)}`, issues);
  }
  if (!input.realtimeConnected) {
    return state('degraded', 'Reconnecting', 'The server is alive. Live updates are reconnecting…', issues);
  }
  if (issues.length > 0) {
    return state('degraded', 'Running low', `The system is alive, but needs a look soon. ${issueText(issues)}`, issues);
  }
  return state('alive', 'Alive', `The system is alive. Server and database answered ${lastOk}; live updates connected.`);
}

export interface HealthCheck {
  result: HealthResult;
  resources: ResourceHealth | null;
}

function parseResources(value: unknown): ResourceHealth | null {
  const resources = value as ResourceHealth | null | undefined;
  return resources && Array.isArray(resources.checks) && typeof resources.level === 'string' ? resources : null;
}

/** Ask the server whether it and its database are alive, with its resource checks. Never throws. */
export async function checkSystemHealthDetailed(
  fetchImpl: typeof fetch = controlPlaneFetch,
  timeoutMs = SYSTEM_ALIVE_TIMEOUT_MS,
): Promise<HealthCheck> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl('/api/health', { cache: 'no-store', signal: controller.signal });
    if (response.ok) {
      const body = await response.json().catch(() => null) as { alive?: unknown; resources?: unknown } | null;
      return body?.alive === true
        ? { result: 'ok', resources: parseResources(body.resources) }
        : { result: 'database-error', resources: null };
    }
    return { result: response.status === 503 ? 'database-error' : 'unreachable', resources: null };
  } catch {
    return { result: 'unreachable', resources: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the server whether it and its database are alive. Never throws. */
export async function checkSystemHealth(
  fetchImpl: typeof fetch = controlPlaneFetch,
  timeoutMs = SYSTEM_ALIVE_TIMEOUT_MS,
): Promise<HealthResult> {
  return (await checkSystemHealthDetailed(fetchImpl, timeoutMs)).result;
}
