import React, { useEffect } from 'react';
import {
  Activity, Bell, BellOff, CheckCircle2, CircleAlert, ExternalLink, Trash2, X,
} from 'lucide-react';
import {
  MAX_VISIBLE_TOASTS, NOTIFICATION_LEVEL_LABELS, NOTIFICATION_LEVELS,
  type AppNotification, type NotificationSeverity,
} from '../../lib/state/notifications';
import { useStore } from '../../lib/state/store';
import IconButton from '../common/IconButton';
import { setSessionNotificationsMuted } from '../../lib/api/api';

/** Cards sit over the canvas, so the severity colour is a tint layered on an opaque surface. */
const severityStyles: Record<
  AppNotification['severity'],
  { border: string; tint: string; accent: string }
> = {
  info: { border: 'border-blue-400/70', tint: 'bg-blue-500/15', accent: 'text-blue-200' },
  success: { border: 'border-green-400/70', tint: 'bg-green-500/15', accent: 'text-green-200' },
  warning: { border: 'border-amber-400/70', tint: 'bg-amber-500/15', accent: 'text-amber-200' },
  error: { border: 'border-red-400/70', tint: 'bg-red-500/15', accent: 'text-red-200' },
};

function SeverityIcon({ severity }: { severity: AppNotification['severity'] }) {
  if (severity === 'success') return <CheckCircle2 size={16} aria-hidden="true" />;
  if (severity === 'warning' || severity === 'error') {
    return <CircleAlert size={16} aria-hidden="true" />;
  }
  return <Activity size={16} aria-hidden="true" />;
}

