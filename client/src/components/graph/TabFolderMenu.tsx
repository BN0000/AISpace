import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, FileText, FolderOutput, Pencil, PinOff, Trash2 } from 'lucide-react';
import type { Tab, TabFolder } from '../../types';

export const FOLDER_MENU_WIDTH = 288;

/** Place the menu under the folder chip, kept inside the window like Chrome's folder menus. */
export function folderMenuPosition(anchor: { left: number; bottom: number }, viewportWidth: number) {
  const left = Math.max(8, Math.min(anchor.left, viewportWidth - FOLDER_MENU_WIDTH - 8));
  return { left, top: anchor.bottom + 4 };
}

interface TabFolderMenuProps {
  folder: TabFolder;
  tabs: Tab[];
  activeTabId: string | null;
  anchor: { left: number; bottom: number };
  /** The folder chip; clicks on it toggle the menu, so they must not count as "outside". */
  anchorElement?: HTMLElement | null;
  focusFirst?: boolean;
  editingId: string | null;
  draft: string;
  closingId: string | null;
  draggingId: string | null;
  onDraftChange: (value: string) => void;
  onStartRename: (tab: Tab) => void;
  onCommitRename: (id: string) => void;
  onCancelRename: () => void;
  onSelect: (tab: Tab) => void;
  onNote: (tab: Tab) => void;
  onMoveOut: (tab: Tab) => void;
  onCloseTab: (tab: Tab) => void;
  /** Unpin every space in the galaxy, so the galaxy leaves the tab bar. */
  onUnpinFolder: () => void;
  onRenameFolder: () => void;
  onDeleteFolder: () => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>, id: string) => void;
  onDragEnd: () => void;
  onClose: (returnFocus: boolean) => void;
}

export default function TabFolderMenu(props: TabFolderMenuProps) {
  const {
    folder, tabs, activeTabId, anchor, anchorElement, focusFirst, editingId, draft, closingId, draggingId,
    onDraftChange, onStartRename, onCommitRename, onCancelRename, onSelect, onNote, onMoveOut, onCloseTab,
    onUnpinFolder, onRenameFolder, onDeleteFolder, onDragStart, onDragEnd, onClose,
  } = props;
  const menuRef = useRef<HTMLDivElement>(null);
  const { left, top } = folderMenuPosition(anchor, typeof window === 'undefined' ? 1280 : window.innerWidth);

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (focusFirst) items()[0]?.focus();
  }, [focusFirst]);

  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || anchorElement?.contains(target)) return;
      onClose(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || editingId) return;
      event.stopPropagation();
      onClose(true);
    };
    const onResize = () => onClose(false);
    document.addEventListener('mousedown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchorElement, editingId, onClose]);

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const list = items();
    if (list.length === 0) return;
    event.preventDefault();
    const index = list.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? list.length - 1
        : event.key === 'ArrowDown' ? (index + 1) % list.length
          : (index - 1 + list.length) % list.length;
    list[next]?.focus();
  };

  const menu = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Tabs in ${folder.name}`}
      data-folder-menu={folder.id}
      onKeyDown={moveFocus}
      style={{ left, top, width: FOLDER_MENU_WIDTH }}
      className="fixed z-[70] rounded-lg border border-canvas-border bg-canvas-surface py-1 text-canvas-text shadow-2xl"
    >
      <div className="max-h-[60vh] overflow-y-auto">
        {tabs.length === 0 && (
          <p className="px-3 py-2 text-xs text-canvas-muted">No tabs yet. Drag a tab onto the galaxy to add it.</p>
        )}
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const hasNote = !!tab.note?.trim();
          return (
            <div
              key={tab.id}
              draggable={editingId !== tab.id}
              onDragStart={(event) => onDragStart(event, tab.id)}
              onDragEnd={onDragEnd}
              data-folder-tab={tab.id}
              className={`group mx-1 flex items-center gap-1 rounded-md pr-1 ${active ? 'bg-canvas-accent/15' : 'hover:bg-canvas-bg'} ${draggingId === tab.id ? 'opacity-50' : ''}`}
              title="Click to open; drag onto the tab bar to take it out of the galaxy"
            >
              {editingId === tab.id ? (
                <input
                  autoFocus
                  aria-label="Tab name"
                  value={draft}
                  onChange={(event) => onDraftChange(event.target.value)}
                  onBlur={() => onCommitRename(tab.id)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') onCommitRename(tab.id);
                    if (event.key === 'Escape') onCancelRename();
                  }}
                  className="m-1 min-w-0 flex-1 rounded border border-canvas-accent bg-canvas-bg px-1.5 py-1 text-xs focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onSelect(tab)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs focus:bg-canvas-bg focus:outline-none"
                >
                  <span className="flex w-3 shrink-0 justify-center text-canvas-accent">{active && <Check size={12} />}</span>
                  {tab.context && <FileText size={10} className="shrink-0 text-canvas-accent" aria-label="Has project context" />}
                  <span className={`truncate ${active ? 'font-semibold' : ''}`}>{tab.name}</span>
                  {tab.session_count > 0 && <span className="shrink-0 text-[10px] text-canvas-muted">{tab.session_count}</span>}
                </button>
              )}
              <button
                type="button"
                onClick={() => onStartRename(tab)}
                aria-label={`Rename ${tab.name}`}
                title="Rename"
                className="rounded p-1 text-canvas-muted opacity-0 hover:text-canvas-text group-hover:opacity-100 focus:opacity-100"
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                onClick={() => onNote(tab)}
                aria-label={hasNote ? `Edit note for ${tab.name}` : `Add note to ${tab.name}`}
                title={hasNote ? 'Edit tab note' : 'Add tab note'}
                className={`rounded p-1 ${hasNote ? 'text-canvas-accent' : 'text-canvas-muted opacity-0 group-hover:opacity-100 focus:opacity-100'} hover:text-canvas-text`}
              >
                <FileText size={11} />
              </button>
              <button
                type="button"
                onClick={() => onMoveOut(tab)}
                aria-label={`Move ${tab.name} out of galaxy`}
                title="Move out of galaxy"
                className="rounded p-1 text-canvas-muted opacity-0 hover:text-canvas-text group-hover:opacity-100 focus:opacity-100"
              >
                <FolderOutput size={11} />
              </button>
              <button
                type="button"
                onClick={() => onCloseTab(tab)}
                disabled={closingId === tab.id}
                aria-label={`Unpin ${tab.name}`}
                title="Unpin from the tab bar (the space stays in the explorer)"
                className="rounded p-1 text-canvas-muted opacity-0 hover:text-red-400 group-hover:opacity-100 focus:opacity-100"
              >
                <PinOff size={11} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex border-t border-canvas-border px-1 pt-1">
        <button type="button" role="menuitem" onClick={onRenameFolder}
          className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text focus:bg-canvas-bg focus:outline-none">
          <Pencil size={11} /> Rename galaxy
        </button>
        <button type="button" role="menuitem" onClick={onUnpinFolder}
          className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text focus:bg-canvas-bg focus:outline-none"
          title="Unpin every space in this galaxy; they stay in the explorer">
          <PinOff size={11} /> Unpin galaxy
        </button>
        <button type="button" role="menuitem" onClick={onDeleteFolder}
          className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-canvas-muted hover:bg-canvas-bg hover:text-red-400 focus:bg-canvas-bg focus:outline-none"
          title="Delete the galaxy; what is inside moves up one level">
          <Trash2 size={11} /> Delete galaxy
        </button>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? menu : createPortal(menu, document.body);
}
