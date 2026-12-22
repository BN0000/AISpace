import assert from 'node:assert/strict';
import { handleWebSocketMessage } from '../src/hooks/useWebSocket';
import { LatestRefreshQueue, RealtimeRevisionGate } from '../src/lib/api/realtime';
import { useStore } from '../src/lib/state/store';
import type { RealtimeState } from '../src/types';

let checks = 0;

async function check(name: string, run: () => void | Promise<void>) {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function realtimeState(overrides: Partial<RealtimeState> = {}): RealtimeState {
  return {
    sessions: [],
    agents: [],
    contextLinks: [],
    customDefinitions: [],
    containers: [],
    tabs: [],
    skills: [],
    repos: [],
    projectTemplates: [],
    flows: [],
    subagents: {},
    ...overrides,
  };
}

async function main() {
  await check('revision gates reject duplicates and repair gaps with snapshots', () => {
    const gate = new RealtimeRevisionGate();
    assert.equal(gate.acceptEvent({ streamId: 'a', revision: 1 }), 'resync');
    assert.equal(gate.acceptSnapshot({ streamId: 'a', revision: 4 }), 'apply');
    assert.equal(gate.acceptEvent({ streamId: 'a', revision: 5 }), 'apply');
    assert.equal(gate.acceptEvent({ streamId: 'a', revision: 5 }), 'ignore');
    assert.equal(gate.acceptEvent({ streamId: 'a', revision: 7 }), 'resync');
    assert.equal(gate.acceptEvent({ streamId: 'a', revision: 6 }), 'resync');
    assert.equal(gate.acceptSnapshot({ streamId: 'a', revision: 6 }), 'resync');
    assert.equal(gate.acceptSnapshot({ streamId: 'a', revision: 7 }), 'apply');
    assert.equal(gate.acceptSnapshot({ streamId: 'a', revision: 6 }), 'ignore');
    assert.equal(gate.acceptSnapshot({ streamId: 'b', revision: 0 }), 'apply');
    gate.beginConnection();
    assert.equal(gate.acceptEvent({ streamId: 'b', revision: 1 }), 'resync');
  });

  await check('refreshes coalesce and stale requests cannot overwrite newer state', async () => {
    type Pending = {
      key: string;
      signal: AbortSignal;
      resolve: (value: string) => void;
    };
    const pending: Pending[] = [];
    const applied: string[] = [];
    const queue = new LatestRefreshQueue<string, string>(
      (key, signal) => new Promise((resolve) => pending.push({ key, signal, resolve })),
      (_key, value) => applied.push(value),
      (key, error) => { throw new Error(`${key}: ${String(error)}`); },
      5
    );

    queue.schedule('sessions');
    queue.schedule('sessions');
    await wait(15);
    assert.equal(pending.length, 1);

    queue.schedule('sessions');
    assert.equal(pending[0].signal.aborted, true);
    pending[0].resolve('stale');
    await wait(15);
    assert.equal(pending.length, 2);
    pending[1].resolve('latest');
    await wait(0);
    assert.deepEqual(applied, ['latest']);

    queue.schedule('tabs');
    await wait(15);
    const stale = pending.at(-1)!;
    queue.invalidate('tabs');
    stale.resolve('invalidated');
    await wait(0);
    assert.deepEqual(applied, ['latest']);

    queue.schedule('context-links');
    await wait(15);
    const superseded = pending.at(-1)!;
    queue.supersede('context-links');
    superseded.resolve('superseded');
    await wait(15);
    const replacement = pending.at(-1)!;
    assert.notEqual(replacement, superseded);
    replacement.resolve('preserved-refresh');
    await wait(0);
    assert.deepEqual(applied, ['latest', 'preserved-refresh']);
    queue.dispose();
  });

  await check('authoritative reconnect snapshots replace lists and clean removed detail state', () => {
    useStore.setState({
      sessions: [{ id: 'old', name: 'Old', status: 'running' } as any],
      containers: [{ id: 'old-container' } as any, { id: 'kept-container' } as any],
      tabs: [{ id: 'old-tab', is_general: 0 } as any],
      flows: [{ id: 'old-flow', tab_id: 'old-tab' } as any],
      subagents: { old: { running: 1 } as any },
      memory: { 'old-container': [], 'kept-container': [] },
      timelineInvalidations: { old: 2 },
      sessionDetailInvalidations: { old: 3 },
      activeSessionId: 'old',
      activeContainerId: 'old-container',
      contextTimelineSessionId: 'old',
      activeFlowId: 'old-flow',
      activeTabId: 'old-tab',
      showAgentPanel: true,
      showFlowPanel: true,
      activeRightPanel: 'session-context',
      notifications: [{ id: 'existing' } as any],
      statusNotificationsEnabled: true,
      realtimeEpoch: 0,
    });

    handleWebSocketMessage({
      type: 'state:snapshot',
      streamId: 'snapshot-stream',
      revision: 8,
      state: realtimeState({
        sessions: [{
          id: 'new',
          name: 'New',
          status: 'running',
          permission_mode: 'workspace_tools_network',
          no_ask_user: 1,
          active_permission_mode: 'workspace_tools',
          active_no_ask_user: 0,
        } as any],
        containers: [{ id: 'kept-container' } as any],
        tabs: [{ id: 'general', is_general: 1 } as any],
        subagents: { new: { running: 0 } as any },
      }),
    });

    const state = useStore.getState();
    assert.deepEqual(state.sessions.map((session) => session.id), ['new']);
    assert.equal(state.sessions[0].permission_mode, 'workspace_tools_network');
    assert.equal(state.sessions[0].no_ask_user, 1);
    assert.equal(state.sessions[0].active_permission_mode, 'workspace_tools');
    assert.equal(state.sessions[0].active_no_ask_user, 0);
    assert.deepEqual(Object.keys(state.subagents), ['new']);
    assert.deepEqual(Object.keys(state.memory), ['kept-container']);
    assert.equal(state.activeSessionId, null);
    assert.equal(state.activeContainerId, null);
    assert.equal(state.contextTimelineSessionId, null);
    assert.equal(state.activeFlowId, null);
    assert.equal(state.activeTabId, 'general');
    assert.equal(state.activeRightPanel, null);
    assert.equal(state.notifications.length, 1);
    assert.equal(state.realtimeEpoch, 1);
  });

  await check('authoritative list refreshes also clear selections for removed records', () => {
    useStore.setState({
      sessions: [{ id: 'gone' } as any],
      subagents: { gone: {} as any },
      activeSessionId: 'gone',
      contextTimelineSessionId: 'gone',
      showAgentPanel: true,
      activeRightPanel: 'session-manager',
      containers: [{ id: 'gone-container' } as any],
      activeContainerId: 'gone-container',
      memory: { 'gone-container': [] },
    });
    useStore.getState().setSessions([]);
    useStore.getState().setContainers([]);
    const state = useStore.getState();
    assert.equal(state.activeSessionId, null);
    assert.equal(state.contextTimelineSessionId, null);
    assert.equal(state.showAgentPanel, false);
    assert.equal(state.activeContainerId, null);
    assert.deepEqual(state.subagents, {});
    assert.deepEqual(state.memory, {});
  });

  await check('memory events update container badges without loading entry contents', () => {
    useStore.setState({
      containers: [{ id: 'memory-container', memory_count: 0 } as any],
      memory: {},
    });
    handleWebSocketMessage({
      type: 'memory:updated',
      containerId: 'memory-container',
      count: 3,
    });
    assert.equal(useStore.getState().containers[0].memory_count, 3);
    assert.equal(useStore.getState().memory['memory-container'], undefined);
  });

  console.log(`\n${checks}/${checks} realtime checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
