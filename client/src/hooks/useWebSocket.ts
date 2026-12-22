import { useEffect, useCallback } from 'react';
import { useStore } from '../lib/state/store';
import {
  fetchAgentFlows,
  fetchAgents,
  fetchContainers,
  fetchContextLinks,
  fetchCustomDefinitions,
  fetchGraphEvents,
  fetchMemory,
  fetchInjectors,
  fetchPluginLibrary,
  fetchProjectTemplates,
  fetchRealtimeSnapshot,
  fetchRepos,
  fetchSessions,
  fetchSkills,
  fetchTabFolders,
  fetchTabs,
} from '../lib/api/api';
import type {
  Agent, AgentFlow, Container, ContextLink, CustomDefinitionTemplate,
  Injector, MemoryEntry, PluginSource, ProjectTemplate, RealtimeState, Repo, Session, Skill, Tab, TabFolder,
  WsMessage,
} from '../types';
import {
  createAgentGraphNotification,
  createScheduledAgentNotification,
  createSessionStatusNotification,
  createTodoNotification,
  SessionStatusObserver,
} from '../lib/state/notifications';
import { LatestRefreshQueue, RealtimeRevisionGate } from '../lib/api/realtime';
import {
  realtimeWebSocketProtocols,
  resetLocalCapability,
} from '../lib/api/localSecurity';

let globalWs: WebSocket | null = null;
let connecting = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let snapshotFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let snapshotRequestSent = false;
let snapshotLoadGeneration = 0;
let snapshotLoadController: AbortController | null = null;
const statusObserver = new SessionStatusObserver();
const revisionGate = new RealtimeRevisionGate();

type RefreshKey =
  | 'sessions'
  | 'agents'
  | 'context-links'
  | 'containers'
  | 'tabs'
  | 'tab-folders'
  | 'skills'
  | 'plugins'
  | 'injectors'
  | 'repos'
  | 'flows'
  | 'custom-definitions'
  | 'project-templates'
  | `memory:${string}`;

type RefreshValue =
  | Session[]
  | Agent[]
  | ContextLink[]
  | Container[]
  | Tab[]
  | TabFolder[]
  | Skill[]
  | PluginSource[]
  | Injector[]
  | Repo[]
  | AgentFlow[]
  | CustomDefinitionTemplate[]
  | ProjectTemplate[]
  | MemoryEntry[];

const refreshQueue = new LatestRefreshQueue<RefreshKey, RefreshValue>(
  async (key, signal) => {
    if (key === 'sessions') return fetchSessions(signal);
    if (key === 'agents') return fetchAgents(signal);
    if (key === 'context-links') return fetchContextLinks(signal);
    if (key === 'containers') return fetchContainers(signal);
    if (key === 'tabs') return fetchTabs(signal);
    if (key === 'tab-folders') return fetchTabFolders(signal);
    if (key === 'skills') return fetchSkills(signal);
    if (key === 'plugins') return fetchPluginLibrary(signal);
    if (key === 'injectors') return fetchInjectors(signal);
    if (key === 'repos') return fetchRepos(signal);
    if (key === 'flows') return fetchAgentFlows(undefined, signal);
    if (key === 'custom-definitions') return fetchCustomDefinitions(signal);
    if (key === 'project-templates') return fetchProjectTemplates(signal);
    return fetchMemory(key.slice('memory:'.length), signal);
  },
  (key, value) => {
    const state = useStore.getState();
    if (key === 'sessions') state.setSessions(value as Session[]);
    else if (key === 'agents') state.setAgents(value as Agent[]);
    else if (key === 'context-links') state.setContextLinks(value as ContextLink[]);
    else if (key === 'containers') state.setContainers(value as Container[]);
    else if (key === 'tabs') state.setTabs(value as Tab[]);
    else if (key === 'tab-folders') state.setTabFolders(value as TabFolder[]);
    else if (key === 'skills') state.setSkills(value as Skill[]);
    else if (key === 'plugins') state.setPluginLibrary(value as PluginSource[]);
    else if (key === 'injectors') state.setInjectorLibrary(value as Injector[]);
    else if (key === 'repos') state.setRepos(value as Repo[]);
    else if (key === 'flows') state.setFlows(value as AgentFlow[]);
    else if (key === 'custom-definitions') {
      state.setCustomDefinitions(value as CustomDefinitionTemplate[]);
    } else if (key === 'project-templates') {
      state.setProjectTemplates(value as ProjectTemplate[]);
    } else {
      state.setMemory(key.slice('memory:'.length), value as MemoryEntry[]);
    }
  },
  (key, error) => {
    if ((error as { name?: string })?.name !== 'AbortError') {
      console.error(`[websocket] Could not refresh ${key}:`, error);
    }
  }
);

export function requestTabsRefresh(): void {
  refreshQueue.schedule('tabs');
  refreshQueue.schedule('tab-folders');
}

