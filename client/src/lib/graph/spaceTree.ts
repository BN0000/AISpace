import type { Tab, TabFolder } from '../../types';

export interface FolderNode {
  kind: 'folder';
  folder: TabFolder;
  depth: number;
  children: TreeNode[];
  /** Spaces anywhere below this folder. */
  spaceCount: number;
}

export interface SpaceNode {
  kind: 'space';
  tab: Tab;
  depth: number;
}

export type TreeNode = FolderNode | SpaceNode;

const byPosition = <T extends { position: number; created_at: string }>(a: T, b: T) =>
  a.position - b.position || a.created_at.localeCompare(b.created_at);

/**
 * Build the explorer tree: General first, then folders, then loose spaces.
 * A folder whose parent is missing (or that sits in a loop) shows at the top
 * level so nothing is ever hidden.
 */
export function buildSpaceTree(folders: TabFolder[], tabs: Tab[]): TreeNode[] {
  const known = new Set(folders.map((folder) => folder.id));
  const parentOf = (folder: TabFolder) => {
    if (!folder.parent_id || !known.has(folder.parent_id)) return null;
    // Guard against a loop in stored data: the folder then goes to the top.
    const seen = new Set([folder.id]);
    for (let at: string | null = folder.parent_id; at;) {
      if (seen.has(at)) return null;
      seen.add(at);
      at = folders.find((item) => item.id === at)?.parent_id ?? null;
      if (at && !known.has(at)) break;
    }
    return folder.parent_id;
  };

  const childFolders = new Map<string | null, TabFolder[]>();
  for (const folder of [...folders].sort(byPosition)) {
    const parent = parentOf(folder);
    childFolders.set(parent, [...(childFolders.get(parent) ?? []), folder]);
  }
  const childTabs = new Map<string | null, Tab[]>();
  for (const tab of tabs) {
    const parent = tab.folder_id && known.has(tab.folder_id) ? tab.folder_id : null;
    childTabs.set(parent, [...(childTabs.get(parent) ?? []), tab]);
  }

  const build = (parent: string | null, depth: number): TreeNode[] => {
    const folderNodes: FolderNode[] = (childFolders.get(parent) ?? []).map((folder) => {
      const children = build(folder.id, depth + 1);
      const spaceCount = children.reduce(
        (sum, child) => sum + (child.kind === 'space' ? 1 : child.spaceCount),
        0
      );
      return { kind: 'folder', folder, depth, children, spaceCount };
    });
    const spaces = [...(childTabs.get(parent) ?? [])].sort(
      (a, b) => b.is_general - a.is_general || byPosition(a, b)
    );
    const general = spaces.filter((tab) => tab.is_general === 1);
    const rest = spaces.filter((tab) => tab.is_general !== 1);
    const toNode = (tab: Tab): SpaceNode => ({ kind: 'space', tab, depth });
    return [...general.map(toNode), ...folderNodes, ...rest.map(toNode)];
  };
  return build(null, 0);
}

/**
 * Keep spaces whose name matches, and every folder on the way to them. A
 * folder whose own name matches keeps everything inside it.
 */
export function filterSpaceTree(nodes: TreeNode[], query: string): TreeNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'space') {
      if (node.tab.name.toLowerCase().includes(needle)) out.push(node);
      continue;
    }
    if (node.folder.name.toLowerCase().includes(needle)) {
      out.push(node);
      continue;
    }
    const children = filterSpaceTree(node.children, query);
    if (children.length > 0) out.push({ ...node, children });
  }
  return out;
}

/** The top-level folder a folder sits under (itself when it is top level). */
export function rootFolderId(folderId: string | null, folders: TabFolder[]): string | null {
  if (!folderId) return null;
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  let at = byId.get(folderId);
  if (!at) return null;
  const seen = new Set<string>();
  while (at.parent_id && byId.has(at.parent_id) && !seen.has(at.id)) {
    seen.add(at.id);
    at = byId.get(at.parent_id)!;
  }
  return at.id;
}

/** Folder names from the top down to this folder, e.g. ["Work", "Team"]. */
export function folderPath(folderId: string | null, folders: TabFolder[]): string[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let at = folderId ? byId.get(folderId) : undefined; at && !seen.has(at.id);) {
    seen.add(at.id);
    names.unshift(at.name);
    at = at.parent_id ? byId.get(at.parent_id) : undefined;
  }
  return names;
}

/** True when `folderId` is `ancestorId` or sits anywhere inside it. */
export function isInsideFolder(folderId: string | null, ancestorId: string, folders: TabFolder[]): boolean {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  for (let at = folderId; at && !seen.has(at);) {
    if (at === ancestorId) return true;
    seen.add(at);
    at = byId.get(at)?.parent_id ?? null;
  }
  return false;
}

export type GalaxyPinState = 'pinned' | 'partly' | 'unpinned' | 'empty';

/**
 * A galaxy is pinned when every space inside it (at any depth) is pinned to
 * the tab bar, and unpinned when none is.
 */
export function galaxyPinState(folderId: string, tabs: Tab[], folders: TabFolder[]): GalaxyPinState {
  const inside = tabs.filter((tab) => tab.is_general !== 1 && isInsideFolder(tab.folder_id, folderId, folders));
  if (inside.length === 0) return 'empty';
  const pinned = inside.filter((tab) => tab.is_open !== 0).length;
  if (pinned === inside.length) return 'pinned';
  return pinned === 0 ? 'unpinned' : 'partly';
}
