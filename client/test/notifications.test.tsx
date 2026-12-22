import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotificationToastRegion } from '../src/components/panels/NotificationCenter';
import {
  MAX_NOTIFICATIONS,
  MAX_VISIBLE_TOASTS,
  SessionStatusObserver,
  createSessionStatusNotification,
  createAgentGraphNotification,
  createSystemNotification,
  enqueueAgentGraphNotification,
  enqueueBoundedNotification,
  meetsNotificationLevel,
  readNotificationLevel,
  reconcileSessionStatusSnapshot,
  type AppNotification,
} from '../src/lib/state/notifications';
import { useStore } from '../src/lib/state/store';
import type { Session, Tab } from '../src/types';
import {
  handleWebSocketMessage,
  reconnectDelayForAttempt,
} from '../src/hooks/useWebSocket';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const project: Tab = {
  id: 'project-1',
  name: 'Payments',
  position: 1,
  is_general: 0,
  context: null,
  copilot_project_id: null,
  copilot_project_path: null,
  agent_pool_mode: 'selected',
  session_count: 1,
  container_count: 0,
  agent_ids: [],
  skill_ids: [],
  repo_ids: [],
  created_at: '2026-09-13T09:00:00.000Z',
};

const session = (status: Session['status']): Session => ({
  id: 'session-1',
  name: 'API worker',
  status,
  shell: '/bin/zsh',
  copilot_session_id: null,
  copilot_workspace_id: null,
  copilot_app_managed: 0,
  terminal_window_id: 42,
  container_id: null,
  tab_id: project.id,
  branch: null,
  branch_source: null,
  branch_repository: null,
  branch_repo_path: null,
  position_x: 0,
  position_y: 0,
  created_at: '2026-09-13T09:00:00.000Z',
  updated_at: '2026-09-13T09:00:00.000Z',
  agents: [],
});

const observer = new SessionStatusObserver();
check(
  'updates before the initial snapshot only establish a baseline',
  observer.observeUpdated(session('idle')) === null
);

observer.reset([{ id: 'session-1', status: 'idle' }]);
check(
  'initial hydration snapshot does not create a transition',
  observer.observeUpdated(session('idle')) === null
);
check(
  'unchanged heartbeat or metadata updates do not create a transition',
  observer.observeUpdated({ ...session('idle'), updated_at: '2026-09-13T09:01:00.000Z' }) === null
);

const runningTransition = observer.observeUpdated(session('running'));
check(
  'a live status change creates one transition',
  runningTransition?.previousStatus === 'idle' && runningTransition.status === 'running'
);
check(
  'a repeated live status is deduplicated',
  observer.observeUpdated(session('running')) === null
);

const runningNotification = createSessionStatusNotification(
  runningTransition!,
  [project],
  { id: 'notice-running', now: Date.parse('2026-09-13T10:00:00.000Z') }
);
check(
  'notification identifies the session and project',
  runningNotification.message.includes('API worker') &&
    runningNotification.message.includes('Payments')
);
check('running uses informational severity', runningNotification.severity === 'info');

const waitingTransition = observer.observeUpdated(session('waiting'));
const waitingNotification = createSessionStatusNotification(
  waitingTransition!,
  [project],
  { id: 'notice-waiting', now: Date.parse('2026-09-13T10:01:00.000Z') }
);
check('waiting for input uses warning severity', waitingNotification.severity === 'warning');

observer.reset([{ id: 'session-1', status: 'waiting' }]);
check(
  'a reconnect snapshot replaces stale state without replaying it',
  observer.observeUpdated(session('waiting')) === null
);
check(
  'reconnect retries back off and remain bounded',
  reconnectDelayForAttempt(0) === 1000 &&
    reconnectDelayForAttempt(3) === 8000 &&
    reconnectDelayForAttempt(20) === 10_000
);
const idleTransition = observer.observeUpdated(session('idle'));
const idleNotification = createSessionStatusNotification(
  idleTransition!,
  [project],
  { id: 'notice-idle', now: Date.parse('2026-09-13T10:02:00.000Z') }
);
check('a post-reconnect transition is still observed', idleTransition?.previousStatus === 'waiting');
check('idle uses success severity', idleNotification.severity === 'success');

