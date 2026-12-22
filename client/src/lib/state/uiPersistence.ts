/**
 * Small localStorage-backed persistence for UI selections that should survive a
 * page refresh. Everything here is best-effort: storage can be unavailable
 * (private browsing, disabled cookies) or absent entirely (tests running under
 * Node), so every access is guarded and failures fall back to "nothing stored".
 */

// Keep the established key so rebranding does not reset the selected project.
const ACTIVE_TAB_KEY = 'ai-graph.activeTabId';

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readPersistedActiveTabId(): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const value = storage.getItem(ACTIVE_TAB_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export function persistActiveTabId(id: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (id) storage.setItem(ACTIVE_TAB_KEY, id);
    else storage.removeItem(ACTIVE_TAB_KEY);
  } catch {
    // Storage is full or unavailable; the tab selection simply won't persist.
  }
}

/**
 * Pick which tab should be active given the tabs that actually exist.
 *
 * Preference order: the tab already active in memory, then the tab remembered
 * from a previous visit, then General, then the first tab. The remembered tab
 * is what makes a refresh land back where the user was.
 */
export function resolveActiveTabId(
  tabs: readonly { id: string; is_general: number }[],
  currentActiveTabId: string | null,
  persistedTabId: string | null = readPersistedActiveTabId()
): string | null {
  if (currentActiveTabId && tabs.some((tab) => tab.id === currentActiveTabId)) {
    return currentActiveTabId;
  }
  if (persistedTabId && tabs.some((tab) => tab.id === persistedTabId)) {
    return persistedTabId;
  }
  return tabs.find((tab) => tab.is_general === 1)?.id ?? tabs[0]?.id ?? null;
}

/** Read a small JSON UI preference, falling back when absent or malformed. */
export function readUiPreference<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  const storage = getStorage();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writeUiPreference(key: string, value: unknown): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (value === null || value === undefined) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // Preferences are best effort.
  }
}

const MAP_MODE_KEY = 'ai-space.mapMode';

/** The map view the user picked last: the 2D canvas (default) or the 3D view. */
export function readPersistedMapMode(): '2d' | '3d' {
  const storage = getStorage();
  try {
    return storage?.getItem(MAP_MODE_KEY) === '3d' ? '3d' : '2d';
  } catch {
    return '2d';
  }
}

export function persistMapMode(mode: '2d' | '3d'): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(MAP_MODE_KEY, mode);
  } catch {
    // Storage unavailable; the view falls back to 2D next time.
  }
}
