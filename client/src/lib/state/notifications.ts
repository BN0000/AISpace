import type { GraphEvent, ScheduledAgentNotice, Session, SessionStatus, Tab } from '../../types';
import type { TodoNotice } from '../projects/todos';

export const MAX_NOTIFICATIONS = 50;
export const MAX_VISIBLE_TOASTS = 3;

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';

/** Lowest to highest. A chosen level shows that severity and every one above it. */
export const NOTIFICATION_LEVELS: readonly NotificationSeverity[] = ['info', 'success', 'warning', 'error'];

export const NOTIFICATION_LEVEL_LABELS: Record<NotificationSeverity, string> = {
  info: 'Everything',
  success: 'Success and up',
  warning: 'Warnings and errors',
  error: 'Errors only',
};

export function meetsNotificationLevel(severity: NotificationSeverity, level: NotificationSeverity): boolean {
  return NOTIFICATION_LEVELS.indexOf(severity) >= NOTIFICATION_LEVELS.indexOf(level);
}

const NOTIFICATION_LEVEL_KEY = 'ai-space.notificationLevel';

function levelStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readNotificationLevel(storage: Pick<Storage, 'getItem'> | null = levelStorage()): NotificationSeverity {
  try {
    const value = storage?.getItem(NOTIFICATION_LEVEL_KEY);
    return NOTIFICATION_LEVELS.includes(value as NotificationSeverity) ? value as NotificationSeverity : 'info';
  } catch {
    return 'info';
  }
}

export function persistNotificationLevel(level: NotificationSeverity, storage: Pick<Storage, 'setItem'> | null = levelStorage()): void {
  try { storage?.setItem(NOTIFICATION_LEVEL_KEY, level); } catch { /* private mode: the level lasts until reload */ }
}

export interface SessionStatusSnapshotEntry {
  id: string;
  status: SessionStatus;
}

export interface SessionStatusTransition {
  session: Session;
  previousStatus: SessionStatus;
  status: SessionStatus;
}

export interface AppNotification {
  id: string;
  type: 'session-status' | 'session-delete-error' | 'scheduled-agent' | 'todo' | 'system' | 'agent-graph';
  /** Agent graph changes: the session that made them, so a burst becomes one notification. */
  actorSessionId?: string;
  /** Agent graph changes folded into this notification. */
  eventCount?: number;
  /** Scheduled agent run this notification opens. */
  scheduledRunId?: string;
  /** To-do this notification is about. */
  todoId?: string;
  severity: NotificationSeverity;
  sessionId: string;
  tabId: string | null;
  sessionName: string;
  projectName: string;
  previousStatus: SessionStatus;
  status: SessionStatus;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
  toastVisible: boolean;
}

const STATUS_PRESENTATION: Record<
  SessionStatus,
  { title: string; label: string; severity: NotificationSeverity }
> = {
  running: {
    title: 'Session running',
    label: 'running',
    severity: 'info',
  },
  waiting: {
    title: 'Session waiting',
    label: 'waiting for input',
    severity: 'warning',
  },
  idle: {
    title: 'Session idle',
    label: 'idle',
    severity: 'success',
  },
};

let notificationSequence = 0;

/**
 * Tracks only statuses delivered through the ordered WebSocket stream.
 * A connection snapshot replaces the baseline without yielding transitions,
 * which prevents initial hydration and reconnect catch-up from replaying alerts.
 */
export class SessionStatusObserver {
  private statuses = new Map<string, SessionStatus>();
  private hasSnapshot = false;

  reset(entries: readonly SessionStatusSnapshotEntry[]): void {
    this.statuses = new Map(entries.map((entry) => [entry.id, entry.status]));
    this.hasSnapshot = true;
  }

  observeCreated(session: Pick<Session, 'id' | 'status'>): void {
    this.statuses.set(session.id, session.status);
  }

  seedUnknown(entries: readonly SessionStatusSnapshotEntry[]): void {
    for (const entry of entries) {
      if (!this.statuses.has(entry.id)) this.statuses.set(entry.id, entry.status);
    }
  }