const discovered = new SessionStatusObserver();
discovered.reset([]);
discovered.seedUnknown([{ id: 'session-1', status: 'idle' }]);
check(
  'structural hydration seeds new sessions without notifying',
  discovered.observeUpdated(session('running'))?.previousStatus === 'idle'
);

const reconciled = reconcileSessionStatusSnapshot(
  [session('running')],
  [{ id: 'session-1', status: 'idle' }]
);
check(
  'reconnect snapshots silently refresh displayed session status',
  reconciled[0].status === 'idle'
);

useStore.setState({
  sessions: [session('idle')],
  tabs: [project],
  notifications: [],
  notificationCenterOpen: false,
  statusNotificationsEnabled: false,
});
handleWebSocketMessage({
  type: 'sessions:status-snapshot',
  sessions: [{ id: 'session-1', status: 'idle' }],
});
handleWebSocketMessage({ type: 'session:updated', session: session('running') });
check(
  'live messages during initial hydration do not notify',
  useStore.getState().notifications.length === 0
);
useStore.getState().enableStatusNotifications();
handleWebSocketMessage({ type: 'session:updated', session: session('waiting') });
handleWebSocketMessage({
  type: 'session:updated',
  session: { ...session('waiting'), updated_at: '2026-09-13T10:03:00.000Z' },
});
check(
  'the WebSocket pipeline emits one notification per real status transition',
  useStore.getState().notifications.length === 1 &&
    useStore.getState().notifications[0].status === 'waiting'
);
handleWebSocketMessage({
  type: 'sessions:status-snapshot',
  sessions: [{ id: 'session-1', status: 'idle' }],
});
check(
  'reconnect reconciliation updates status without adding a notification',
  useStore.getState().sessions[0].status === 'idle' &&
    useStore.getState().notifications.length === 1
);

let queue: AppNotification[] = [];
for (let index = 0; index < MAX_NOTIFICATIONS + 5; index++) {
  queue = enqueueBoundedNotification(queue, {
    ...runningNotification,
    id: `notice-${index}`,
    createdAt: new Date(Date.parse('2026-09-13T10:00:00.000Z') + index).toISOString(),
  });
}
check('notification history is bounded', queue.length === MAX_NOTIFICATIONS);
check(
  'visible toast queue is bounded',
  queue.filter((notification) => notification.toastVisible).length === MAX_VISIBLE_TOASTS
);

const markup = renderToStaticMarkup(
  <NotificationToastRegion
    notifications={[runningNotification]}
    sessionIds={new Set(['session-1'])}
    onOpen={() => {}}
    onDismiss={() => {}}
  />
);
check(
  'toast announcements use an accessible live region',
  markup.includes('aria-live="polite"') && markup.includes('role="status"')
);
check(
  'notifications expose dismiss and focus actions',
  markup.includes('Dismiss session running notification for API worker') &&
    markup.includes('Open session API worker in Payments')
);
check(
  'toast cards stay opaque over the canvas instead of a see-through tint',
  markup.includes('bg-canvas-surface')
);
check(
  'severity colour is layered as a tint that cannot make the card translucent',
  markup.includes('bg-blue-500/15') && markup.includes('pointer-events-none absolute inset-0')
);

useStore.setState({
  sessions: [session('running')],
  tabs: [project],
  notifications: [runningNotification],
  notificationCenterOpen: false,
});
useStore.getState().dismissToast(runningNotification.id);
check(
  'toasts are dismissible without deleting notification history',
  useStore.getState().notifications[0]?.toastVisible === false
);
useStore.getState().setNotificationCenterOpen(true);
check(
  'opening the notification center marks entries read',
  useStore.getState().notifications[0]?.read === true
);
useStore.getState().dismissNotification(runningNotification.id);
check('notification center entries are dismissible', useStore.getState().notifications.length === 0);

