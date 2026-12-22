import { containerSupportsSharedMemory, type Container } from '../../types';

export function getScopedContainer(
  containers: readonly Container[],
  containerId: string | null,
  activeTabId: string | null
): Container | undefined {
  if (!containerId || !activeTabId) return undefined;
  return containers.find(
    (container) =>
      container.id === containerId &&
      container.tab_id === activeTabId &&
      containerSupportsSharedMemory(container)
  );
}

export function canWriteContainerMemory(
  containers: readonly Container[],
  activeContainerId: string | null,
  activeTabId: string | null,
  containerId: string
): boolean {
  return (
    activeContainerId === containerId &&
    getScopedContainer(containers, containerId, activeTabId) !== undefined
  );
}
