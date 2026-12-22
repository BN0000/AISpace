import assert from 'node:assert/strict';
import { canWriteContainerMemory, getScopedContainer } from '../src/lib/graph/memoryScope';
import { useStore } from '../src/lib/state/store';
import type { Container, Tab } from '../src/types';

const tab = (id: string): Tab => ({
  id,
  name: id,
  position: 0,
  is_general: 0,
  context: null,
  copilot_project_id: null,
  copilot_project_path: null,
  agent_pool_mode: 'selected',
  session_count: 0,
  container_count: 1,
  agent_ids: [],
  skill_ids: [],
  repo_ids: [],
  created_at: '2026-09-13T09:00:00.000Z',
});

const container = (id: string, tabId: string): Container => ({
  id,
  name: id,
  kind: 'context',
  tab_id: tabId,
  position_x: 0,
  position_y: 0,
  width: 400,
  height: 300,
  color: '#6366f1',
  description: null,
  custom_name: null,
  custom_definition: null,
  created_at: '2026-09-13T09:00:00.000Z',
  session_ids: [],
});

const projectA = tab('project-a');
const projectB = tab('project-b');
const containerA = container('container-a', projectA.id);
const containerB = container('container-b', projectB.id);

useStore.setState({
  tabs: [projectA, projectB],
  activeTabId: projectA.id,
  containers: [containerA, containerB],
  activeContainerId: null,
  activeRightPanel: null,
});

useStore.getState().setActiveContainer(containerA.id);
assert.equal(useStore.getState().activeContainerId, containerA.id);
assert.equal(useStore.getState().activeRightPanel, 'memory');

useStore.getState().setActiveTab(projectB.id);
assert.equal(useStore.getState().activeContainerId, null);
assert.equal(useStore.getState().activeRightPanel, null);

useStore.getState().setActiveContainer(containerA.id);
assert.equal(
  useStore.getState().activeContainerId,
  null,
  'a container from the previous project cannot reopen Memory'
);

useStore.getState().setActiveContainer(containerB.id);
assert.equal(useStore.getState().activeContainerId, containerB.id);
assert.equal(
  getScopedContainer(
    useStore.getState().containers,
    useStore.getState().activeContainerId,
    useStore.getState().activeTabId
  )?.id,
  containerB.id
);

assert.equal(
  canWriteContainerMemory(
    useStore.getState().containers,
    containerA.id,
    projectB.id,
    containerA.id
  ),
  false,
  'a stale MemoryPanel callback cannot write to the previous project'
);

console.log('\nPASS  tab switches isolate shared memory by project');
