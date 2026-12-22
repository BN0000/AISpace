import { Boxes, ChevronDown, History, PencilRuler, ShieldOff, Sparkles, Users } from 'lucide-react';
import { createContainer } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import type { Container } from '../../types';
import ToolbarMenu, { type ToolbarMenuItem } from './ToolbarMenu';

/** The map's "Container" menu: adds a new container of any kind to the current project tab. */
export default function ContainerMenu({ buttonClassName }: { buttonClassName: string }) {
  const { containers, activeTabId, setCustomEditor, upsertContainer } = useStore();
  const tabId = activeTabId ?? undefined;
  const count = (kind: Container['kind']) => containers.filter((c) => c.tab_id === activeTabId && c.kind === kind).length;
  // New containers (520×360) centre on the current view, overlapping is fine.
  const spot = () => useStore.getState().mapCenterSpot?.({ width: 520, height: 360 }, false);
  const add = (kind: Container['kind'], prefix: string) => () => void createContainer(`${prefix} ${count(kind) + 1}`, kind, tabId, undefined, spot());

  const items: ToolbarMenuItem[] = [
    { key: 'context', label: 'Context Container', icon: Boxes, hint: 'Create a container where sessions share memory', onSelect: add('context', 'Context') },
    {
      key: 'custom', label: 'Custom Container', icon: PencilRuler, hint: 'Create a custom container with named instructions',
      onSelect: () => setCustomEditor({
        kind: 'container',
        onApply: async (definition) => {
          upsertContainer(await createContainer(definition.name, 'custom', tabId, definition.definition, spot()));
        },
      }),
    },
    { key: 'boundary', label: 'Boundary', icon: ShieldOff, hint: 'Create an isolated container that blocks inherited history', onSelect: add('boundary', 'Isolated') },
    { key: 'history', label: 'History', icon: History, hint: "Create a container where sessions inherit each other's full conversation history", onSelect: add('history', 'History') },
    { key: 'skills', label: 'Skills', icon: Sparkles, hint: 'Create a container for project skills', onSelect: add('skills', 'Skills') },
    {
      key: 'agent_pool', label: 'Agent Pool', icon: Users,
      hint: "Show this project's agent pool; a new unconfigured pool starts with four basic roles", onSelect: add('agent_pool', 'Agent Pool'),
    },
  ];

  return (
    <ToolbarMenu
      label="New container"
      groups={[{ title: 'New container', items }]}
      buttonClassName={buttonClassName}
      button={<><Boxes size={12} /><span className="hidden md:inline">Container</span><ChevronDown size={11} /></>}
    />
  );
}
