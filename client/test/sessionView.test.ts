import {
  containerAt, filterSessions, groupSessions, pageOf, relationClusters, universeSessions,
} from '../src/lib/sessions/sessionView';
import { EMPTY_FILTERS } from '../src/lib/state/store';
import type { Session, ContextLink, Container, Agent, SubagentSummary } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const agent = (id: string, name: string) => ({
  agent_id: id, agent_name: name, agent_color: '#fff', agent_description: null,
  agent_persona: null, agent_focus: null, agent_style: null, agent_is_merged: 0,
  role: 'primary' as const, status: 'idle' as const,
});

const session = (
  id: string,
  name: string,
  status: Session['status'],
  containerId: string | null = null,
  agents: Session['agents'] = []
): Session => ({
  id, name, status, shell: '/bin/zsh', copilot_session_id: null, copilot_workspace_id: null,
  copilot_app_managed: 0, terminal_window_id: null,
  permission_mode: 'ask', no_ask_user: 0,
  active_permission_mode: null, active_no_ask_user: null,
  container_id: containerId, tab_id: null,
  branch: null, branch_source: null, branch_repository: null, branch_repo_path: null,
  position_x: 0, position_y: 0,
  created_at: '', updated_at: '', agents,
});

const link = (source: string, target: string, type: ContextLink['link_type'] = 'full_history'): ContextLink => ({
  id: `${source}-${target}`, source_session_id: source, target_session_id: target,
  link_type: type, created_at: '',
});

const container = (id: string, name: string, kind: Container['kind'] = 'context'): Container => ({
  id, name, kind, color: '#6366f1', tab_id: null, position_x: 0, position_y: 0,
  width: 100, height: 100, session_ids: [], memory_count: 0, created_at: '', updated_at: '',
});

const roster: Agent[] = [
  { id: 'a1', name: 'Coder', description: null, color: '#111', persona: null, focus: null,
    style: null, is_merged: 0, is_builtin: 1, source_agent_ids: null, sources: [] },
  { id: 'a2', name: 'Reviewer', description: null, color: '#222', persona: null, focus: null,
    style: null, is_merged: 0, is_builtin: 1, source_agent_ids: null, sources: [] },
];

const sessions = [
  session('s1', 'Alpha', 'running', 'c1', [agent('a1', 'Coder')]),
  session('s2', 'Beta', 'waiting', 'c1', [agent('a2', 'Reviewer')]),
  session('s3', 'Gamma', 'idle', null, [agent('a1', 'Coder')]),
  session('s4', 'Delta', 'running', 'p1', []),
];

const containers = [container('c1', 'Team'), container('c2', 'Solo'), container('p1', 'Pool', 'agent_pool')];
const links = [link('s1', 's2'), link('s3', 's1', 'boundary')];
const subagents: Record<string, SubagentSummary> = {
  s1: { live: true, running: 2, completed: 0, failed: 0, subagents: [], allowed: [], violations: [] },
  s4: { live: false, running: 0, completed: 1, failed: 0, subagents: [], allowed: [], violations: [] },
};

console.log('=== FILTERING ===');
check('no filters returns everything',
  filterSessions(sessions, EMPTY_FILTERS, subagents).length === 4);

check('search matches on name',
  filterSessions(sessions, { ...EMPTY_FILTERS, search: 'alph' }, subagents)
    .map(s => s.id).join() === 's1');

check('search is case-insensitive',
  filterSessions(sessions, { ...EMPTY_FILTERS, search: 'BETA' }, subagents).length === 1);

check('status filter narrows',
  filterSessions(sessions, { ...EMPTY_FILTERS, statuses: ['running'] }, subagents)
    .map(s => s.id).join() === 's1,s4');

check('multiple statuses are OR-ed',
  filterSessions(sessions, { ...EMPTY_FILTERS, statuses: ['waiting', 'idle'] }, subagents).length === 2);

check('container filter narrows',
  filterSessions(sessions, { ...EMPTY_FILTERS, containerId: 'c1' }, subagents)
    .map(s => s.id).join() === 's1,s2');

check('the no-container sentinel works',
  filterSessions(sessions, { ...EMPTY_FILTERS, containerId: '__none__' }, subagents)
    .map(s => s.id).join() === 's3');

check('agent filter narrows',
  filterSessions(sessions, { ...EMPTY_FILTERS, agentId: 'a1' }, subagents)
    .map(s => s.id).join() === 's1,s3');

check('live-only uses sub-agent state',
  filterSessions(sessions, { ...EMPTY_FILTERS, liveOnly: true }, subagents)
    .map(s => s.id).join() === 's1');

check('filters combine',
  filterSessions(sessions, { ...EMPTY_FILTERS, statuses: ['running'], containerId: 'c1' }, subagents)
    .map(s => s.id).join() === 's1');

check('an impossible combination yields nothing',
  filterSessions(sessions, { ...EMPTY_FILTERS, statuses: ['idle'], containerId: 'c2' }, subagents)
    .length === 0);

