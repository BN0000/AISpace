import fs from 'node:fs';
import { useStore, type RightPanelKind } from '../src/lib/state/store';
import { clampPanelWidth } from '../src/components/panels/RightPanelFrame';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

function openPanels(): RightPanelKind[] {
  const state = useStore.getState();
  return [
    state.showTabSettings && 'project-settings',
    state.showAgentPanel && 'session-manager',
    state.showFlowPanel && 'agent-flow',
    state.activeContainerId && 'memory',
  ].filter(Boolean) as RightPanelKind[];
}

useStore.setState({
  activeTabId: 'project-1',
  containers: [{ id: 'container-1', tab_id: 'project-1', kind: 'context', skill_ids: [] }] as any,
  activeSessionId: null,
  activeContainerId: null,
  contextTimelineSessionId: null,
  showTabSettings: false,
  showAgentPanel: false,
  showFlowPanel: false,
  activeRightPanel: null,
  collapsedRightPanels: {},
});

useStore.getState().setShowFlowPanel(true);
check('opening Agent Flow selects the shared host', useStore.getState().activeRightPanel === 'agent-flow');
check('only Agent Flow is open', openPanels().join() === 'agent-flow');

useStore.getState().setRightPanelCollapsed('agent-flow', true);
useStore.getState().setShowTabSettings(true);
check('opening project settings replaces Agent Flow', useStore.getState().activeRightPanel === 'project-settings');
check('only project settings is open', openPanels().join() === 'project-settings');
check('Agent Flow collapse preference is preserved', useStore.getState().collapsedRightPanels['agent-flow'] === true);

useStore.getState().setActiveSession('session-1');
check('selecting a session replaces project settings', useStore.getState().activeRightPanel === 'session-context');
check('competing explicit panels are closed', openPanels().length === 0);

useStore.getState().setShowAgentPanel(true);
check('session manager replaces session context', useStore.getState().activeRightPanel === 'session-manager');
check('only session manager is open', openPanels().join() === 'session-manager');

useStore.getState().setActiveContainer('container-1');
check('shared memory replaces session manager', useStore.getState().activeRightPanel === 'memory');
check('only shared memory is open', openPanels().join() === 'memory');

useStore.getState().setActiveContainer(null);
check('closing the active pane leaves the host empty', useStore.getState().activeRightPanel === null);

const appSource = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const rightPanelFrameSource = fs.readFileSync(
  new URL('../src/components/panels/RightPanelFrame.tsx', import.meta.url),
  'utf8'
);

const appContentRegion = appSource.slice(
  appSource.indexOf('<div className="relative flex-1 flex overflow-hidden">'),
  appSource.indexOf('</ReactFlowProvider>')
);
check(
  'right panels mount in the same below-toolbar content row as Sessions',
  appContentRegion.includes('<SessionsPanel />')
    && appContentRegion.includes('<Canvas />')
    && appContentRegion.includes('<RightPanelHost />')
);
check(
  'right panel frame participates in flex layout instead of covering the toolbar',
  rightPanelFrameSource.includes('shrink-0')
    && !rightPanelFrameSource.includes('fixed right-0 top-0 bottom-0')
    && !rightPanelFrameSource.includes('z-40')
);
check(
  'a dragged panel stays between 320px and what leaves 360px for the map (at most 960px)',
  clampPanelWidth(100, 1500) === 320
    && clampPanelWidth(500.4, 1500) === 500
    && clampPanelWidth(1400, 1500) === 960
    && clampPanelWidth(900, 1100) === 740
    && clampPanelWidth(600, 500) === 320
);

console.log(`\n${total - failed}/${total} right-panel checks passed`);
if (failed > 0) process.exit(1);
