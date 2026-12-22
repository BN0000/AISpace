import React, { memo, useEffect, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ArrowUpRight, FileText, Folder, FolderOpen, Pencil, Trash2 } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import type { DocFolder, Session } from '../../types';
import IconButton from '../common/IconButton';
import { deleteDocFolder, takeDocumentOutOfFolder, updateDocFolder } from '../../lib/api/api';

export const DOC_FOLDER_COLOR = '#a5b4fc';

/**
 * A folder card on the map. It holds Markdown documents so a session that
 * writes many of them does not fill the map. Only the map changes: the
 * documents keep their relationships, and those are drawn to the folder.
 */
function DocFolderNode({ data, id }: NodeProps) {
  const folder = data.folder as DocFolder;
  const documents = data.documents as Session[];
  const dropActive = !!data.dropActive;
  const setDocumentEditor = useStore((state) => state.setDocumentEditor);
  const upsertDocFolder = useStore((state) => state.upsertDocFolder);
  const removeDocFolder = useStore((state) => state.removeDocFolder);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(folder.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!renaming) setName(folder.name); }, [folder.name, renaming]);

  const run = (work: () => Promise<void>, fallback: string) => {
    setBusy(true); setError(null);
    work().catch((reason) => setError(reason instanceof Error ? reason.message : fallback)).finally(() => setBusy(false));
  };
  const saveName = () => {
    setRenaming(false);
    const next = name.trim();
    if (!next || next === folder.name) { setName(folder.name); return; }
    run(async () => upsertDocFolder(await updateDocFolder(id, { name: next })), 'Could not rename the folder.');
  };
  const actionClass = 'p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text';

  return <div data-doc-folder-node={id}
    data-drop-active={dropActive ? 'true' : undefined}
    className={`w-[260px] rounded-xl border-2 bg-canvas-surface shadow-lg transition-colors ${
      dropActive ? 'border-indigo-300 ring-4 ring-indigo-400/40' : 'border-indigo-400/40 border-dashed'}`}>
    <Handle type="target" position={Position.Left} isConnectable={false} className="!w-3 !h-3 !bg-indigo-300 !border-2 !border-canvas-bg" />
    <Handle type="source" position={Position.Right} isConnectable={false} className="!w-3 !h-3 !bg-indigo-300 !border-2 !border-canvas-bg" />
    <div className="flex items-center gap-2 px-3 py-2 border-b border-canvas-border">
      {dropActive ? <FolderOpen size={17} className="text-indigo-300 shrink-0" /> : <Folder size={17} className="text-indigo-300 shrink-0" aria-label="Document folder" />}
      {renaming ? (
        <input
          autoFocus
          aria-label="Folder name"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          onBlur={saveName}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') saveName();
            if (event.key === 'Escape') { setName(folder.name); setRenaming(false); }
          }}
          className="nodrag min-w-0 flex-1 rounded border border-canvas-border bg-canvas-bg px-1.5 py-0.5 text-sm"
        />
      ) : (
        <span className="text-sm font-semibold truncate" title={folder.name} onDoubleClick={() => setRenaming(true)}>{folder.name}</span>
      )}
      <span className="ml-auto shrink-0 rounded-full bg-indigo-500/15 px-1.5 text-[10px] text-indigo-200" title={`${documents.length} documents`}>{documents.length}</span>
    </div>
    {folder.owner_session_id && (
      <label className="nodrag flex items-center gap-1.5 border-b border-canvas-border px-3 py-1 text-[10px] text-canvas-muted"
        title="When on, new documents this session writes go straight into this folder.">
        <input
          type="checkbox"
          checked={folder.auto_file}
          disabled={busy}
          onChange={(event) => {
            const autoFile = event.target.checked;
            run(async () => upsertDocFolder(await updateDocFolder(id, { autoFile })), 'Could not change the setting.');
          }}
        />
        <span className="truncate">New docs from <span className="text-canvas-text">{folder.owner_name ?? 'its session'}</span> land here</span>
      </label>
    )}
    {documents.length === 0 ? (
      <p className="px-3 py-3 text-[11px] text-canvas-muted">{dropActive ? 'Drop to put it here' : 'Drag Markdown documents here'}</p>
    ) : (
      <ul aria-label={`Documents in ${folder.name}`} className="nowheel nodrag max-h-52 overflow-y-auto py-1">
        {documents.map((doc) => (
          <li key={doc.id} className="group flex items-center gap-1 px-2">
            <button
              type="button"
              data-folder-document={doc.id}
              onClick={(event) => { event.stopPropagation(); setDocumentEditor(doc.id); }}
              title={doc.document?.preview ? `${doc.name}\n\n${doc.document.preview}` : doc.name}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-canvas-border"
            >
              <FileText size={12} className="shrink-0 text-indigo-300" />
              <span className="truncate">{doc.name}</span>
              {doc.review_activity && <span className="ml-auto shrink-0 text-[9px] text-violet-300">reviewing</span>}
            </button>
            <IconButton
              tooltip={`Take "${doc.name}" out of the folder`}
              className="rounded p-1 text-canvas-muted opacity-60 hover:bg-canvas-border hover:text-canvas-text group-hover:opacity-100"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                run(async () => { await takeDocumentOutOfFolder(doc.id); }, 'Could not take the document out.');
              }}
            ><ArrowUpRight size={12} /></IconButton>
          </li>
        ))}
      </ul>
    )}
    <div className="nodrag flex items-center gap-1 border-t border-canvas-border px-2 py-1">
      <IconButton tooltip="Rename folder" className={actionClass} onClick={(event) => { event.stopPropagation(); setRenaming(true); }}>
        <Pencil size={13} />
      </IconButton>
      <span className="flex-1 truncate px-1 text-[10px] text-canvas-muted">Map only · sharing unchanged</span>
      <IconButton tooltip="Remove folder (documents go back on the map)" className={`${actionClass} hover:text-red-400`} disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          if (documents.length > 0 && !window.confirm(`Remove the folder "${folder.name}"? Its ${documents.length} document${documents.length === 1 ? '' : 's'} go back on the map. Nothing is deleted.`)) return;
          run(async () => { await deleteDocFolder(id); removeDocFolder(id); }, 'Could not remove the folder.');
        }}><Trash2 size={13} /></IconButton>
    </div>
    {error && <p role="alert" className="px-3 pb-2 text-xs text-red-300">{error}</p>}
  </div>;
}

export default memo(DocFolderNode);
