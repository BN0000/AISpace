import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, ChevronRight, FolderTree, Orbit, Lock, MoreHorizontal,
  Pin, PinOff, Plus, Search, Upload, X,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import IconButton from '../common/IconButton';
import CloseProjectDialog, { requiresProjectCloseChoice } from '../dialogs/CloseProjectDialog';
import {
  CloseTabRequestError, closeTab, createTab, createTabFolder, deleteTabFolder, renameTab,
  setTabFolder, updateTabFolder,
} from '../../lib/api/api';
import { pinGalaxy, pinSpace } from '../../lib/state/pinning';
import type { Tab, TabCloseAction, TabFolder } from '../../types';
import { requestTabsRefresh } from '../../hooks/useWebSocket';
import { isSessionLiveForProjectClose } from '../../lib/sessions/sessionPermissions';
import {
  buildSpaceTree, filterSpaceTree, folderPath, galaxyPinState, isInsideFolder, type TreeNode,
} from '../../lib/graph/spaceTree';

type Item = { kind: 'space'; id: string } | { kind: 'folder'; id: string };
type Menu = { item: Item; x: number; y: number; moving: boolean };
type Draft = { kind: 'space' | 'folder'; parentId: string | null };

const DRAG_TYPE = 'application/x-ai-space-item';

/**
 * Open a space. A pinned space is already in the tab bar; an unpinned one shows
 * as a temporary tab until you leave it, without being pinned.
 */
export function openSpace(tab: Pick<Tab, 'id'>): void {
  useStore.getState().setActiveTab(tab.id);
}

/**
 * A file-system style explorer for spaces. Folders nest; spaces can be pinned
 * (shown in the tab bar) or unpinned (kept here). Deleting a space happens here.
 */