  observeUpdated(session: Session): SessionStatusTransition | null {
    const previousStatus = this.statuses.get(session.id);
    this.statuses.set(session.id, session.status);

    if (!this.hasSnapshot || previousStatus === undefined || previousStatus === session.status) {
      return null;
    }

    return {
      session,
      previousStatus,
      status: session.status,
    };
  }

  forget(sessionId: string): void {
    this.statuses.delete(sessionId);
  }
}

export function reconcileSessionStatusSnapshot(
  sessions: readonly Session[],
  entries: readonly SessionStatusSnapshotEntry[]
): Session[] {
  const statuses = new Map(entries.map((entry) => [entry.id, entry.status]));
  return sessions.map((session) => {
    const status = statuses.get(session.id);
    return status && status !== session.status ? { ...session, status } : session;
  });
}

export function createSessionStatusNotification(
  transition: SessionStatusTransition,
  tabs: readonly Tab[],
  options: { id?: string; now?: number } = {}
): AppNotification {
  const now = options.now ?? Date.now();
  const presentation = STATUS_PRESENTATION[transition.status];
  const projectName =
    tabs.find((tab) => tab.id === transition.session.tab_id)?.name ?? 'Unassigned project';

  return {
    id:
      options.id ??
      `session-status-${transition.session.id}-${now}-${++notificationSequence}`,
    type: 'session-status',
    severity: presentation.severity,
    sessionId: transition.session.id,
    tabId: transition.session.tab_id,
    sessionName: transition.session.name,
    projectName,
    previousStatus: transition.previousStatus,
    status: transition.status,
    title: presentation.title,
    message:
      `"${transition.session.name}" is ${presentation.label} in ${projectName}.`,
    createdAt: new Date(now).toISOString(),
    read: false,
    toastVisible: true,
  };
}

export function createSessionDeleteErrorNotification(
  session: Pick<Session, 'id' | 'name' | 'status' | 'tab_id'>,
  tabs: readonly Tab[],
  reason: string,
  options: { id?: string; now?: number; refreshed?: boolean } = {}
): AppNotification {
  const now = options.now ?? Date.now();
  const projectName =
    tabs.find((tab) => tab.id === session.tab_id)?.name ?? 'Unassigned project';
  const detail = reason.trim().replace(/[.!?]+$/, '') || 'The server rejected the request';
  const recovery = options.refreshed === false
    ? ' The local session card was restored, but the session list could not be refreshed.'
    : ' The session list was refreshed from the server.';

  return {
    id:
      options.id ??
      `session-delete-error-${session.id}-${now}-${++notificationSequence}`,
    type: 'session-delete-error',
    severity: 'error',
    sessionId: session.id,
    tabId: session.tab_id,
    sessionName: session.name,
    projectName,
    previousStatus: session.status,
    status: session.status,
    title: 'Could not delete session',
    message: `"${session.name}" was not deleted: ${detail}.${recovery}`,
    createdAt: new Date(now).toISOString(),
    read: false,
    toastVisible: true,
  };
}

export function createScheduledAgentNotification(
  notice: ScheduledAgentNotice,
  options: { id?: string; now?: number } = {}
): AppNotification {
  const now = options.now ?? Date.now();
  const failed = notice.status === 'failed';
  return {
    id: options.id ?? `scheduled-agent-${notice.runId}`,
    type: 'scheduled-agent',
    scheduledRunId: notice.runId,
    severity: failed ? 'error' : 'info',
    sessionId: '',
    tabId: null,
    sessionName: notice.agentName,
    projectName: 'Scheduled agents',
    previousStatus: 'idle',
    status: 'idle',
    title: failed ? `${notice.agentName} failed` : notice.agentName,
    message: notice.message,
    createdAt: new Date(now).toISOString(),
    read: false,
    toastVisible: true,
  };
}

export function enqueueBoundedNotification(
  current: readonly AppNotification[],
  notification: AppNotification
): AppNotification[] {
  let visibleSlots = MAX_VISIBLE_TOASTS - 1;
  const existing = current.map((item) => {
    if (!item.toastVisible) return item;
    if (visibleSlots > 0) {
      visibleSlots--;
      return item;
    }
    return { ...item, toastVisible: false };
  });

  return [notification, ...existing].slice(0, MAX_NOTIFICATIONS);
}

