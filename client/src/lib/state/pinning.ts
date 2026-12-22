import { setTabFolderPinned, setTabOpen } from '../api/api';
import { useStore } from './store';
import type { Tab } from '../../types';

/**
 * Pinned spaces show in the tab bar. Unpinned spaces stay in the explorer and
 * can still be opened from there; they show as a temporary tab while open.
 */

/** The pinned tab to show after the active one leaves the tab bar. */
export function nearestPinnedTab(tabs: Tab[], leavingId: string): Tab | undefined {
  const index = tabs.findIndex((tab) => tab.id === leavingId);
  const before = tabs.slice(0, Math.max(index, 0)).reverse();
  const after = index < 0 ? [] : tabs.slice(index + 1);
  const isPinned = (tab: Tab) => tab.is_open !== 0 && tab.id !== leavingId;
  return before.find(isPinned) ?? after.find(isPinned) ?? tabs.find((tab) => tab.is_general === 1);
}

function applyPinned(ids: Set<string>, pinned: boolean) {
  const state = useStore.getState();
  const next = state.tabs.map((tab) => ids.has(tab.id) ? { ...tab, is_open: pinned ? 1 : 0 } : tab);
  state.setTabs(next);
  if (!pinned && state.activeTabId && ids.has(state.activeTabId)) {
    const neighbour = nearestPinnedTab(next, state.activeTabId);
    if (neighbour) state.setActiveTab(neighbour.id);
  }
}

/** Pin a space to the tab bar or unpin it. Unpinning the space you are on moves you to a pinned one. */
export async function pinSpace(tabId: string, pinned: boolean): Promise<void> {
  await setTabOpen(tabId, pinned);
  applyPinned(new Set([tabId]), pinned);
}

/** Pin or unpin every space inside a galaxy at once. */
export async function pinGalaxy(folderId: string, pinned: boolean): Promise<void> {
  const changed = await setTabFolderPinned(folderId, pinned);
  applyPinned(new Set(changed.map((tab) => tab.id)), pinned);
}
