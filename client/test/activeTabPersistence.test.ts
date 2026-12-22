/**
 * Regression tests for:
 *   Task 1 - refreshing the page returns to the same project tab.
 *   Task 7 - the Agent Flow stays "clicked" until it is explicitly unclicked,
 *            even while session details borrow the right-hand panel slot.
 */

let failed = 0;
let total = 0;

function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

// The store reads the remembered tab at module-init time, exactly as a browser
// would on a fresh page load, so the storage stub has to exist before import.
const backing = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => (backing.has(key) ? backing.get(key)! : null),
  setItem: (key: string, value: string) => void backing.set(key, String(value)),
  removeItem: (key: string) => void backing.delete(key),
  clear: () => backing.clear(),
  key: (index: number) => Array.from(backing.keys())[index] ?? null,
  get length() {
    return backing.size;
  },
};
backing.set('ai-graph.activeTabId', 'project-2');
(globalThis as any).window = { localStorage: localStorageStub };
(globalThis as any).localStorage = localStorageStub;

const { useStore } = await import('../src/lib/state/store');
const { resolveActiveTabId, readPersistedActiveTabId } = await import('../src/lib/state/uiPersistence');

const tabs = [
  { id: 'project-1', is_general: 1 },
  { id: 'project-2', is_general: 0 },
] as any[];

// --- Task 1: refresh lands on the tab the user was last looking at ----------

check(
  'a fresh store rehydrates the remembered tab instead of defaulting to General',
  useStore.getState().activeTabId === 'project-2'
);

useStore.getState().setTabs(tabs);
check(
  'loading tabs after a refresh keeps the remembered tab active',
  useStore.getState().activeTabId === 'project-2'
);

useStore.getState().setActiveTab('project-1');
check('switching tabs remembers the new tab', readPersistedActiveTabId() === 'project-1');

useStore.getState().setTabs(tabs);
check('the remembered tab survives a tab list refresh', useStore.getState().activeTabId === 'project-1');

check(
  'a remembered tab that no longer exists falls back to General',
  resolveActiveTabId(tabs, null, 'deleted-tab') === 'project-1'
);
check(
  'with nothing remembered the General tab is used',
  resolveActiveTabId(tabs, null, null) === 'project-1'
);
check(
  'the in-memory selection wins over the remembered one',
  resolveActiveTabId(tabs, 'project-2', 'project-1') === 'project-2'
);
check(
  'an empty tab list resolves to no active tab',
  resolveActiveTabId([], null, 'project-1') === null
);

// --- Task 7: the Agent Flow stays clicked until explicitly unclicked --------

useStore.setState({
  activeTabId: 'project-1',
  flows: [{ id: 'flow-1', tab_id: 'project-1' }] as any,
  activeFlowId: 'flow-1',
  activeSessionId: null,
  activeContainerId: null,
  contextTimelineSessionId: null,
  showTabSettings: false,
  showAgentPanel: false,
  showFlowPanel: false,
  activeRightPanel: null,
});

useStore.getState().setShowFlowPanel(true);
check('clicking Agent Flow shows the flow panel', useStore.getState().activeRightPanel === 'agent-flow');

useStore.getState().setActiveSession('session-1');
check('session details take over the panel slot', useStore.getState().activeRightPanel === 'session-context');
check('the Agent Flow stays clicked while a session is inspected', useStore.getState().showFlowPanel === true);
check('the selected flow is preserved', useStore.getState().activeFlowId === 'flow-1');

// The toolbar toggles with !showFlowPanel, which would otherwise close a flow
// the user can't currently see. Re-clicking has to bring the panel back.
useStore.getState().setShowFlowPanel(!useStore.getState().showFlowPanel);
check('re-clicking Agent Flow brings the panel back', useStore.getState().activeRightPanel === 'agent-flow');
check('the flow is still clicked after returning', useStore.getState().showFlowPanel === true);

useStore.getState().setShowFlowPanel(!useStore.getState().showFlowPanel);
check('unclicking the visible Agent Flow closes it', useStore.getState().showFlowPanel === false);
check('closing the flow frees the panel slot', useStore.getState().activeRightPanel === null);

useStore.getState().setShowFlowPanel(true);
useStore.getState().setContextTimelineSession('session-1');
check(
  'opening a conversation timeline keeps the Agent Flow clicked',
  useStore.getState().showFlowPanel === true
);

console.log(`\n${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