/** Red System light: the server is down or a resource is at a dangerous level. */
export function createSystemNotification(
  state: { level: string; detail: string; issues: { level: string; label: string; summary: string; advice?: string }[] },
  options: { id?: string; now?: number } = {}
): AppNotification {
  const now = options.now ?? Date.now();
  const critical = state.issues.filter((issue) => issue.level === 'critical');
  const down = state.level === 'down';
  return {
    id: options.id ?? `system-${now}-${++notificationSequence}`,
    type: 'system',
    severity: 'error',
    sessionId: '',
    tabId: null,
    sessionName: 'AI Space',
    projectName: 'System',
    previousStatus: 'idle',
    status: 'idle',
    title: down ? 'AI Space server is not answering' : 'System needs attention',
    message: down
      ? state.detail
      : critical.map((issue) => `${issue.label}: ${issue.summary}. ${issue.advice ?? ''}`.trim()).join(' '),
    createdAt: new Date(now).toISOString(),
    read: false,
    toastVisible: true,
  };
}

export function createTodoNotification(
  notice: TodoNotice,
  options: { id?: string; now?: number } = {}
): AppNotification {
  const now = options.now ?? Date.now();
  return {
    id: options.id ?? `todo-${notice.todoId}-${now}-${++notificationSequence}`,
    type: 'todo',
    todoId: notice.todoId,
    severity: notice.outcome === 'failed' ? 'error' : notice.outcome === 'reminded' ? 'warning' : 'info',
    sessionId: notice.sessionId ?? '',
    tabId: null,
    sessionName: notice.title,
    projectName: 'To-do',
    previousStatus: 'idle',
    status: 'idle',
    title: `To-do: ${notice.title}`,
    message: notice.message,
    createdAt: new Date(now).toISOString(),
    read: false,
    toastVisible: true,
  };
}

/** Agent graph changes from the same session within this window share one notification. */
export const AGENT_GRAPH_MERGE_MS = 60_000;

/** An agent changed the map: created a worker, forked, linked, wrote a document… */
export function createAgentGraphNotification(
  event: GraphEvent,
  tabs: readonly Tab[],
  options: { now?: number } = {}
): AppNotification {
  const now = options.now ?? Date.now();
  const projectName = tabs.find((tab) => tab.id === event.tab_id)?.name ?? 'Unassigned project';
  return {
    id: `agent-graph-${event.id}`,
    type: 'agent-graph',
    actorSessionId: event.actor_session_id,
    eventCount: 1,
    severity: 'info',
    sessionId: event.target_id ?? event.actor_session_id,
    tabId: event.tab_id,
    sessionName: event.target_name ?? event.actor_name,
    projectName,
    previousStatus: 'idle',
    status: 'idle',
    title: `${event.actor_name} changed the map`,
    message: `${event.actor_name} ${event.summary}.`,
    createdAt: new Date(now).toISOString(),
    read: false,
    toastVisible: true,
  };
}

/**
 * Add an agent graph notification, folding it into the newest unread one from
 * the same agent when that one is less than a minute old. A worker that makes
 * five nodes in a row shows one notification, not five toasts.
 */
export function enqueueAgentGraphNotification(
  current: readonly AppNotification[],
  notification: AppNotification,
  now = Date.now()
): AppNotification[] {
  const index = current.findIndex((item) =>
    item.type === 'agent-graph' && !item.read && item.actorSessionId === notification.actorSessionId &&
    now - Date.parse(item.createdAt) < AGENT_GRAPH_MERGE_MS);
  if (index === -1) return enqueueBoundedNotification(current, notification);
  const previous = current[index];
  const count = (previous.eventCount ?? 1) + 1;
  const lines = previous.message.split('\n').filter(Boolean);
  const nextLine = notification.message;
  const shown = [...lines.filter((line) => !line.startsWith('…')).slice(-2), nextLine];
  if (count > shown.length) shown.unshift(`…${count - shown.length} earlier`);
  const merged: AppNotification = {
    ...notification,
    id: previous.id,
    eventCount: count,
    title: `${notification.title} (${count} changes)`,
    message: shown.join('\n'),
  };
  const rest = current.filter((_, i) => i !== index);
  return enqueueBoundedNotification(rest, merged);
}