console.log('\n=== RELATION CLUSTERS ===');
const clusters = relationClusters(sessions, links);
check('linked sessions land in one cluster',
  clusters[0].length === 3 && clusters[0].map(s => s.id).sort().join() === 's1,s2,s3',
  JSON.stringify(clusters.map(c => c.map(s => s.id))));
check('an unlinked session stays alone',
  clusters.some(c => c.length === 1 && c[0].id === 's4'));
check('links are followed in both directions',
  clusters[0].some(s => s.id === 's3'));
check('boundaries still count as a relation',
  clusters[0].some(s => s.id === 's3'));
check('largest cluster comes first', clusters[0].length >= clusters[clusters.length - 1].length);
check('links to absent sessions are ignored',
  relationClusters([sessions[3]], [link('s4', 'ghost')]).length === 1);

console.log('\n=== GROUPING ===');
const ctx = { containers, agents: roster, links };

const flat = groupSessions(sessions, 'none', ctx);
check('flat grouping is a single bucket', flat.length === 1 && flat[0].sessions.length === 4);

const byStatus = groupSessions(sessions, 'status', ctx);
check('status groups are ordered running, waiting, idle',
  byStatus.map(g => g.key).join() === 'running,waiting,idle', byStatus.map(g => g.key).join());
check('empty status groups are dropped',
  groupSessions([sessions[0]], 'status', ctx).length === 1);

const byContainer = groupSessions(sessions, 'container', ctx);
check('container groups use container names',
  byContainer[0].label === 'Team' && byContainer[0].sessions.length === 2, byContainer[0].label);
check('sessions without a container get their own group',
  byContainer.some(g => g.key === '__none__' && g.sessions[0].id === 's3'));
check('agent pools are offered as container groups',
  byContainer.some(g => g.label === 'Pool' && g.sessions[0].id === 's4'));
const customGroups = groupSessions([session('custom-member', 'Member', 'idle', 'custom-team')], 'container', {
  ...ctx, containers: [container('custom-team', 'Custom team', 'custom')],
});
check('custom containers appear in context groups',
  customGroups.length === 1 && customGroups[0].label === 'Custom team');
check('custom arrows join relation clusters',
  relationClusters(sessions.slice(0, 2), [link('s1', 's2', 'custom')]).length === 1);

const skillsRegion = {
  ...container('skills-region', 'Skills', 'skills'),
  position_x: 200,
  position_y: 200,
};
const poolRegion = {
  ...container('pool-region', 'Agents', 'agent_pool'),
  position_x: 400,
  position_y: 400,
};
check('skills containers participate in canvas containment',
  containerAt([skillsRegion], 220, 220)?.id === skillsRegion.id);
check('agent pools participate in canvas containment',
  containerAt([poolRegion], 420, 420)?.id === poolRegion.id);

const byAgent = groupSessions(sessions, 'agent', ctx);
check('agent groups collect their sessions',
  byAgent.find(g => g.label === 'Coder')?.sessions.length === 2);
check('sessions with no agent are grouped separately',
  byAgent.some(g => g.key === '__unassigned__' && g.sessions[0].id === 's4'));

const byRelations = groupSessions(sessions, 'relations', ctx);
check('relation grouping separates the connected cluster',
  byRelations[0].sessions.length === 3, JSON.stringify(byRelations.map(g => g.label)));
check('unconnected sessions are collected at the end',
  byRelations[byRelations.length - 1].key === '__isolated__');

// Universe: every space, last used first, a page at a time.
const spread = [
  { ...session('u1', 'Old', 'idle'), tab_id: 't1', updated_at: '2026-01-01T00:00:00Z', container_id: 'c1' },
  { ...session('u2', 'New', 'idle'), tab_id: 't2', updated_at: '2026-03-01T00:00:00Z' },
  { ...session('u3', 'Mid', 'running'), tab_id: 't3', updated_at: '2026-02-01T00:00:00Z' },
  { ...session('u4', 'Doc', 'idle'), tab_id: 't1', updated_at: '2026-04-01T00:00:00Z', kind: 'document' as const },
];
const everywhere = universeSessions(spread, EMPTY_FILTERS, {});
check('universe lists every space, last used first, without documents',
  everywhere.map((s) => s.id).join(',') === 'u2,u3,u1', everywhere.map((s) => s.id).join(','));
check('universe ignores the per-space container filter',
  universeSessions(spread, { ...EMPTY_FILTERS, containerId: 'c-other' }, {}).length === 3);
check('universe still applies status filters',
  universeSessions(spread, { ...EMPTY_FILTERS, statuses: ['running'] }, {}).map((s) => s.id).join(',') === 'u3');
const numbers = Array.from({ length: 53 }, (_, i) => i);
const last = pageOf(numbers, 2, 25);
check('pages split the list', pageOf(numbers, 0, 25).items.length === 25 && last.items.join(',') === '50,51,52' && last.pages === 3);
check('a page past the end shows the last page', pageOf(numbers, 9, 25).page === 2);
check('an empty list has one empty page', pageOf([], 0, 25).pages === 1 && pageOf([], 3, 25).items.length === 0);

console.log(`\n${total - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
