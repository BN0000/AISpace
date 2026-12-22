import { agentsForTab } from '../src/lib/projects/agentPool';
import type { Agent } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const agent = (id: string): Agent => ({
  id,
  name: id,
  description: null,
  color: '#6366f1',
  persona: null,
  focus: null,
  style: null,
  is_merged: 0,
  is_builtin: 1,
  source_agent_ids: null,
  sources: [],
});
const roster = [agent('coder'), agent('reviewer'), agent('devops')];

check(
  'selected pools expose only explicitly added definitions',
  agentsForTab(
    { agent_pool_mode: 'selected', agent_ids: ['coder', 'reviewer'] },
    roster
  ).map((item) => item.id).join() === 'coder,reviewer'
);
check(
  'an explicitly empty pool does not fall back to the full roster',
  agentsForTab({ agent_pool_mode: 'selected', agent_ids: [] }, roster).length === 0
);
check(
  'legacy full-roster pools retain their previous behavior',
  agentsForTab({ agent_pool_mode: 'all', agent_ids: [] }, roster).length === roster.length
);

console.log(`\n${total - failed}/${total} agent-pool UI checks passed`);
process.exit(failed === 0 ? 0 : 1);
