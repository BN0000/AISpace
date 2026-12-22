import { useStore } from '../src/lib/state/store';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const templates = [
  {
    id: 'template-1',
    name: 'Delivery',
    source_tab_name: 'Original',
    session_count: 3,
    container_count: 1,
    flow_count: 1,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
  },
];

useStore.getState().setProjectTemplates(templates);
check(
  'saved project templates are available to creation UX',
  useStore.getState().projectTemplates[0]?.id === 'template-1'
);

useStore.setState({
  tabs: [
    {
      id: 'general',
      name: 'General',
      position: 0,
      is_general: 1,
      context: null,
      copilot_project_id: null,
      copilot_project_path: null,
      agent_pool_mode: 'selected',
      session_count: 0,
      container_count: 0,
      agent_ids: [],
      skill_ids: [],
      repo_ids: [],
      created_at: '2026-01-01',
    },
    {
      id: 'copy',
      name: 'Delivery Copy',
      position: 1,
      is_general: 0,
      context: 'Copied context',
      copilot_project_id: null,
      copilot_project_path: null,
      agent_pool_mode: 'selected',
      session_count: 3,
      container_count: 1,
      agent_ids: [],
      skill_ids: [],
      repo_ids: [],
      created_at: '2026-01-01',
    },
  ],
  activeTabId: 'general',
  activeSessionId: 'old-session',
  showAgentPanel: true,
  activeRightPanel: 'session-manager',
});
useStore.getState().setActiveTab('copy');
check('created or copied projects can become active immediately', useStore.getState().activeTabId === 'copy');
check('switching to a created project clears stale session selection', useStore.getState().activeSessionId === null);
check('switching projects closes session-specific UI', useStore.getState().activeRightPanel === null);

useStore.getState().setProjectTemplates([]);
check('deleted templates disappear from creation UX state', useStore.getState().projectTemplates.length === 0);

console.log(`\n${total - failed}/${total} project-template state checks passed`);
if (failed > 0) process.exit(1);
