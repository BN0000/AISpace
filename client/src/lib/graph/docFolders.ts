import type { ContextLink, DocFolder } from '../../types';

/**
 * Document folders are map-only. A filed document is drawn inside its folder
 * card, so its relationships are drawn to the folder instead. The relationships
 * themselves are untouched; these helpers only decide what the map shows.
 */

/** Which folder each document on the map is filed in. Documents not on the map are ignored. */
export function documentFolderIndex(folders: readonly DocFolder[], documentIdsOnMap: ReadonlySet<string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const folder of folders) {
    for (const id of folder.document_ids) if (documentIdsOnMap.has(id)) index.set(id, folder.id);
  }
  return index;
}

export interface FolderEdge {
  id: string;
  source: string;
  target: string;
  /** How many relationships this one line stands for. */
  count: number;
}

/**
 * Split relationships into ones drawn as they are and ones redrawn to a folder.
 * Redrawn lines are merged per source and target, and a relationship between
 * two documents in the same folder is not drawn at all.
 */
export function foldLinks(links: readonly ContextLink[], folderOf: ReadonlyMap<string, string>): { direct: ContextLink[]; folded: FolderEdge[] } {
  const direct: ContextLink[] = [];
  const folded = new Map<string, FolderEdge>();
  for (const link of links) {
    const sourceFolder = folderOf.get(link.source_session_id);
    const targetFolder = folderOf.get(link.target_session_id);
    if (!sourceFolder && !targetFolder) {
      direct.push(link);
      continue;
    }
    const source = sourceFolder ?? link.source_session_id;
    const target = targetFolder ?? link.target_session_id;
    if (source === target) continue;
    const id = `docfolder:${source}->${target}`;
    const existing = folded.get(id);
    if (existing) existing.count += 1;
    else folded.set(id, { id, source, target, count: 1 });
  }
  return { direct, folded: [...folded.values()] };
}

/** The folder whose card is under a point, if any. Folders drawn later sit on top. */
export function folderAt(
  folders: readonly { id: string; x: number; y: number; width: number; height: number }[],
  point: { x: number; y: number },
): string | null {
  for (let i = folders.length - 1; i >= 0; i--) {
    const box = folders[i];
    if (point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height) return box.id;
  }
  return null;
}
