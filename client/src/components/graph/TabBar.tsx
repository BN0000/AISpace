import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, FolderTree, Orbit, Lock, Plus, Settings2,
  FileText, LayoutTemplate, Trash2, X, Shapes, Pin, PinOff,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import IconButton from '../common/IconButton';
import TabNoteDialog from '../dialogs/TabNoteDialog';
import TabFolderMenu from './TabFolderMenu';
import {
  createTab, renameTab, reorderTabs, deleteProjectTemplate,
  updateTabNote, fetchTabFolders, updateTabFolder, deleteTabFolder,
  setTabFolder,
} from '../../lib/api/api';
import { pinGalaxy, pinSpace } from '../../lib/state/pinning';
import type { Tab, TabFolder } from '../../types';
import { requestTabsRefresh } from '../../hooks/useWebSocket';
import { rootFolderId } from '../../lib/graph/spaceTree';

type DropSide = 'before' | 'after';

/**
 * Tabs are the pinned spaces. Every space lives in the space explorer; the tab
 * bar shows only the pinned ones, so unpinning never deletes anything. An
 * unpinned space you open shows as a temporary tab until you leave it.
 *
 * General is created by the server and is deliberately fixed: it cannot be
 * renamed or unpinned, because it is the fallback for sessions the user keeps
 * when another space is deleted.
 */
