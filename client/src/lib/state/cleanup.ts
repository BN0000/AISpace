/** Shapes and helpers for the System dashboard's Cleanup window. */

export interface CleanupSession {
  id: string;
  name: string;
  tabId: string | null;
  tabName: string | null;
  lastUsedAt: string;
  idleDays: number;
  remote: boolean;
}

export interface CleanupTab {
  id: string;
  name: string;
  lastUsedAt: string;
  idleDays: number;
  sessionIds: string[];
  documents: number;
}

export interface CleanupFolder {
  name: string;
  modifiedAt: string;
  idleDays: number;
}

export interface CleanupCandidates {
  olderThanDays: number;
  generatedAt: string;
  sessions: CleanupSession[];
  tabs: CleanupTab[];
  folders: CleanupFolder[];
}

export interface FolderDetails {
  name: string;
  exists: boolean;
  bytes: number | null;
  checkouts: number;
  unsavedChanges: boolean;
  unpushedCommits: boolean;
  checkFailed: boolean;
}

export interface CleanupSelection {
  tabIds: ReadonlySet<string>;
  sessionIds: ReadonlySet<string>;
  folders: ReadonlySet<string>;
}

export interface CleanupPlan {
  tabIds: string[];
  /** Sessions picked on their own; those inside a picked project go with it. */
  sessionIds: string[];
  folders: string[];
  /** Every session folder that will be deleted, including those of picked projects. */
  allSessionIds: string[];
  count: number;
  bytes: number;
  /** Some sizes are still being measured. */
  bytesPending: boolean;
  risky: number;
}

export const CLEANUP_AGE_CHOICES = [7, 14, 30, 60, 90] as const;

/** The folder may hold work that is not saved anywhere else. */
export function isRisky(details: FolderDetails | undefined): boolean {
  return !!details && (details.unsavedChanges || details.unpushedCommits || details.checkFailed);
}

export function planCleanup(
  candidates: CleanupCandidates,
  selection: CleanupSelection,
  details: ReadonlyMap<string, FolderDetails>,
): CleanupPlan {
  const tabs = candidates.tabs.filter((tab) => selection.tabIds.has(tab.id));
  const inTabs = new Set(tabs.flatMap((tab) => tab.sessionIds));
  const sessionIds = candidates.sessions
    .filter((session) => selection.sessionIds.has(session.id) && !inTabs.has(session.id))
    .map((session) => session.id);
  const folders = candidates.folders
    .filter((folder) => selection.folders.has(folder.name))
    .map((folder) => folder.name);
  const allSessionIds = [...inTabs, ...sessionIds];
  const measured = [...allSessionIds, ...folders];

  let bytes = 0;
  let bytesPending = false;
  let risky = 0;
  for (const name of measured) {
    const info = details.get(name);
    if (!info) {
      bytesPending = true;
      continue;
    }
    if (info.bytes !== null) bytes += info.bytes;
    if (isRisky(info)) risky++;
  }

  return {
    tabIds: tabs.map((tab) => tab.id),
    sessionIds,
    folders,
    allSessionIds,
    count: tabs.length + sessionIds.length + folders.length,
    bytes,
    bytesPending,
    risky,
  };
}

export function formatIdle(days: number): string {
  if (days < 1) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 60) return `${days} days ago`;
  return `${Math.round(days / 30)} months ago`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}