export function requestPluginLibraryRefresh(): void {
  refreshQueue.schedule('plugins');
}

export function requestInjectorLibraryRefresh(): void {
  refreshQueue.schedule('injectors');
}

export function requestMemoryRefresh(containerId: string): void {
  refreshQueue.schedule(`memory:${containerId}`);
}

export function reconnectDelayForAttempt(attempt: number): number {
  return Math.min(10_000, 1000 * 2 ** Math.max(0, attempt));
}

function clearSnapshotFallback(): void {
  if (snapshotFallbackTimer === null) return;
  window.clearTimeout(snapshotFallbackTimer);
  snapshotFallbackTimer = null;
}

function cancelSnapshotLoad(): void {
  snapshotLoadGeneration += 1;
  snapshotLoadController?.abort();
  snapshotLoadController = null;
}

function applyRealtimeSnapshot(
  message: Extract<WsMessage, { type: 'state:snapshot' }>
): void {
  const decision = revisionGate.acceptSnapshot(message);
  if (decision === 'resync') {
    snapshotRequestSent = false;
    requestSnapshot();
    return;
  }
  if (decision !== 'apply') return;
  cancelSnapshotLoad();
  snapshotRequestSent = false;
  clearSnapshotFallback();
  refreshQueue.invalidateAll();
  statusObserver.reset(message.state.sessions);
  const state = useStore.getState();
  state.applyRealtimeSnapshot(message.state);
  state.markRealtimeConnected();
  state.enableStatusNotifications();
  // Folders aren't in the snapshot; reload them on every (re)connect.
  refreshQueue.schedule('tab-folders');
  void fetchGraphEvents()
    .then((events) => useStore.getState().setGraphEvents(events))
    .catch(() => {});
}

async function fetchSnapshotFallback(): Promise<void> {
  cancelSnapshotLoad();
  const generation = snapshotLoadGeneration;
  const controller = new AbortController();
  snapshotLoadController = controller;
  try {
    const snapshot = await fetchRealtimeSnapshot(controller.signal);
    if (generation !== snapshotLoadGeneration) return;
    applyRealtimeSnapshot(snapshot);
  } catch (error) {
    if ((error as { name?: string })?.name !== 'AbortError') {
      console.error('[websocket] Could not load authoritative state snapshot:', error);
    }
  } finally {
    if (snapshotLoadController === controller) snapshotLoadController = null;
  }
}

function armSnapshotFallback(): void {
  clearSnapshotFallback();
  snapshotFallbackTimer = window.setTimeout(() => {
    snapshotFallbackTimer = null;
    if (revisionGate.isAwaitingSnapshot()) void fetchSnapshotFallback();
  }, 1500);
}

function requestSnapshot(): void {
  cancelSnapshotLoad();
  revisionGate.requireSnapshot();
  if (
    globalWs &&
    globalWs.readyState === WebSocket.OPEN &&
    !snapshotRequestSent
  ) {
    snapshotRequestSent = true;
    globalWs.send(JSON.stringify({ type: 'state:request' }));
  }
  armSnapshotFallback();
}

function acceptEvent(msg: WsMessage): boolean {
  const decision = revisionGate.acceptEvent(msg);
  if (decision === 'resync') {
    requestSnapshot();
    return false;
  }
  return decision === 'apply';
}

