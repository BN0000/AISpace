import fs from 'node:fs';
import { useStore } from '../src/lib/state/store';
import { containerSupportsSharedMemory, type Container } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const base = {
  custom_definition: '',
  color: '#6366f1',
  tab_id: 'tab-1',
  position_x: 0,
  position_y: 0,
  width: 300,
  height: 180,
  session_ids: [],
  skill_ids: [],
  memory_count: 0,
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
};
const container = (id: string, kind: Container['kind']): Container => ({
  ...base,
  id,
  name: id,
  kind,
  color: kind === 'skills' ? '#f59e0b' : kind === 'boundary' ? '#ef4444' : '#6366f1',
});
const context = container('context-container', 'context');
const custom = container('custom-container', 'custom');
const skills = container('skills-container', 'skills');
const boundary = container('boundary-container', 'boundary');
const history = container('history-container', 'history');

check('shared-memory helper allows context containers', containerSupportsSharedMemory(context));
check('shared-memory helper allows custom containers', containerSupportsSharedMemory(custom));
check('shared-memory helper blocks skills containers', !containerSupportsSharedMemory(skills));
check('shared-memory helper blocks boundary containers', !containerSupportsSharedMemory(boundary));
check('shared-memory helper blocks history containers', !containerSupportsSharedMemory(history));

useStore.setState({
  activeTabId: 'tab-1',
  containers: [context, custom, skills, boundary, history],
  activeContainerId: null,
  activeSessionId: null,
  showTabSettings: false,
  showAgentPanel: false,
  showFlowPanel: false,
  activeRightPanel: null,
  collapsedRightPanels: {},
});

useStore.getState().setActiveContainer(skills.id);
check('selecting a skills container does not open shared memory',
  useStore.getState().activeContainerId === null && useStore.getState().activeRightPanel === null,
  JSON.stringify({ activeContainerId: useStore.getState().activeContainerId, activeRightPanel: useStore.getState().activeRightPanel }));

useStore.getState().setActiveContainer(boundary.id);
check('selecting a boundary container does not open shared memory',
  useStore.getState().activeContainerId === null && useStore.getState().activeRightPanel === null);

useStore.getState().setActiveContainer(context.id);
check('selecting a context container opens shared memory',
  useStore.getState().activeContainerId === context.id && useStore.getState().activeRightPanel === 'memory');

const nodeSource = fs.readFileSync(new URL('../src/components/nodes/ContainerNode.tsx', import.meta.url), 'utf8');
const containerMenuSource = fs.readFileSync(new URL('../src/components/graph/ContainerMenu.tsx', import.meta.url), 'utf8');
const memoryScopeSource = fs.readFileSync(new URL('../src/lib/graph/memoryScope.ts', import.meta.url), 'utf8');
check('container nodes gate the memory affordance through the helper',
  nodeSource.includes('containerSupportsSharedMemory(container)') && nodeSource.includes('{supportsMemory && ('));
check('skills container uses its own skill ids instead of tab skills',
  nodeSource.includes('container.skill_ids.includes(skill.id)') && !nodeSource.includes('tab.skill_ids.includes'));
check('map container menu exposes History container creation',
  containerMenuSource.includes("'history'") && containerMenuSource.includes('full conversation history'));
check('memory scope uses the shared-memory helper as source of truth',
  memoryScopeSource.includes('containerSupportsSharedMemory(container)'));

console.log(`\n${total - failed}/${total} container memory/skills checks passed`);
if (failed > 0) process.exit(1);