const systemNotification = createSystemNotification({
  level: 'critical',
  detail: '',
  issues: [
    { level: 'critical', label: 'Disk', summary: '3 GB free', advice: 'Free disk space.' },
    { level: 'warning', label: 'Database', summary: '1.2 GB' },
  ],
}, { id: 'system-1', now: 1 });
check(
  'red system notification names only the critical problems',
  systemNotification.type === 'system' && systemNotification.severity === 'error' &&
    systemNotification.message.includes('Disk: 3 GB free') && !systemNotification.message.includes('Database')
);
const systemMarkup = renderToStaticMarkup(
  <NotificationToastRegion notifications={[systemNotification]} sessionIds={new Set()} onOpen={() => {}} onDismiss={() => {}} />
);
check('system notification offers to open the system dashboard', systemMarkup.includes('Open the system dashboard'));


const graphEvent = (id: string, summary: string, actor = 'lead') => ({
  id, tab_id: null, actor_session_id: actor, actor_name: actor === 'lead' ? 'Lead' : 'Other',
  action: 'create_session', target_id: `t-${id}`, target_name: `T${id}`, summary, created_at: '',
});
let graphList: AppNotification[] = [];
['1', '2', '3', '4'].forEach((id, i) => {
  graphList = enqueueAgentGraphNotification(
    graphList,
    createAgentGraphNotification(graphEvent(id, `created worker "W${id}"`), [], { now: 1000 + i }),
    1000 + i
  );
});
check('agent graph changes from one agent within a minute fold into one notification', graphList.length === 1, JSON.stringify(graphList.map((n) => n.title)));
check(
  'folded notification counts the changes and shows the newest lines',
  graphList[0].title === 'Lead changed the map (4 changes)' &&
    graphList[0].message === '…1 earlier\nLead created worker "W2".\nLead created worker "W3".\nLead created worker "W4".',
  graphList[0].message
);
graphList = enqueueAgentGraphNotification(
  graphList, createAgentGraphNotification(graphEvent('5', 'forked itself', 'other'), [], { now: 1010 }), 1010
);
graphList = enqueueAgentGraphNotification(
  graphList, createAgentGraphNotification(graphEvent('6', 'created container'), [], { now: 1000 + 61_000 }), 1000 + 61_000
);
check('other agents and changes after a minute get their own notification', graphList.length === 3);

// Notification level: a level shows itself and everything above it.
check(
  'warning level keeps warnings and errors only',
  ['info', 'success', 'warning', 'error'].map((severity) => meetsNotificationLevel(severity as AppNotification['severity'], 'warning')).join() ===
    'false,false,true,true'
);
check(
  'saved level is read back; anything unknown means everything',
  readNotificationLevel({ getItem: () => 'error' }) === 'error' && readNotificationLevel({ getItem: () => 'loud' }) === 'info' &&
    readNotificationLevel(null) === 'info'
);
const at = (severity: AppNotification['severity'], id: string): AppNotification => ({ ...runningNotification, id, severity });
useStore.setState({ notifications: [at('info', 'old-info'), at('error', 'old-error')], notificationLevel: 'info' });
useStore.getState().setNotificationLevel('warning');
check('raising the level drops shown notifications below it', useStore.getState().notifications.map((n) => n.id).join() === 'old-error');
useStore.getState().enqueueNotification(at('success', 'new-success'));
useStore.getState().enqueueNotification(at('warning', 'new-warning'));
check(
  'new notifications below the level are not added',
  useStore.getState().notifications.map((n) => n.id).join() === 'new-warning,old-error'
);
useStore.getState().setNotificationLevel('info');
useStore.getState().enqueueNotification(at('info', 'new-info'));
check('everything level shows info again', useStore.getState().notifications[0]?.id === 'new-info');

console.log(`\n${total - failed}/${total} notification checks passed`);
process.exit(failed === 0 ? 0 : 1);
