import type { MessageChannel, MessagingState, SessionMessage, SessionMessageStatus } from '../../types';

/** Used when the server has not given a team a color yet. */
export const DEFAULT_TEAM_COLOR = '#c084fc';

export interface TeamFlag {
  hubId: string;
  name: string;
  color: string;
  role: string;
  lead: boolean;
  /** The team has ended or this member was stopped; the flag is shown faded. */
  inactive: boolean;
}

/**
 * Mixes a team color into another color (the dark card surface by default), so
 * team tabs get a solid tint that reads well on the canvas. `amount` is the share of the team color.
 */
export function mixColor(color: string, amount: number, base = '#161b22'): string {
  const rgb = (hex: string) => {
    const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? '8b949e';
    return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
  };
  const [a, b] = [rgb(color), rgb(base)];
  return `#${a.map((c, i) => Math.round(c * amount + b[i] * (1 - amount)).toString(16).padStart(2, '0')).join('')}`;
}

/** One flag per agent team the session belongs to, oldest team first. */
export function teamFlagsFor(messaging: MessagingState | null, sessionId: string): TeamFlag[] {
  return (messaging?.hubs ?? [])
    .filter((hub) => hub.is_team)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .flatMap((hub) => {
      const member = hub.members.find((m) => m.session_id === sessionId);
      return member ? [{
        hubId: hub.id, name: hub.name, color: hub.color ?? DEFAULT_TEAM_COLOR, role: member.role,
        lead: hub.lead_session_id === sessionId, inactive: hub.status === 'closed' || member.state === 'stopped',
      }] : [];
    });
}

/** Messages that still need something to happen before the receiver has seen them. */
export const PENDING_STATUSES: ReadonlySet<SessionMessageStatus> = new Set(['queued', 'held', 'failed']);

export interface SessionMailbox {
  /** Queued, held or failed messages addressed to the session. */
  pending: number;
  held: number;
  failed: number;
  /** A background wake is reading this session's messages right now. */
  delivering: boolean;
  /** Why queued messages are not being delivered, if they are stuck. */
  waitingReason: string | null;
  /** The session's terminal runs a listener, so it hears new messages right away. */
  listening: boolean;
}

export const STATUS_LABELS: Record<SessionMessageStatus, string> = {
  queued: 'Waiting',
  held: 'Held',
  delivered: 'Delivered',
  read: 'Read',
  answered: 'Answered',
  failed: 'Failed',
};

export function mailboxFor(messaging: MessagingState | null, sessionId: string): SessionMailbox {
  const mailbox: SessionMailbox = { pending: 0, held: 0, failed: 0, delivering: false, waitingReason: null, listening: false };
  if (!messaging) return mailbox;
  for (const message of messaging.messages) {
    if (message.to_session_id !== sessionId || !PENDING_STATUSES.has(message.status)) continue;
    mailbox.pending++;
    if (message.status === 'held') mailbox.held++;
    if (message.status === 'failed') mailbox.failed++;
  }
  mailbox.delivering = messaging.deliveries.some((d) => d.session_id === sessionId && d.status === 'running' && d.kind !== 'chat');
  mailbox.waitingReason = messaging.waiting[sessionId] ?? null;
  mailbox.listening = messaging.listening?.includes(sessionId) ?? false;
  return mailbox;
}

export function hasMessaging(messaging: MessagingState | null, sessionId: string): boolean {
  if (!messaging) return false;
  return messaging.channels.some((c) => c.source_session_id === sessionId || c.target_session_id === sessionId) ||
    messaging.messages.some((m) => m.to_session_id === sessionId || m.from_session_id === sessionId);
}

/** Pending messages travelling along a connection, in either direction. */
export function channelPending(messaging: MessagingState | null, channel: MessageChannel): number {
  if (!messaging) return 0;
  return messaging.messages.filter((m) => m.channel_id === channel.id && PENDING_STATUSES.has(m.status)).length;
}

export function channelsForTab(messaging: MessagingState | null, tabId: string | null, sessionIds: ReadonlySet<string>): MessageChannel[] {
  if (!messaging) return [];
  return messaging.channels.filter((c) =>
    (c.tab_id === tabId || c.tab_id === null) &&
    sessionIds.has(c.source_session_id) && sessionIds.has(c.target_session_id));
}

/** Messages the sessions sent to the user that the user has not opened yet. */
/** Ids of new messages to the user from sessions in this project. */
export function unreadIdsForUser(messaging: MessagingState | null, sessionIds: ReadonlySet<string>): string[] {
  if (!messaging) return [];
  return messaging.messages.filter((m) =>
    m.to_session_id === null && m.status === 'delivered' &&
    (m.from_session_id === null || sessionIds.has(m.from_session_id))).map((m) => m.id);
}

export function unreadForUser(messaging: MessagingState | null, sessionIds: ReadonlySet<string>): number {
  return unreadIdsForUser(messaging, sessionIds).length;
}

/** Newest first; limited to the open project, and to one session when given. */
export function visibleMessages(
  messaging: MessagingState | null,
  sessionIds: ReadonlySet<string>,
  sessionId: string | null
): SessionMessage[] {
  if (!messaging) return [];
  const inTab = (id: string | null) => id === null || sessionIds.has(id);
  return messaging.messages
    .filter((m) => inTab(m.from_session_id) && inTab(m.to_session_id) &&
      (m.from_session_id !== null || m.to_session_id !== null))
    .filter((m) => !sessionId || m.from_session_id === sessionId || m.to_session_id === sessionId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
}

export function canEditMessage(message: SessionMessage): boolean {
  return message.to_session_id !== null && PENDING_STATUSES.has(message.status);
}

export function canRetryMessage(message: SessionMessage): boolean {
  return message.to_session_id !== null && (message.status === 'failed' || message.status === 'held');
}