export function handleWebSocketMessage(msg: WsMessage): void {
  if (msg.type === 'state:snapshot') {
    applyRealtimeSnapshot(msg);
    return;
  }

  const state = useStore.getState();

  if (msg.type === 'sessions:status-snapshot') {
    statusObserver.reset(msg.sessions);
    state.reconcileSessionStatuses(msg.sessions);
    return;
  }
  if (!acceptEvent(msg)) return;

  switch (msg.type) {
    case 'session:created':
      refreshQueue.supersede('sessions');
      statusObserver.observeCreated(msg.session);
      state.addSession(msg.session);
      break;
    case 'session:updated': {
      refreshQueue.supersede('sessions');
      const transition = statusObserver.observeUpdated(msg.session);
      state.updateSession(msg.session);
      if (transition && !msg.session.notifications_muted && useStore.getState().statusNotificationsEnabled) {
        const current = useStore.getState();
        current.enqueueNotification(
          createSessionStatusNotification(transition, current.tabs)
        );
      }
      break;
    }
    case 'session:deleted':
      refreshQueue.supersede('sessions');
      statusObserver.forget(msg.id);
      state.removeSession(msg.id);
      break;
    case 'link:created':
    case 'link:updated':
      refreshQueue.supersede('context-links');
      state.addContextLink(msg.link);
      break;
    case 'link:deleted':
      refreshQueue.supersede('context-links');
      state.removeContextLink(msg.id);
      break;
    case 'context-links:changed':
      refreshQueue.schedule('context-links');
      break;
    case 'timeline:changed':
      state.invalidateTimelines(msg.sessionIds);
      break;
    case 'session-context:changed':
      state.invalidateSessionDetails(msg.sessionIds);
      break;
    case 'subagents:updated':
      state.setSubagents(msg.sessionId, msg.summary);
      break;
    case 'flow:updated':
      refreshQueue.supersede('flows');
      state.upsertFlow(msg.flow);
      break;
    case 'flow:run-updated':
      state.invalidateFlowRun(msg.runId);
      break;
    case 'flow:deleted':
      refreshQueue.supersede('flows');
      state.removeFlow(msg.id);
      break;
    case 'container:created':
    case 'container:updated':
      refreshQueue.supersede('containers');
      state.upsertContainer(msg.container);
      break;
    case 'container:deleted':
      refreshQueue.supersede('containers');
      state.removeContainer(msg.id);
      break;
    case 'containers:changed':
      refreshQueue.schedule('containers');
      break;
    case 'memory:updated': {
      const current = useStore.getState();
      refreshQueue.supersede('containers');
      const container = current.containers.find((item) => item.id === msg.containerId);
      if (container && typeof msg.count === 'number') {
        current.upsertContainer({ ...container, memory_count: msg.count });
      }
      if (
        current.activeContainerId === msg.containerId ||
        Object.prototype.hasOwnProperty.call(current.memory, msg.containerId)
      ) {
        refreshQueue.schedule(`memory:${msg.containerId}`);
      }
      break;
    }
    case 'agents:changed':
      refreshQueue.schedule('agents');
      break;
    case 'tabs:changed':
      refreshQueue.schedule('tabs');
      refreshQueue.schedule('tab-folders');
      break;
    case 'repos:changed':
      refreshQueue.schedule('repos');
      break;
    case 'skills:changed':
      refreshQueue.schedule('skills');
      break;
    case 'plugins:changed':
      refreshQueue.schedule('plugins');
      break;
    case 'injectors:changed':
      refreshQueue.schedule('injectors');
      break;
    case 'custom-definitions:changed':
      refreshQueue.schedule('custom-definitions');
      break;
    case 'project-templates:changed':
      refreshQueue.schedule('project-templates');
      break;
    case 'copilot:sync':
      requestSnapshot();
      break;
    case 'scheduled-agents:changed':
      state.bumpScheduled();
      break;
    case 'messaging:updated':
      state.setMessaging(msg.messaging);
      break;
    case 'machines:updated':
      state.receiveMachines(msg.machines);
      break;
    case 'scheduled-agents:notification':
      state.bumpScheduled();
      state.enqueueNotification(createScheduledAgentNotification(msg.notice));
      break;
    case 'releases:changed':
      state.bumpReleases();
      break;
    case 'todos:changed':
      state.bumpTodos();
      break;
    case 'space-log:changed':
      state.bumpSpaceLog(msg.tabId);
      break;
    case 'todos:notification':
      state.bumpTodos();
      state.enqueueNotification(createTodoNotification(msg.notice));
      break;
    case 'graph-event:created':
      state.addGraphEvent(msg.event);
      if (useStore.getState().statusNotificationsEnabled) {
        state.enqueueNotification(createAgentGraphNotification(msg.event, state.tabs));
      }
      break;
    case 'session-skills:changed':
      state.bumpSessionSkills(msg.sessionIds);
      break;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null) return;
  const delay = reconnectDelayForAttempt(reconnectAttempt++);
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

async function connect(): Promise<void> {
  if (
    connecting ||
    globalWs &&
    (globalWs.readyState === WebSocket.OPEN || globalWs.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  connecting = true;
  try {
    const protocols = await realtimeWebSocketProtocols();
    if (
      globalWs &&
      (globalWs.readyState === WebSocket.OPEN || globalWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    revisionGate.beginConnection();
    cancelSnapshotLoad();
    snapshotRequestSent = false;
    armSnapshotFallback();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`, protocols);
    globalWs = ws;

    ws.onopen = () => {
      reconnectAttempt = 0;
      useStore.getState().setRealtimeConnected(true);
      armSnapshotFallback();
    };

    ws.onmessage = (event) => {
      if (globalWs !== ws) return;
      try {
        handleWebSocketMessage(JSON.parse(event.data) as WsMessage);
      } catch (error) {
        console.error('[websocket] Could not process update:', error);
      }
    };

    ws.onclose = () => {
      if (globalWs !== ws) return;
      globalWs = null;
      useStore.getState().setRealtimeConnected(false);
      snapshotRequestSent = false;
      resetLocalCapability();
      revisionGate.beginConnection();
      armSnapshotFallback();
      scheduleReconnect();
    };
  } catch (error) {
    console.error('[websocket] Could not establish local capability:', error);
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

export function useWebSocket() {
  useEffect(() => {
    void connect();
  }, []);

  const send = useCallback((data: unknown) => {
    const ws = globalWs;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }, []);

  return { send };
}
