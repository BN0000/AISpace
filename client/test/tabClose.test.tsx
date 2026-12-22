import React, { type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  closeTab,
  CloseTabRequestError,
  createTabFolder,
  deleteTabFolder,
  fetchTabFolders,
  reorderTabFolders,
  setTabFolder,
  updateTabFolder,
  updateTabNote,
} from '../src/lib/api/api';
import CloseProjectDialog, {
  requiresProjectCloseChoice,
} from '../src/components/dialogs/CloseProjectDialog';
import TabNoteDialog from '../src/components/dialogs/TabNoteDialog';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { useStore } from '../src/lib/state/store';
import type { TabCloseAction, TabCloseResult } from '../src/types';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function findElement(
  node: ReactNode,
  predicate: (element: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>> | null {
  if (!React.isValidElement(node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  if (predicate(element)) return element;
  for (const child of React.Children.toArray(element.props.children as ReactNode)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

const general = {
  id: 'general',
  name: 'General',
  position: 0,
  is_general: 1,
  context: null,
  note: null,
  folder_id: null,
  copilot_project_id: null,
  copilot_project_path: null,
  agent_pool_mode: 'selected' as const,
  session_count: 0,
  container_count: 0,
  agent_ids: [],
  skill_ids: [],
  repo_ids: [],
  created_at: '2026-01-01',
};
const project = {
  ...general,
  id: 'project',
  name: 'Project',
  position: 1,
  is_general: 0,
  session_count: 2,
  container_count: 1,
};

function resetStore() {
  useStore.setState({
    tabs: [general, project],
    activeTabId: project.id,
    sessions: [
      { id: 'a', name: 'A', tab_id: project.id, status: 'running', terminal_window_id: 10 },
      { id: 'b', name: 'B', tab_id: project.id, status: 'idle', terminal_window_id: null },
    ] as any,
    containers: [{ id: 'container', tab_id: project.id, session_ids: ['a'] }] as any,
    contextLinks: [{ id: 'link', source_session_id: 'a', target_session_id: 'b' }] as any,
    flows: [{ id: 'flow', tab_id: project.id }] as any,
    activeSessionId: 'a',
    activeContainerId: 'container',
    contextTimelineSessionId: 'a',
    activeFlowId: 'flow',
    showAgentPanel: true,
    showFlowPanel: true,
    activeRightPanel: 'session-context',
    subagents: { a: {} as any },
    memory: { container: [] },
  });
}

function result(action: 'move' | 'terminate'): TabCloseResult {
  return {
    ok: true,
    action,
    tabId: project.id,
    generalTabId: general.id,
    movedSessionIds: action === 'move' ? ['a', 'b'] : [],
    terminatedSessionIds: action === 'terminate' ? ['a', 'b'] : [],
    movedContainerIds: action === 'move' ? ['container'] : [],
    deletedContainerIds: action === 'terminate' ? ['container'] : [],
    removedLinkIds: action === 'terminate' ? ['link'] : [],
    movedFlowIds: action === 'move' ? ['flow'] : [],
    deletedFlowIds: action === 'terminate' ? ['flow'] : [],
    tabs: [{ ...general, session_count: action === 'move' ? 2 : 0, container_count: action === 'move' ? 1 : 0 }],
    warnings: [],
  };
}

async function main() {
  check('zero-session projects do not need a choice', !requiresProjectCloseChoice(0));
  check('non-empty projects always need a choice', requiresProjectCloseChoice(1));
  check('active flows need a choice even without sessions', requiresProjectCloseChoice(0, 1));

  let chosen: TabCloseAction | null = null;
  let cancelled = false;
  const dialog = CloseProjectDialog({
    projectName: 'Project',
    sessionCount: 2,
    liveSessionCount: 1,
    flowCount: 1,
    activeFlowCount: 1,
    busyAction: null,
    error: null,
    onChoose: (action) => { chosen = action; },
    onCancel: () => { cancelled = true; },
  });
  const cancelButton = findElement(
    dialog,
    (element) => element.props['data-action'] === 'cancel'
  );
  (cancelButton?.props.onClick as (() => void) | undefined)?.();
  check('cancel closes without choosing an action', cancelled && chosen === null);

  const moveButton = findElement(
    dialog,
    (element) => element.props['data-action'] === 'move'
  );
  (moveButton?.props.onClick as (() => void) | undefined)?.();
  check('dialog exposes the move choice explicitly', chosen === 'move');

  const terminateDialog = CloseProjectDialog({
    projectName: 'Project',
    sessionCount: 2,
    liveSessionCount: 1,
    flowCount: 1,
    activeFlowCount: 1,
    busyAction: null,
    error: 'Terminal refused to close',
    onChoose: (action) => { chosen = action; },
    onCancel: () => {},
  });
  const terminateButton = findElement(
    terminateDialog,
    (element) => element.props['data-action'] === 'terminate'
  );
  (terminateButton?.props.onClick as (() => void) | undefined)?.();
  const errorMarkup = renderToStaticMarkup(terminateDialog);
  check('dialog exposes the terminate choice explicitly', chosen === 'terminate');
  check(
    'dialog keeps explicit errors visible',
    errorMarkup.includes('role="alert"') && errorMarkup.includes('Terminal refused to close')
  );

  const noteDialog = React.createElement(TabNoteDialog, {
    tabName: 'Project',
    initialNote: 'Remember this',
    saving: false,
    error: null,
    onSave: () => {},
    onCancel: () => {},
  });
  const noteMarkup = renderToStaticMarkup(noteDialog);
  check('note dialog renders an editable project note', noteMarkup.includes('Remember this'));

  resetStore();
  useStore.getState().applyTabClose(result('move'));
  let state = useStore.getState();
  check(
    'move result keeps sessions live and moves them to General',
    state.sessions.length === 2
      && state.sessions.every((session) => session.tab_id === general.id)
      && state.sessions.find((session) => session.id === 'a')?.status === 'running'
      && state.sessions.find((session) => session.id === 'a')?.terminal_window_id === 10
  );
  check('move result moves containers and activates General',
    state.containers[0]?.tab_id === general.id && state.activeTabId === general.id);
  check('move result preserves flows in General',
    state.flows[0]?.id === 'flow' && state.flows[0]?.tab_id === general.id);
  check('move result preserves the selected live session', state.activeSessionId === 'a');

  resetStore();
  useStore.getState().applyTabClose(result('terminate'));
  state = useStore.getState();
  check(
    'terminate result removes sessions, links, containers, and flows',
    state.sessions.length === 0
      && state.contextLinks.length === 0
      && state.containers.length === 0
      && state.flows.length === 0
  );
  check(
    'terminate result clears selections belonging to removed records',
    state.activeSessionId === null
      && state.activeContainerId === null
      && state.contextTimelineSessionId === null
      && state.activeFlowId === null
  );

  const originalFetch = globalThis.fetch;
  const calls: Array<{ input: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ input: String(input), init });
    if (String(input) === '/api/local-capability') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          capability: 'test-capability',
          header: 'X-CLI-Manager-Capability',
          realtimeProtocol: 'cli-manager.realtime.v1',
          realtimeCapabilityPrefix: 'cli-manager.capability.',
        }),
      } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => result('move'),
    } as Response;
  }) as typeof fetch;
  resetLocalCapability();
  await closeTab('project', 'move');
  check(
    'API sends the selected close action explicitly',
    calls.filter((call) => call.input !== '/api/local-capability')[0]?.init?.method === 'DELETE'
      && calls.filter((call) => call.input !== '/api/local-capability')[0]?.init?.body
        === JSON.stringify({ sessionAction: 'move' })
  );
  await closeTab('empty');
  let apiCalls = calls.filter((call) => call.input !== '/api/local-capability');
  check(
    'zero-session close sends no implicit session choice',
    apiCalls[1]?.init?.method === 'DELETE' && apiCalls[1]?.init?.body === undefined
  );

  await updateTabNote('project', 'note');
  await fetchTabFolders();
  await createTabFolder('Group');
  await updateTabFolder('folder', { name: 'Renamed', is_collapsed: 1 });
  await reorderTabFolders(['folder']);
  await setTabFolder('project', 'folder');
  await setTabFolder('project', null);
  await deleteTabFolder('folder');
  apiCalls = calls.filter((call) => call.input !== '/api/local-capability');
  check(
    'API exposes note and folder mutations',
    apiCalls[2]?.input === '/api/tabs/project' &&
      apiCalls[2]?.init?.method === 'PATCH' &&
      apiCalls[2]?.init?.body === JSON.stringify({ note: 'note' }) &&
      apiCalls[3]?.input === '/api/tab-folders' &&
      apiCalls[4]?.input === '/api/tab-folders' &&
      apiCalls[4]?.init?.method === 'POST' &&
      apiCalls[5]?.input === '/api/tab-folders/folder' &&
      apiCalls[5]?.init?.method === 'PATCH' &&
      apiCalls[6]?.input === '/api/tab-folders/order' &&
      apiCalls[7]?.input === '/api/tabs/project/folder' &&
      apiCalls[7]?.init?.body === JSON.stringify({ folderId: 'folder' }) &&
      apiCalls[8]?.init?.body === JSON.stringify({ folderId: null }) &&
      apiCalls[9]?.input === '/api/tab-folders/folder' &&
      apiCalls[9]?.init?.method === 'DELETE'
  );

  globalThis.fetch = (async () => ({
    ok: false,
    status: 409,
    json: async () => ({
      code: 'session_action_required',
      detail: 'Choose how to handle sessions.',
      sessionCount: 3,
    }),
  })) as typeof fetch;
  let requestError: unknown;
  try {
    await closeTab('project');
  } catch (error) {
    requestError = error;
  }
  check(
    'API exposes stale-count choice errors to the dialog',
    requestError instanceof CloseTabRequestError
      && requestError.code === 'session_action_required'
      && requestError.sessionCount === 3
  );
  resetLocalCapability();
  globalThis.fetch = originalFetch;
}

main()
  .then(() => {
    console.log(`\n${total - failed}/${total} project close UI checks passed`);
    if (failed > 0) process.exit(1);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