export default function TabBar() {
  const {
    tabs: allTabs, projectTemplates, activeTabId, setTabs, setActiveTab,
    setShowTabSettings, showTabSettings, tabFolders: folders, setTabFolders: setFolders,
    explorerOpen, setExplorerOpen,
  } = useStore();
  const tabs = useMemo(() => allTabs.filter((tab) => tab.is_open !== 0), [allTabs]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; side: DropSide } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createName, setCreateName] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState('');
  const [openFolder, setOpenFolder] = useState<{ id: string; anchor: { left: number; bottom: number }; focusFirst: boolean } | null>(null);
  const folderButtons = useRef(new Map<string, HTMLButtonElement>());
  const [noteTab, setNoteTab] = useState<Tab | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);

  // Keep the chosen tab in view when the strip scrolls sideways on small screens.
  useEffect(() => {
    if (!activeTabId) return;
    document.querySelector(`[data-tab-id="${activeTabId.replace(/"/g, "")}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  useEffect(() => {
    let cancelled = false;
    fetchTabFolders()
      .then((items) => {
        if (!cancelled) setFolders(items);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load galaxies');
      });
    return () => { cancelled = true; };
  }, [setFolders]);

  // An unpinned space you are looking at (opened from the explorer, search or a link)
  // shows as a temporary tab; it does not pin itself.
  const previewTab = allTabs.find((tab) => tab.id === activeTabId && tab.is_open === 0) ?? null;

  // A chip per top-level folder that holds a pinned tab anywhere inside it.
  const tabsByFolder = useMemo(() => {
    const map = new Map<string, Tab[]>();
    for (const tab of tabs) {
      const root = rootFolderId(tab.folder_id, folders);
      if (!root) continue;
      map.set(root, [...(map.get(root) ?? []), tab]);
    }
    return map;
  }, [tabs, folders]);

  const looseTabs = tabs.filter((tab) => !rootFolderId(tab.folder_id, folders));
  const chipFolders = folders.filter((folder) => tabsByFolder.has(folder.id));

  const commit = async (id: string) => {
    const next = draft.trim();
    setEditingId(null);
    const tab = allTabs.find((t) => t.id === id);
    if (!next || !tab || next === tab.name) return;
    try {
      await renameTab(id, next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed');
    }
  };

  const commitFolder = async (id: string) => {
    const next = folderDraft.trim();
    setEditingFolderId(null);
    const folder = folders.find((item) => item.id === id);
    if (!next || !folder || next === folder.name) return;
    try {
      setError(null);
      const updated = await updateTabFolder(id, { name: next });
      setFolders(useStore.getState().tabFolders.map((item) => item.id === id ? updated : item));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename galaxy');
    }
  };

  const saveNote = async (note: string | null) => {
    if (!noteTab) return;
    setSavingNote(true);
    setNoteError(null);
    try {
      const updated = await updateTabNote(noteTab.id, note);
      setTabs(tabs.map((tab) => tab.id === updated.id ? { ...tab, note: updated.note } : tab));
      setNoteTab(null);
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : 'Could not save note');
    } finally {
      setSavingNote(false);
    }
  };

  /** Unpin the tab only. The space stays in the explorer and can be opened or pinned again. */
  const requestClose = async (tab: Tab) => {
    if (tab.is_general === 1) return;
    setClosingId(tab.id);
    try {
      setError(null);
      await pinSpace(tab.id, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unpin tab');
    } finally {
      setClosingId(null);
    }
  };

  const pinPreview = async (tab: Tab) => {
    try {
      setError(null);
      await pinSpace(tab.id, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pin space');
    }
  };

  const unpinFolder = async (folderId: string) => {
    try {
      setError(null);
      await pinGalaxy(folderId, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unpin galaxy');
    }
  };

  const nextProjectName = () => {
    const taken = new Set(allTabs.map((t) => t.name));
    let n = allTabs.length;
    let name = `Project ${n}`;
    while (taken.has(name)) name = `Project ${++n}`;
    return name;
  };

  const add = () => {
    setCreateName(nextProjectName());
    setTemplateId('');
    setError(null);
    setShowCreate(true);
  };

  const create = async () => {
    const name = createName.trim();
    if (!name) return;
    setCreating(true);
    try {
      setError(null);
      const created = await createTab(name, templateId || undefined);
      setActiveTab(created.id);
      setShowCreate(false);
      if (!templateId) {
        setEditingId(created.id);
        setDraft(created.name);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create tab');
    } finally {
      setCreating(false);
    }
  };

  const removeFolder = async (id: string) => {
    try {
      setError(null);
      const parent = folders.find((folder) => folder.id === id)?.parent_id ?? null;
      const remaining = await deleteTabFolder(id);
      setFolders(remaining);
      setTabs(useStore.getState().tabs.map((tab) => tab.folder_id === id ? { ...tab, folder_id: parent } : tab));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete galaxy');
    }
  };

  const closeFolderMenu = useCallback((returnFocus: boolean) => {
    setOpenFolder((current) => {
      if (current && returnFocus) folderButtons.current.get(current.id)?.focus();
      return null;
    });
  }, []);

  // Keep the open menu under its folder when the tab bar scrolls; close it once the folder is out of view.
  const followFolderMenu = (strip: HTMLElement) => {
    if (!openFolder) return;
    const rect = folderButtons.current.get(openFolder.id)?.parentElement?.getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    if (!rect || rect.right <= bounds.left || rect.left >= bounds.right) {
      closeFolderMenu(false);
      return;
    }
    if (rect.left === openFolder.anchor.left && rect.bottom === openFolder.anchor.bottom) return;
    setOpenFolder({ ...openFolder, anchor: { left: rect.left, bottom: rect.bottom }, focusFirst: false });
  };

  const toggleFolderMenu = (folder: TabFolder, focusFirst: boolean) => {
    if (openFolder?.id === folder.id) {
      closeFolderMenu(false);
      return;
    }
    const rect = folderButtons.current.get(folder.id)?.parentElement?.getBoundingClientRect();
    if (!rect) return;
    setOpenFolder({ id: folder.id, anchor: { left: rect.left, bottom: rect.bottom }, focusFirst });
  };

  const removeTemplate = async (id: string) => {
    try {
      await deleteProjectTemplate(id);
      if (templateId === id) setTemplateId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete template');
    }
  };

  const clearDragState = () => {
    setDraggingId(null);
    setDropTarget(null);
  };

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab || tab.is_general === 1 || editingId === id) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
    setDraggingId(id);
    setError(null);
  };

  const dropSideFor = (e: React.DragEvent<HTMLDivElement>, isGeneral: boolean): DropSide => {
    if (isGeneral) return 'after';
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, id: string, isGeneral: boolean) => {
    if (!draggingId || draggingId === id) return;
    const dragged = tabs.find((tab) => tab.id === draggingId);
    if (!dragged || dragged.is_general === 1) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const side = dropSideFor(e, isGeneral);
    setDropTarget((current) =>
      current?.id === id && current.side === side ? current : { id, side }
    );
  };

  const updateDraggedTabFolder = async (sourceId: string, folderId: string | null) => {
    const source = allTabs.find((tab) => tab.id === sourceId);
    if (!source || source.folder_id === folderId) return;
    const updated = await setTabFolder(sourceId, folderId);
    setTabs(useStore.getState().tabs.map((tab) =>
      tab.id === updated.id ? { ...tab, folder_id: updated.folder_id } : tab
    ));
  };

  const handleDrop = async (
    e: React.DragEvent<HTMLDivElement>,
    targetId: string,
    isGeneral: boolean
  ) => {
    e.preventDefault();
    const sourceId = draggingId || e.dataTransfer.getData('text/plain');
    const side = dropTarget?.id === targetId ? dropTarget.side : dropSideFor(e, isGeneral);
    clearDragState();
    setOpenFolder(null);

    if (!sourceId || sourceId === targetId) return;
    const source = tabs.find((tab) => tab.id === sourceId);
    const target = tabs.find((tab) => tab.id === targetId);
    if (!source || !target || source.is_general === 1) return;

    // Reorder the full list so closed spaces keep their place.
    const withoutSource = allTabs.filter((tab) => tab.id !== sourceId);
    const targetIndex = withoutSource.findIndex((tab) => tab.id === targetId);
    if (targetIndex < 0) return;

    const nextTabs = [...withoutSource];
    nextTabs.splice(targetIndex + (side === 'after' ? 1 : 0), 0, source);
    if (nextTabs[0]?.is_general !== 1) return;

    try {
      setError(null);
      setTabs(nextTabs);
      await reorderTabs(nextTabs.map((tab) => tab.id));
      await updateDraggedTabFolder(sourceId, target.is_general === 1 ? null : target.folder_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reorder tabs');
      requestTabsRefresh();
    }
  };

  const handleFolderDrop = async (e: React.DragEvent<HTMLDivElement>, folderId: string) => {
    e.preventDefault();
    const sourceId = draggingId || e.dataTransfer.getData('text/plain');
    clearDragState();
    setOpenFolder(null);
    if (!sourceId) return;
    // Already somewhere inside this folder: leave it where it is.
    const source = allTabs.find((tab) => tab.id === sourceId);
    if (source && rootFolderId(source.folder_id, folders) === folderId) return;
    try {
      setError(null);
      await updateDraggedTabFolder(sourceId, folderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move tab into galaxy');
      requestTabsRefresh();
    }
  };

  const renderTab = (tab: Tab, preview = false) => {
    const active = tab.id === activeTabId;
    const general = tab.is_general === 1;
    const dropBefore = dropTarget?.id === tab.id && dropTarget.side === 'before';
    const dropAfter = dropTarget?.id === tab.id && dropTarget.side === 'after';
    const hasNote = !!tab.note?.trim();
    return (
      <div
        key={tab.id}
        draggable={!preview && !general && editingId !== tab.id}
        onDragStart={(e) => handleDragStart(e, tab.id)}
        onDragOver={preview ? undefined : (e) => handleDragOver(e, tab.id, general)}
        onDrop={preview ? undefined : (e) => handleDrop(e, tab.id, general)}
        onDragEnd={clearDragState}
        onClick={() => setActiveTab(tab.id)}
        onDoubleClick={() => {
          if (general) return;
          setDraft(tab.name);
          setEditingId(tab.id);
        }}
        data-tab-id={tab.id}
        data-tab-preview={preview ? 'true' : undefined}
        className={`group relative flex shrink-0 items-center gap-1.5 px-3 h-8 rounded-t-lg border-t border-x cursor-pointer whitespace-nowrap transition-colors
          ${preview ? 'border-dashed italic' : ''}
          ${active
            ? 'bg-canvas-surface border-canvas-border text-canvas-text'
            : 'bg-transparent border-transparent text-canvas-muted hover:text-canvas-text hover:bg-canvas-surface/50'}
          ${draggingId === tab.id ? 'opacity-50' : ''}
          ${dropBefore || dropAfter ? 'ring-1 ring-canvas-accent/70' : ''}`}
        title={preview
          ? 'Not pinned. It leaves the tab bar when you switch away; pin it to keep it here.'
          : general ? 'General cannot be renamed, unpinned, or moved' : 'Drag to reorder; double-click to rename'}
      >
        {dropBefore && (
          <span className="pointer-events-none absolute left-0 top-1 bottom-1 w-0.5 rounded-full bg-canvas-accent" />
        )}
        {dropAfter && (
          <span className="pointer-events-none absolute right-0 top-1 bottom-1 w-0.5 rounded-full bg-canvas-accent" />
        )}
        {general && <Lock size={9} className="opacity-50 shrink-0" />}
        {tab.context && (
          <FileText
            size={9}
            className="text-canvas-accent shrink-0"
            aria-label="Has project context"
          />
        )}

        {editingId === tab.id ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commit(tab.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit(tab.id);
              if (e.key === 'Escape') setEditingId(null);
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-24 text-xs bg-canvas-bg border border-canvas-accent rounded px-1 text-canvas-text focus:outline-none"
          />
        ) : (
          <span className="text-xs font-medium">{tab.name}</span>
        )}

        {tab.session_count > 0 && (
          <span className="text-[9px] text-canvas-muted">{tab.session_count}</span>
        )}

        <IconButton
          onClick={(e) => {
            e.stopPropagation();
            setNoteTab(tab);
            setNoteError(null);
          }}
          className={`p-0.5 rounded transition-opacity ${hasNote
            ? 'text-canvas-accent opacity-100'
            : `text-canvas-muted opacity-0 group-hover:opacity-100 hover:text-canvas-text ${active ? 'touch:opacity-100' : ''}`}`}
          tooltip={hasNote ? 'Edit tab note' : 'Add tab note'}
        >
          <FileText size={10} />
        </IconButton>

        {preview ? (
          <IconButton
            onClick={(e) => { e.stopPropagation(); void pinPreview(tab); }}
            className="p-0.5 rounded text-canvas-accent hover:text-canvas-text"
            tooltip="Pin to the tab bar"
            aria-label={`Pin ${tab.name}`}
          >
            <Pin size={10} />
          </IconButton>
        ) : !general && (
          <IconButton
            onClick={(e) => { e.stopPropagation(); requestClose(tab); }}
            disabled={closingId === tab.id}
            className={`opacity-0 group-hover:opacity-100 p-0.5 rounded text-canvas-muted hover:text-red-400 transition-opacity ${active ? 'touch:opacity-100' : ''}`}
            tooltip="Unpin from the tab bar (the space stays in the explorer)"
            aria-label={`Unpin ${tab.name}`}
          >
            <PinOff size={10} />
          </IconButton>
        )}
      </div>
    );
  };

  return (
    <div data-screenshot-target="tabbar" className="h-9 shrink-0 bg-canvas-bg border-b border-canvas-border flex items-end px-2 gap-1">
      <IconButton
        onClick={() => setExplorerOpen(!explorerOpen)}
        aria-pressed={explorerOpen}
        data-testid="explorer-toggle"
        className={`flex shrink-0 items-center gap-1 px-2 h-8 text-[11px] rounded-t-lg transition-colors
          ${explorerOpen ? 'text-canvas-accent bg-canvas-surface/60' : 'text-canvas-muted hover:text-canvas-text hover:bg-canvas-surface/50'}`}
        tooltip="All spaces and galaxies (explorer)"
      >
        <FolderTree size={13} />
        {allTabs.length > tabs.length && (
          <span className="text-[9px]" aria-label={`${allTabs.length - tabs.length} unpinned spaces`}>
            +{allTabs.length - tabs.length}
          </span>
        )}
      </IconButton>
      <div data-testid="tab-strip" onScroll={(event) => followFolderMenu(event.currentTarget)} className="flex-1 min-w-0 h-full flex items-end gap-1 overflow-x-auto max-md:no-scrollbar">
      {looseTabs.map((tab) => renderTab(tab))}

      {chipFolders.map((folder) => {
        const folderTabs = tabsByFolder.get(folder.id) ?? [];
        const activeInside = folderTabs.find((tab) => tab.id === activeTabId);
        const open = openFolder?.id === folder.id;
        return (
          <div
            key={folder.id}
            data-folder-chip={folder.id}
            onDragOver={(event) => {
              if (!draggingId) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(event) => handleFolderDrop(event, folder.id)}
            className={`flex shrink-0 items-center h-8 rounded-t-lg border-t border-x text-xs transition-colors
              ${activeInside
                ? 'bg-canvas-surface border-canvas-border text-canvas-text'
                : open
                  ? 'bg-canvas-surface/80 border-canvas-border text-canvas-text'
                  : 'bg-canvas-surface/40 border-canvas-border/60 text-canvas-muted hover:text-canvas-text hover:bg-canvas-surface/70'}`}
            title="Click to see the tabs in this galaxy; drop a tab here to add it"
          >
            {editingFolderId === folder.id ? (
              <span className="flex items-center gap-1.5 px-2">
                <Orbit size={12} className="text-canvas-accent" />
                <input
                  autoFocus
                  aria-label="Galaxy name"
                  value={folderDraft}
                  onChange={(event) => setFolderDraft(event.target.value)}
                  onBlur={() => commitFolder(folder.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commitFolder(folder.id);
                    if (event.key === 'Escape') setEditingFolderId(null);
                  }}
                  className="w-24 rounded border border-canvas-accent bg-canvas-bg px-1 text-xs text-canvas-text focus:outline-none"
                />
              </span>
            ) : (
              <button
                type="button"
                ref={(element) => {
                  if (element) folderButtons.current.set(folder.id, element);
                  else folderButtons.current.delete(folder.id);
                }}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`Galaxy ${folder.name}, ${folderTabs.length} tab${folderTabs.length === 1 ? '' : 's'}${activeInside ? `, showing ${activeInside.name}` : ''}`}
                onClick={(event) => toggleFolderMenu(folder, event.detail === 0)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown' && !open) {
                    event.preventDefault();
                    toggleFolderMenu(folder, true);
                  }
                }}
                className="flex h-full items-center gap-1.5 px-2.5 focus:outline-none focus-visible:ring-1 focus-visible:ring-canvas-accent rounded-t-lg"
              >
                <Orbit size={12} className="text-canvas-accent" />
                <span className={`max-w-32 truncate ${activeInside ? 'font-medium' : ''}`}>{folder.name}</span>
                {activeInside ? (
                  <span className="max-w-32 truncate text-canvas-muted">› {activeInside.name}</span>
                ) : (
                  <span className="text-[9px]">{folderTabs.length}</span>
                )}
                <ChevronDown size={11} className={`opacity-70 transition-transform ${open ? 'rotate-180' : ''}`} />
              </button>
            )}
            {open && (
              <TabFolderMenu
                folder={folder}
                tabs={folderTabs}
                activeTabId={activeTabId}
                anchor={openFolder.anchor}
                anchorElement={folderButtons.current.get(folder.id)?.parentElement}
                focusFirst={openFolder.focusFirst}
                editingId={editingId}
                draft={draft}
                closingId={closingId}
                draggingId={draggingId}
                onDraftChange={setDraft}
                onStartRename={(tab) => {
                  setDraft(tab.name);
                  setEditingId(tab.id);
                }}
                onCommitRename={commit}
                onCancelRename={() => setEditingId(null)}
                onSelect={(tab) => {
                  setActiveTab(tab.id);
                  closeFolderMenu(false);
                }}
                onNote={(tab) => {
                  closeFolderMenu(false);
                  setNoteTab(tab);
                  setNoteError(null);
                }}
                onMoveOut={(tab) => {
                  setError(null);
                  void updateDraggedTabFolder(tab.id, null).catch((err) => {
                    setError(err instanceof Error ? err.message : 'Could not move tab out of galaxy');
                    requestTabsRefresh();
                  });
                }}
                onCloseTab={(tab) => {
                  closeFolderMenu(false);
                  requestClose(tab);
                }}
                onUnpinFolder={() => {
                  closeFolderMenu(false);
                  void unpinFolder(folder.id);
                }}
                onRenameFolder={() => {
                  closeFolderMenu(false);
                  setEditingFolderId(folder.id);
                  setFolderDraft(folder.name);
                }}
                onDeleteFolder={() => {
                  closeFolderMenu(false);
                  void removeFolder(folder.id);
                }}
                onDragStart={handleDragStart}
                onDragEnd={clearDragState}
                onClose={closeFolderMenu}
              />
            )}
          </div>
        );
      })}

      {previewTab && renderTab(previewTab, true)}

      <IconButton
        onClick={add}
        className="flex shrink-0 items-center gap-1 px-2 h-8 text-xs rounded-t-lg text-canvas-muted hover:text-canvas-text hover:bg-canvas-surface/50 transition-colors"
        tooltip="Create a new project tab"
      >
        <Plus size={13} />
      </IconButton>

      </div>

      <IconButton
        onClick={() => setShowTabSettings(!showTabSettings)}
        className={`shrink-0 flex items-center gap-1 px-2 h-8 text-[11px] rounded-t-lg transition-colors
          ${showTabSettings ? 'text-canvas-accent' : 'text-canvas-muted hover:text-canvas-text'}`}
        tooltip="Open project settings for context, repositories, skills, and agents"
      >
        <Settings2 size={13} />
        <span className="hidden sm:inline">Project</span>
      </IconButton>

      {error && <span className="ml-2 max-w-[40vw] truncate text-[10px] text-red-400 self-center" title={error}>{error}</span>}

      {showCreate && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !creating) setShowCreate(false);
          }}
        >
          <div role="dialog" aria-modal="true" aria-label="Create project" className="w-full max-w-[420px] max-h-full overflow-y-auto rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <LayoutTemplate size={16} className="text-canvas-accent" />
              <h2 className="text-sm font-semibold text-canvas-text">Create project</h2>
              <button
                className="ml-auto text-canvas-muted hover:text-canvas-text"
                onClick={() => setShowCreate(false)}
                disabled={creating}
                aria-label="Close create project dialog"
              >
                <X size={15} />
              </button>
            </div>

            <label className="block text-[11px] text-canvas-muted mb-1">Project name</label>
            <input
              autoFocus
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') create();
                if (event.key === 'Escape' && !creating) setShowCreate(false);
              }}
              className="w-full mb-3 px-2.5 py-2 text-xs rounded-md bg-canvas-bg border border-canvas-border text-canvas-text focus:outline-none focus:border-canvas-accent"
            />

            <div className="text-[11px] text-canvas-muted mb-1">Start from</div>
            <label className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer mb-1.5 ${
              !templateId ? 'border-canvas-accent bg-canvas-accent/10' : 'border-canvas-border'
            }`}>
              <input
                type="radio"
                checked={!templateId}
                onChange={() => setTemplateId('')}
                className="accent-indigo-500"
              />
              <span>
                <span className="block text-xs text-canvas-text">Blank project</span>
                <span className="block text-[10px] text-canvas-muted">
                  Empty canvas with Coder, Researcher, Planner, and Reviewer
                </span>
              </span>
            </label>

            <button
              type="button"
              onClick={() => { setShowCreate(false); useStore.getState().setPatternLibrary({ target: 'new', folderId: null }); }}
              disabled={creating}
              className="w-full mb-1.5 flex items-center gap-2 p-2 rounded-lg border border-dashed border-canvas-border text-left hover:border-canvas-accent"
            >
              <Shapes size={14} className="text-canvas-accent shrink-0" />
              <span>
                <span className="block text-xs text-canvas-text">From an agentic pattern…</span>
                <span className="block text-[10px] text-canvas-muted">Pipeline, fan-out, writer and critic, agent team and more</span>
              </span>
            </button>

            <div className="max-h-52 overflow-y-auto space-y-1.5">
              {projectTemplates.map((template) => (
                <label
                  key={template.id}
                  className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer ${
                    templateId === template.id
                      ? 'border-canvas-accent bg-canvas-accent/10'
                      : 'border-canvas-border hover:border-gray-500'
                  }`}
                >
                  <input
                    type="radio"
                    checked={templateId === template.id}
                    onChange={() => setTemplateId(template.id)}
                    className="accent-indigo-500"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-canvas-text truncate">{template.name}</span>
                    <span className="block text-[10px] text-canvas-muted">
                      {template.session_count} sessions · {template.container_count} containers · {template.flow_count} flows
                    </span>
                  </span>
                  <button
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      removeTemplate(template.id);
                    }}
                    className="p-1 text-canvas-muted hover:text-red-400"
                    title="Delete saved template"
                  >
                    <Trash2 size={12} />
                  </button>
                </label>
              ))}
            </div>

            <button
              onClick={create}
              disabled={!createName.trim() || creating}
              className="mt-4 w-full py-2 text-xs font-medium rounded-lg bg-canvas-accent text-white disabled:opacity-40"
            >
              {creating ? 'Creating…' : templateId ? 'Create from template' : 'Create blank project'}
            </button>
          </div>
        </div>
      )}

      {noteTab && (
        <TabNoteDialog
          tabName={noteTab.name}
          initialNote={noteTab.note}
          saving={savingNote}
          error={noteError}
          onSave={saveNote}
          onCancel={() => {
            if (savingNote) return;
            setNoteTab(null);
            setNoteError(null);
          }}
        />
      )}

    </div>
  );
}