export function NotificationCard({
  notification,
  compact = false,
  sessionExists,
  onOpen,
  onDismiss,
  onMute,
}: {
  notification: AppNotification;
  compact?: boolean;
  sessionExists: boolean;
  onOpen: () => void;
  onDismiss: () => void;
  onMute?: () => void;
}) {
  const style = severityStyles[notification.severity];
  return (
    <article
      role={compact ? 'status' : undefined}
      aria-atomic={compact ? 'true' : undefined}
      className={`relative overflow-hidden rounded-lg border bg-canvas-surface p-3 shadow-2xl ${style.border} ${
        compact ? 'w-[min(360px,calc(100vw-1rem))]' : ''
      }`}
    >
      <span className={`pointer-events-none absolute inset-0 ${style.tint}`} aria-hidden="true" />
      <div className="relative flex items-start gap-2.5">
        <span className={`mt-0.5 shrink-0 ${style.accent}`}>
          <SeverityIcon severity={notification.severity} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-canvas-text">{notification.title}</h3>
            {!notification.read && !compact && (
              <span className="h-1.5 w-1.5 rounded-full bg-canvas-accent" aria-label="Unread" />
            )}
          </div>
          <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-canvas-text">
            {notification.message}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase tracking-wide ${style.accent}`}>
              {notification.severity}
            </span>
            <time
              className="text-[10px] text-canvas-muted"
              dateTime={notification.createdAt}
            >
              {new Date(notification.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
            {onMute && sessionExists && notification.type === 'session-status' && (
              <button
                type="button"
                onClick={onMute}
                className="ml-auto flex items-center gap-1 rounded px-1.5 py-1 text-[10px] font-medium text-canvas-text hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-canvas-accent"
                aria-label={`Mute status notifications for ${notification.sessionName}`}
                title="Stop status-change notifications for this session. Unmute from the bell on its card."
              >
                <BellOff size={11} aria-hidden="true" />
                Mute
              </button>
            )}
            {(sessionExists || notification.type === 'scheduled-agent' || notification.type === 'todo' || notification.type === 'system') && (
              <button
                type="button"
                onClick={onOpen}
                className={`${onMute && sessionExists && notification.type === 'session-status' ? '' : 'ml-auto '}flex items-center gap-1 rounded px-1.5 py-1 text-[10px] font-medium text-canvas-text hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-canvas-accent`}
                aria-label={notification.type === 'scheduled-agent'
                  ? `Open run of ${notification.sessionName}`
                  : notification.type === 'system'
                    ? 'Open the system dashboard'
                  : notification.type === 'todo'
                    ? `Open to-do ${notification.sessionName}`
                    : `Open session ${notification.sessionName} in ${notification.projectName}`}
              >
                <ExternalLink size={11} aria-hidden="true" />
                {notification.type === 'scheduled-agent' ? 'Open run' : notification.type === 'system' ? 'Open system' : notification.type === 'todo' ? 'Open to-do' : 'Open session'}
              </button>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded p-1 text-canvas-muted hover:bg-white/10 hover:text-canvas-text focus:outline-none focus:ring-2 focus:ring-canvas-accent"
          aria-label={`Dismiss ${notification.title.toLowerCase()} notification for ${notification.sessionName}`}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}

export function NotificationToastRegion({
  notifications,
  sessionIds,
  onOpen,
  onDismiss,
  onMute,
}: {
  notifications: readonly AppNotification[];
  sessionIds: ReadonlySet<string>;
  onOpen: (notification: AppNotification) => void;
  onDismiss: (notification: AppNotification) => void;
  onMute?: (notification: AppNotification) => void;
}) {
  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-sm:bottom-2 max-sm:right-2"
      aria-live="polite"
      aria-relevant="additions text"
      aria-label="Application notifications"
    >
      {notifications.map((notification) => (
        <div key={notification.id} className="pointer-events-auto">
          <NotificationCard
            notification={notification}
            compact
            sessionExists={sessionIds.has(notification.sessionId) || (!!notification.actorSessionId && sessionIds.has(notification.actorSessionId))}
            onOpen={() => onOpen(notification)}
            onDismiss={() => onDismiss(notification)}
            onMute={onMute ? () => onMute(notification) : undefined}
          />
        </div>
      ))}
    </div>
  );
}

export default function NotificationCenter() {
  const notifications = useStore((state) => state.notifications);
  const sessions = useStore((state) => state.sessions);
  const open = useStore((state) => state.notificationCenterOpen);
  const setOpen = useStore((state) => state.setNotificationCenterOpen);
  const clearNotifications = useStore((state) => state.clearNotifications);
  const level = useStore((state) => state.notificationLevel);
  const setLevel = useStore((state) => state.setNotificationLevel);
  const dismissToast = useStore((state) => state.dismissToast);
  const unread = notifications.filter((notification) => !notification.read).length;
  const toasts = notifications
    .filter((notification) => notification.toastVisible)
    .slice(0, MAX_VISIBLE_TOASTS);
  const sessionIds = new Set(sessions.map((session) => session.id));

  const openSession = (notification: AppNotification) => {
    const state = useStore.getState();
    if (notification.type === 'scheduled-agent') {
      state.dismissToast(notification.id);
      state.openScheduledSpace(notification.scheduledRunId ?? null);
      return;
    }
    if (notification.type === 'system') {
      state.dismissToast(notification.id);
      state.setNotificationCenterOpen(false);
      state.setSystemDashboardOpen(true);
      return;
    }
    if (notification.type === 'todo') {
      state.dismissToast(notification.id);
      const target = state.sessions.find((item) => item.id === notification.sessionId);
      if (target) {
        if (target.tab_id) state.setActiveTab(target.tab_id);
        state.focusSession(target.id);
      }
      state.openTodos(notification.todoId ?? null);
      return;
    }
    const session = state.sessions.find((item) => item.id === notification.sessionId) ??
      (notification.type === 'agent-graph'
        ? state.sessions.find((item) => item.id === notification.actorSessionId)
        : undefined);
    if (!session) return;
    if (session.tab_id) state.setActiveTab(session.tab_id);
    state.focusSession(session.id);
    state.dismissToast(notification.id);
    state.setNotificationCenterOpen(false);
  };

  const muteSession = async (notification: AppNotification) => {
    try {
      useStore.getState().updateSession(await setSessionNotificationsMuted(notification.sessionId, true));
      const state = useStore.getState();
      // Drop the toasts already showing for this session; the history stays
      state.notifications
        .filter((item) => item.toastVisible && item.type === 'session-status' && item.sessionId === notification.sessionId)
        .forEach((item) => state.dismissToast(item.id));
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Could not mute this session');
    }
  };

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [open, setOpen]);

  useEffect(() => {
    const timers = toasts.map((notification) => {
      const elapsed = Date.now() - new Date(notification.createdAt).getTime();
      return window.setTimeout(
        () => dismissToast(notification.id),
        Math.max(0, 8000 - elapsed)
      );
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [dismissToast, toasts.map((notification) => notification.id).join('|')]);

  return (
    <>
      <div className="relative">
        <IconButton
          onClick={() => setOpen(!open)}
          className={`relative rounded-lg border p-2 transition-colors ${
            open
              ? 'border-canvas-accent bg-canvas-accent/15 text-canvas-text'
              : 'border-canvas-border text-canvas-muted hover:border-canvas-accent hover:text-canvas-text'
          }`}
          tooltip={unread > 0 ? `${unread} unread notification${unread === 1 ? '' : 's'}` : 'Notifications'}
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
          aria-expanded={open}
          aria-controls="notification-center-panel"
        >
          <Bell size={15} aria-hidden="true" />
          {unread > 0 && (
            <span
              className="absolute -right-1.5 -top-1.5 min-w-4 rounded-full bg-red-500 px-1 text-center text-[9px] font-bold leading-4 text-white"
              aria-hidden="true"
            >
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </IconButton>

        {open && (
          <section
            id="notification-center-panel"
            aria-label="Notification center"
            className="absolute right-0 top-full z-50 mt-2 flex max-h-[min(28rem,calc(100dvh-4rem))] w-[390px] flex-col max-sm:fixed max-sm:inset-x-2 max-sm:top-12 max-sm:w-auto overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl"
          >
            <header className="flex items-center gap-2 border-b border-canvas-border px-3 py-2.5">
              <Bell size={15} className="text-canvas-accent" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-canvas-text">Notifications</h2>
              <span className="text-[10px] text-canvas-muted">
                {notifications.length}
              </span>
              <label className="ml-auto flex items-center gap-1 text-[10px] text-canvas-muted">
                Show
                <select
                  value={level}
                  onChange={(event) => setLevel(event.target.value as NotificationSeverity)}
                  aria-label="Notification level"
                  title="Show this level and everything above it: info, success, warning, error"
                  className="rounded border border-canvas-border bg-canvas-bg px-1 py-0.5 text-[10px] text-canvas-text focus:outline-none focus:ring-2 focus:ring-canvas-accent"
                >
                  {NOTIFICATION_LEVELS.map((item) => (
                    <option key={item} value={item}>{NOTIFICATION_LEVEL_LABELS[item]}</option>
                  ))}
                </select>
              </label>
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={clearNotifications}
                  className="flex items-center gap-1 rounded px-2 py-1 text-[10px] text-canvas-muted hover:bg-canvas-border hover:text-canvas-text focus:outline-none focus:ring-2 focus:ring-canvas-accent"
                >
                  <Trash2 size={11} aria-hidden="true" />
                  Clear all
                </button>
              )}
            </header>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
              {notifications.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-canvas-muted">
                  {level === 'info'
                    ? 'Session updates and errors will appear here.'
                    : `Showing ${NOTIFICATION_LEVEL_LABELS[level].toLowerCase()}. Change “Show” to see more.`}
                </p>
              ) : (
                notifications.map((notification) => (
                  <NotificationCard
                    key={notification.id}
                    notification={notification}
                    sessionExists={sessionIds.has(notification.sessionId) || (!!notification.actorSessionId && sessionIds.has(notification.actorSessionId))}
                    onOpen={() => openSession(notification)}
                    onDismiss={() => useStore.getState().dismissNotification(notification.id)}
                    onMute={() => muteSession(notification)}
                  />
                ))
              )}
            </div>
          </section>
        )}
      </div>

      <NotificationToastRegion
        notifications={toasts}
        sessionIds={sessionIds}
        onOpen={openSession}
        onDismiss={(notification) => dismissToast(notification.id)}
        onMute={muteSession}
      />
    </>
  );
}