export default function SpaceExplorer() {
  const {
    tabs, tabFolders, activeTabId, sessions, flows, setExplorerOpen, setTabFolders, applyTabClose, setSpaceTransfer, setPatternLibrary,
  } = useStore();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<Item | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftName, setDraftName] = useState('');
  const [dragging, setDragging] = useState<Item | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [selected, setSelected] = useState<Item | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string; name: string; sessionCount: number; flowCount: number; activeFlowCount: number;
  } | null>(null);
  const [deleting, setDeleting] = useState<TabCloseAction | 'plain' | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const tree = useMemo(() => buildSpaceTree(tabFolders, tabs), [tabFolders, tabs]);
  const shown = useMemo(() => filterSpaceTree(tree, query), [tree, query]);
  const searching = query.trim().length > 0;
  const pinnedCount = tabs.filter((tab) => tab.is_open === 1).length;

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const fail = (fallback: string) => (err: unknown) => {
    setError(err instanceof Error ? err.message : fallback);
    requestTabsRefresh();
  };

  const patchFolder = (folder: TabFolder) =>
    setTabFolders(useStore.getState().tabFolders.map((item) => item.id === folder.id ? folder : item));

  const toggleFolder = (folder: TabFolder) => {
    const next = folder.is_collapsed ? 0 : 1;
    patchFolder({ ...folder, is_collapsed: next });
    updateTabFolder(folder.id, { is_collapsed: next }).catch(fail('Could not update galaxy'));
  };

  const expand = (folderId: string | null) => {
    const folders = useStore.getState().tabFolders;
    for (let at = folderId; at;) {
      const folder = folders.find((item) => item.id === at);
      if (!folder) break;
      if (folder.is_collapsed) toggleFolder(folder);
      at = folder.parent_id;
    }
  };

  const startRename = (item: Item) => {
    const name = item.kind === 'space'
      ? tabs.find((tab) => tab.id === item.id)?.name
      : tabFolders.find((folder) => folder.id === item.id)?.name;
    if (!name) return;
    if (item.kind === 'space' && tabs.find((tab) => tab.id === item.id)?.is_general === 1) return;
    setMenu(null);
    setRenaming(item);
    setRenameDraft(name);
  };

  const commitRename = async () => {
    const item = renaming;
    const name = renameDraft.trim();
    setRenaming(null);
    if (!item || !name) return;
    try {
      setError(null);
      if (item.kind === 'space') {
        if (tabs.find((tab) => tab.id === item.id)?.name !== name) await renameTab(item.id, name);
      } else if (tabFolders.find((folder) => folder.id === item.id)?.name !== name) {
        patchFolder(await updateTabFolder(item.id, { name }));
      }
    } catch (err) {
      fail('Rename failed')(err);
    }
  };

  const startDraft = (kind: Draft['kind'], parentId: string | null) => {
    setMenu(null);
    setQuery('');
    expand(parentId);
    setDraft({ kind, parentId });
    setDraftName(kind === 'folder' ? 'New galaxy' : 'New space');
  };

  const commitDraft = async () => {
    const current = draft;
    const name = draftName.trim();
    setDraft(null);
    if (!current || !name) return;
    try {
      setError(null);
      if (current.kind === 'folder') {
        const folder = await createTabFolder(name, current.parentId);
        setTabFolders([...useStore.getState().tabFolders, folder]);
      } else {
        const tab = await createTab(name, undefined, current.parentId);
        useStore.getState().setActiveTab(tab.id);
      }
    } catch (err) {
      fail(current.kind === 'folder' ? 'Could not create galaxy' : 'Could not create space')(err);
    }
  };

  const canDrop = (item: Item, folderId: string | null) => {
    if (item.kind === 'space') {
      const tab = tabs.find((t) => t.id === item.id);
      return !!tab && tab.is_general !== 1 && tab.folder_id !== folderId;
    }
    const folder = tabFolders.find((f) => f.id === item.id);
    if (!folder || folder.parent_id === folderId) return false;
    return folderId === null || !isInsideFolder(folderId, item.id, tabFolders);
  };

  const moveItem = async (item: Item, folderId: string | null) => {
    if (!canDrop(item, folderId)) return;
    setMenu(null);
    try {
      setError(null);
      if (item.kind === 'space') {
        const updated = await setTabFolder(item.id, folderId);
        useStore.getState().setTabs(useStore.getState().tabs.map((tab) =>
          tab.id === updated.id ? { ...tab, folder_id: updated.folder_id } : tab
        ));
      } else {
        patchFolder(await updateTabFolder(item.id, { parent_id: folderId }));
      }
      expand(folderId);
    } catch (err) {
      fail('Could not move')(err);
    }
  };

  const toggleSpacePin = async (tab: Tab) => {
    setMenu(null);
    if (tab.is_general === 1) return;
    const pinned = tab.is_open !== 1;
    try {
      setError(null);
      await pinSpace(tab.id, pinned);
    } catch (err) {
      fail(pinned ? 'Could not pin space' : 'Could not unpin space')(err);
    }
  };

  /** Pin every space in the galaxy, or unpin them all when any is pinned. */
  const toggleGalaxyPin = async (folder: TabFolder) => {
    setMenu(null);
    const state = galaxyPinState(folder.id, useStore.getState().tabs, useStore.getState().tabFolders);
    if (state === 'empty') return;
    const pinned = state === 'unpinned';
    try {
      setError(null);
      await pinGalaxy(folder.id, pinned);
    } catch (err) {
      fail(pinned ? 'Could not pin galaxy' : 'Could not unpin galaxy')(err);
    }
  };

  const removeFolder = async (folder: TabFolder) => {
    setMenu(null);
    try {
      setError(null);
      setTabFolders(await deleteTabFolder(folder.id));
      requestTabsRefresh();
    } catch (err) {
      fail('Could not delete galaxy')(err);
    }
  };

  const performDelete = async (tab: { id: string; name: string; sessionCount: number }, action?: TabCloseAction) => {
    setDeleting(action ?? 'plain');
    try {
      setError(null);
      setDeleteError(null);
      const result = await closeTab(tab.id, action);
      applyTabClose(result);
      setPendingDelete(null);
      if (result.warnings.length > 0) setError(`Space deleted with warnings: ${result.warnings.join(' ')}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not delete space';
      const needsChoice = err instanceof CloseTabRequestError &&
        (err.code === 'session_action_required' || err.code === 'flow_action_required');
      if (action || needsChoice) {
        const spaceFlows = flows.filter((flow) => flow.tab_id === tab.id);
        setPendingDelete({
          id: tab.id,
          name: tab.name,
          sessionCount: err instanceof CloseTabRequestError && err.sessionCount !== undefined
            ? err.sessionCount : tab.sessionCount,
          flowCount: err instanceof CloseTabRequestError && err.flowCount !== undefined
            ? err.flowCount : spaceFlows.length,
          activeFlowCount: err instanceof CloseTabRequestError && err.activeFlowIds
            ? err.activeFlowIds.length
            : spaceFlows.filter((flow) => flow.status === 'running' || flow.status === 'paused').length,
        });
        setDeleteError(message);
      } else {
        setError(message);
      }
    } finally {
      setDeleting(null);
    }
  };

  const requestDelete = (tab: Tab) => {
    setMenu(null);
    setError(null);
    setDeleteError(null);
    const spaceFlows = flows.filter((flow) => flow.tab_id === tab.id);
    const activeFlowCount = spaceFlows.filter(
      (flow) => flow.status === 'running' || flow.status === 'paused'
    ).length;
    if (requiresProjectCloseChoice(tab.session_count, activeFlowCount)) {
      setPendingDelete({
        id: tab.id, name: tab.name, sessionCount: tab.session_count,
        flowCount: spaceFlows.length, activeFlowCount,
      });
      return;
    }
    if (!window.confirm(`Delete the space "${tab.name}"? It has no sessions.`)) return;
    void performDelete({ id: tab.id, name: tab.name, sessionCount: tab.session_count });
  };

  const onRowKey = (event: React.KeyboardEvent, item: Item, open: () => void) => {
    if (event.key === 'F2') { event.preventDefault(); startRename(item); }
    if (event.key === 'Enter') { event.preventDefault(); open(); }
    if (event.key === 'Delete' && item.kind === 'folder') {
      const folder = tabFolders.find((f) => f.id === item.id);
      if (folder) void removeFolder(folder);
    }
  };

  const dragProps = (item: Item, draggable: boolean) => ({
    draggable,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
      event.dataTransfer.setData('text/plain', item.id);
      setDragging(item);
    },
    onDragEnd: () => { setDragging(null); setDropOn(null); },
  });

  const dropProps = (folderId: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!dragging || !canDrop(dragging, folderId)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      setDropOn(folderId ?? 'root');
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropOn(null);
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const raw = event.dataTransfer.getData(DRAG_TYPE);
      const item = dragging ?? (raw ? JSON.parse(raw) as Item : null);
      setDragging(null);
      setDropOn(null);
      if (item) void moveItem(item, folderId);
    },
  });

  const renameInput = (
    <input
      autoFocus
      aria-label="New name"
      value={renameDraft}
      onChange={(event) => setRenameDraft(event.target.value)}
      onBlur={() => void commitRename()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') void commitRename();
        if (event.key === 'Escape') setRenaming(null);
      }}
      onClick={(event) => event.stopPropagation()}
      className="min-w-0 flex-1 rounded border border-canvas-accent bg-canvas-bg px-1 text-xs text-canvas-text focus:outline-none"
    />
  );

  const draftRow = (parentId: string | null, depth: number) => draft && draft.parentId === parentId && (
    <div className="flex items-center gap-1.5 py-1 pr-2" style={{ paddingLeft: 8 + depth * 14 + 14 }}>
      {draft.kind === 'folder'
        ? <Orbit size={13} className="shrink-0 text-canvas-accent" />
        : <span className="h-2 w-2 shrink-0 rounded-full bg-canvas-accent" />}
      <input
        autoFocus
        aria-label={draft.kind === 'folder' ? 'Galaxy name' : 'Space name'}
        value={draftName}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraftName(event.target.value)}
        onBlur={() => void commitDraft()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void commitDraft();
          if (event.key === 'Escape') setDraft(null);
        }}
        className="min-w-0 flex-1 rounded border border-canvas-accent bg-canvas-bg px-1 text-xs text-canvas-text focus:outline-none"
      />
    </div>
  );

  const renderNode = (node: TreeNode): React.ReactNode => {
    if (node.kind === 'folder') {
      const { folder } = node;
      const item: Item = { kind: 'folder', id: folder.id };
      const expanded = searching || !folder.is_collapsed;
      const isRenaming = renaming?.kind === 'folder' && renaming.id === folder.id;
      const isSelected = selected?.kind === 'folder' && selected.id === folder.id;
      const pinState = galaxyPinState(folder.id, tabs, tabFolders);
      return (
        <div key={folder.id} role="treeitem" aria-expanded={expanded} aria-selected={isSelected}>
          <div
            {...dragProps(item, !isRenaming)}
            {...dropProps(folder.id)}
            data-explorer-folder={folder.id}
            tabIndex={0}
            onClick={() => { setSelected(item); toggleFolder(folder); }}
            onDoubleClick={(event) => { event.preventDefault(); startRename(item); }}
            onKeyDown={(event) => onRowKey(event, item, () => toggleFolder(folder))}
            onContextMenu={(event) => {
              event.preventDefault();
              setSelected(item);
              setMenu({ item, x: event.clientX, y: event.clientY, moving: false });
            }}
            className={`group flex cursor-pointer items-center gap-1.5 rounded py-1 pr-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-canvas-accent
              ${dropOn === folder.id ? 'bg-canvas-accent/25 ring-1 ring-canvas-accent' : isSelected ? 'bg-canvas-surface' : 'hover:bg-canvas-surface/60'}
              ${dragging?.id === folder.id ? 'opacity-50' : ''}`}
            style={{ paddingLeft: 8 + node.depth * 14 }}
            title="Click to open or close; drag spaces or galaxies here; right-click for more"
          >
            {expanded ? <ChevronDown size={12} className="shrink-0 text-canvas-muted" /> : <ChevronRight size={12} className="shrink-0 text-canvas-muted" />}
            <Orbit size={13} className="shrink-0 text-canvas-accent" />
            {isRenaming ? renameInput : <span className="min-w-0 flex-1 truncate text-canvas-text">{folder.name}</span>}
            {pinState !== 'empty' && (
              <IconButton
                onClick={(event) => { event.stopPropagation(); void toggleGalaxyPin(folder); }}
                aria-pressed={pinState !== 'unpinned'}
                data-galaxy-pin={folder.id}
                className={`rounded p-0.5 ${pinState === 'unpinned'
                  ? 'text-canvas-muted opacity-0 hover:text-canvas-text group-hover:opacity-100 touch:opacity-100'
                  : pinState === 'partly' ? 'text-canvas-accent/60 hover:text-canvas-text' : 'text-canvas-accent hover:text-canvas-text'}`}
                tooltip={pinState === 'unpinned'
                  ? `Pin galaxy ${folder.name}: show all its spaces in the tab bar`
                  : `Unpin galaxy ${folder.name}: take all its spaces off the tab bar${pinState === 'partly' ? ' (some are pinned now)' : ''}`}
              >
                {pinState === 'unpinned' ? <Pin size={11} /> : <Pin size={11} className="fill-current" />}
              </IconButton>
            )}
            <span className="text-[10px] text-canvas-muted">{node.spaceCount}</span>
            <IconButton
              onClick={(event) => {
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                setSelected(item);
                setMenu({ item, x: rect.left, y: rect.bottom, moving: false });
              }}
              className="rounded p-0.5 text-canvas-muted opacity-0 hover:text-canvas-text group-hover:opacity-100 touch:opacity-100"
              tooltip={`More for ${folder.name}`}
            >
              <MoreHorizontal size={12} />
            </IconButton>
          </div>
          {expanded && (
            <div role="group">
              {draftRow(folder.id, node.depth + 1)}
              {node.children.map(renderNode)}
              {node.children.length === 0 && !(draft?.parentId === folder.id) && (
                <div className="py-0.5 text-[10px] italic text-canvas-muted" style={{ paddingLeft: 8 + (node.depth + 1) * 14 + 14 }}>
                  Empty
                </div>
              )}
            </div>
          )}
        </div>
      );
    }

    const { tab } = node;
    const item: Item = { kind: 'space', id: tab.id };
    const general = tab.is_general === 1;
    const isOpen = tab.is_open === 1;
    const active = tab.id === activeTabId;
    const isRenaming = renaming?.kind === 'space' && renaming.id === tab.id;
    const open = () => { setSelected(item); openSpace(tab); };
    return (
      <div
        key={tab.id}
        role="treeitem"
        aria-selected={active}
        aria-current={active ? 'page' : undefined}
        data-explorer-space={tab.id}
        {...dragProps(item, !general && !isRenaming)}
        {...dropProps(tab.folder_id)}
        tabIndex={0}
        onClick={open}
        onDoubleClick={(event) => { event.preventDefault(); startRename(item); }}
        onKeyDown={(event) => onRowKey(event, item, open)}
        onContextMenu={(event) => {
          event.preventDefault();
          setSelected(item);
          setMenu({ item, x: event.clientX, y: event.clientY, moving: false });
        }}
        className={`group flex cursor-pointer items-center gap-1.5 rounded py-1 pr-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-canvas-accent
          ${active ? 'bg-canvas-accent/15 text-canvas-text' : 'hover:bg-canvas-surface/60'}
          ${dragging?.id === tab.id ? 'opacity-50' : ''}`}
        style={{ paddingLeft: 8 + node.depth * 14 + 14 }}
        title={isOpen ? 'Pinned to the tab bar. Click to switch to it.' : 'Not pinned. Click to open it; pin it to keep it in the tab bar.'}
      >
        {general ? (
          <span className="flex w-4 shrink-0 justify-center" aria-label="Always pinned"><Lock size={10} className="opacity-60" /></span>
        ) : (
          <IconButton
            onClick={(event) => { event.stopPropagation(); void toggleSpacePin(tab); }}
            aria-pressed={isOpen}
            data-space-pin={tab.id}
            className={`flex w-4 shrink-0 justify-center rounded ${isOpen ? 'text-canvas-accent hover:text-canvas-text' : 'text-canvas-muted opacity-40 hover:text-canvas-text hover:opacity-100'}`}
            tooltip={isOpen ? `Unpin ${tab.name} from the tab bar` : `Pin ${tab.name} to the tab bar`}
          >
            <Pin size={10} className={isOpen ? 'fill-current' : ''} />
          </IconButton>
        )}
        {isRenaming ? renameInput : (
          <span className={`min-w-0 flex-1 truncate ${isOpen ? 'text-canvas-text' : 'text-canvas-muted'}`}>{tab.name}</span>
        )}
        {searching && tab.folder_id && (
          <span className="max-w-24 truncate text-[10px] text-canvas-muted">{folderPath(tab.folder_id, tabFolders).join(' / ')}</span>
        )}
        {tab.session_count > 0 && <span className="text-[10px] text-canvas-muted">{tab.session_count}</span>}
        <IconButton
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setSelected(item);
            setMenu({ item, x: rect.left, y: rect.bottom, moving: false });
          }}
          className="rounded p-0.5 text-canvas-muted opacity-0 hover:text-canvas-text group-hover:opacity-100 touch:opacity-100"
          tooltip={`More for ${tab.name}`}
        >
          <MoreHorizontal size={12} />
        </IconButton>
      </div>
    );
  };

  const menuItem = (label: string, onClick: () => void, danger = false) => (
    <button
      key={label}
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`block w-full rounded px-2 py-1 text-left text-xs ${danger ? 'text-red-300 hover:bg-red-500/15' : 'text-canvas-text hover:bg-canvas-surface'}`}
    >
      {label}
    </button>
  );

  const renderMenu = () => {
    if (!menu) return null;
    const { item } = menu;
    const tab = item.kind === 'space' ? tabs.find((t) => t.id === item.id) : undefined;
    const folder = item.kind === 'folder' ? tabFolders.find((f) => f.id === item.id) : undefined;
    if (!tab && !folder) return null;
    const left = Math.min(menu.x, window.innerWidth - 230);
    const top = Math.min(menu.y, window.innerHeight - 260);
    let body: React.ReactNode;
    if (menu.moving) {
      const targets = [{ id: null as string | null, label: 'Top level', depth: 0 }].concat(
        flattenFolders(tabFolders).map(({ folder: f, depth }) => ({ id: f.id, label: f.name, depth: depth + 1 }))
      ).filter((target) => canDrop(item, target.id));
      body = (
        <>
          <div className="px-2 pb-1 text-[10px] uppercase tracking-wide text-canvas-muted">Move to</div>
          <div className="max-h-56 overflow-y-auto">
            {targets.length === 0 && <div className="px-2 py-1 text-xs text-canvas-muted">No other place</div>}
            {targets.map((target) => (
              <button
                key={target.id ?? 'root'}
                type="button"
                role="menuitem"
                onClick={() => void moveItem(item, target.id)}
                className="flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs text-canvas-text hover:bg-canvas-surface"
                style={{ paddingLeft: 8 + target.depth * 12 }}
              >
                {target.id ? <Orbit size={11} className="shrink-0 text-canvas-accent" /> : <FolderTree size={11} className="shrink-0 text-canvas-muted" />}
                <span className="truncate">{target.label}</span>
              </button>
            ))}
          </div>
        </>
      );
    } else if (tab) {
      const general = tab.is_general === 1;
      body = [
        menuItem(tab.is_open === 1 ? 'Switch to' : 'Open', () => { setMenu(null); openSpace(tab); }),
        !general && menuItem(tab.is_open === 1 ? 'Unpin from tab bar' : 'Pin to tab bar', () => void toggleSpacePin(tab)),
        !general && menuItem('Rename', () => startRename(item)),
        !general && menuItem('Move to…', () => setMenu({ ...menu, moving: true })),
        menuItem('Export to file…', () => { setMenu(null); setSpaceTransfer({ mode: 'export', tabId: tab.id }); }),
        !general && menuItem('Delete space…', () => requestDelete(tab), true),
      ];
    } else if (folder) {
      body = [
        menuItem('New space here', () => startDraft('space', folder.id)),
        menuItem('New galaxy here', () => startDraft('folder', folder.id)),
        menuItem('Import space here…', () => { setMenu(null); setSpaceTransfer({ mode: 'import', folderId: folder.id }); }),
        menuItem('New space from a pattern…', () => { setMenu(null); setPatternLibrary({ target: 'new', folderId: folder.id }); }),
        ...(() => {
          const pinState = galaxyPinState(folder.id, tabs, tabFolders);
          if (pinState === 'empty') return [];
          return [pinState === 'unpinned'
            ? menuItem('Pin galaxy to tab bar', () => void toggleGalaxyPin(folder))
            : menuItem('Unpin galaxy from tab bar', () => void toggleGalaxyPin(folder))];
        })(),
        menuItem('Rename', () => startRename(item)),
        menuItem('Move to…', () => setMenu({ ...menu, moving: true })),
        menuItem('Delete galaxy (keeps what is inside)', () => void removeFolder(folder), true),
      ];
    }
    return (
      <div
        ref={menuRef}
        role="menu"
        aria-label={tab ? `Actions for ${tab.name}` : `Actions for ${folder!.name}`}
        className="fixed z-[90] w-56 rounded-lg border border-canvas-border bg-canvas-bg p-1 shadow-2xl"
        style={{ left, top }}
      >
        {body}
      </div>
    );
  };

  return (
    <aside
      data-testid="space-explorer"
      aria-label="Space explorer"
      className="absolute inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col border-r border-canvas-border bg-canvas-bg/95 shadow-2xl backdrop-blur"
    >
      <div className="flex items-center gap-1 border-b border-canvas-border px-2 py-2">
        <FolderTree size={14} className="text-canvas-accent" />
        <h2 className="flex-1 text-xs font-semibold text-canvas-text">Spaces</h2>
        <span className="mr-1 text-[10px] text-canvas-muted" title="Pinned to the tab bar / all spaces">
          {pinnedCount}/{tabs.length} pinned
        </span>
        <IconButton onClick={() => startDraft('space', null)} className="rounded p-1 text-canvas-muted hover:text-canvas-text" tooltip="New space">
          <Plus size={13} />
        </IconButton>
        <IconButton onClick={() => startDraft('folder', null)} className="rounded p-1 text-canvas-muted hover:text-canvas-text" tooltip="New galaxy">
          <Orbit size={13} />
        </IconButton>
        <IconButton onClick={() => setSpaceTransfer({ mode: 'import', folderId: null })} className="rounded p-1 text-canvas-muted hover:text-canvas-text" tooltip="Import space from a file">
          <Upload size={13} />
        </IconButton>
        <IconButton onClick={() => setExplorerOpen(false)} className="rounded p-1 text-canvas-muted hover:text-canvas-text" tooltip="Close explorer">
          <X size={13} />
        </IconButton>
      </div>

      <div className="border-b border-canvas-border px-2 py-1.5">
        <label className="flex items-center gap-1.5 rounded-md border border-canvas-border bg-canvas-surface/50 px-2 py-1 focus-within:border-canvas-accent">
          <Search size={12} className="text-canvas-muted" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }}
            placeholder="Find a space or galaxy"
            aria-label="Find a space or galaxy"
            className="min-w-0 flex-1 bg-transparent text-xs text-canvas-text placeholder:text-canvas-muted focus:outline-none"
          />
        </label>
      </div>

      {error && (
        <div role="alert" className="mx-2 mt-2 flex items-start gap-1 rounded bg-red-500/10 px-2 py-1 text-[11px] text-red-300">
          <span className="flex-1">{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setError(null)}><X size={11} /></button>
        </div>
      )}

      <div
        role="tree"
        aria-label="Spaces and galaxies"
        {...dropProps(null)}
        className={`min-h-0 flex-1 overflow-y-auto px-1 py-1 ${dropOn === 'root' ? 'bg-canvas-accent/10' : ''}`}
      >
        {draftRow(null, 0)}
        {shown.map(renderNode)}
        {shown.length === 0 && (
          <div className="px-3 py-4 text-center text-xs text-canvas-muted">
            {searching ? 'Nothing matches.' : 'No spaces yet.'}
          </div>
        )}
      </div>

      <div className="border-t border-canvas-border px-3 py-1.5 text-[10px] leading-relaxed text-canvas-muted">
        Filled pin = in the tab bar. Click a pin to pin or unpin. Drag to move. Double-click or F2 to rename.
      </div>

      {renderMenu()}

      {pendingDelete && (
        <CloseProjectDialog
          projectName={pendingDelete.name}
          sessionCount={pendingDelete.sessionCount}
          flowCount={pendingDelete.flowCount}
          activeFlowCount={pendingDelete.activeFlowCount}
          liveSessionCount={sessions.filter(
            (session) => session.tab_id === pendingDelete.id && isSessionLiveForProjectClose(session)
          ).length}
          busyAction={deleting && deleting !== 'plain' ? deleting : null}
          error={deleteError}
          verb="delete"
          onChoose={(action) => void performDelete(
            { id: pendingDelete.id, name: pendingDelete.name, sessionCount: pendingDelete.sessionCount },
            action
          )}
          onCancel={() => {
            if (deleting) return;
            setPendingDelete(null);
            setDeleteError(null);
          }}
        />
      )}
    </aside>
  );
}

/** Every folder in tree order with its depth, for the "Move to" list. */
export function flattenFolders(folders: TabFolder[]): { folder: TabFolder; depth: number }[] {
  const out: { folder: TabFolder; depth: number }[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      out.push({ folder: node.folder, depth: node.depth });
      walk(node.children);
    }
  };
  walk(buildSpaceTree(folders, []));
  return out;
}
