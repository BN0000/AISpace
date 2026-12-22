import type { Agent, Tab } from '../../types';

export function agentsForTab(
  tab: Pick<Tab, 'agent_pool_mode' | 'agent_ids'> | undefined,
  roster: Agent[]
): Agent[] {
  if (!tab || tab.agent_pool_mode === 'all') return roster;
  const selected = new Set(tab.agent_ids);
  return roster.filter((agent) => selected.has(agent.id));
}
