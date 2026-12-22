import React, { memo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { FileText, GitBranch, Loader2, Pencil, MessageSquare, SquareTerminal, Trash2 } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import type { Session } from '../../types';
import IconButton from '../common/IconButton';
import { deleteSessionWithRecovery } from '../../lib/sessions/sessionDeletion';
import { documentToSession } from '../../lib/api/api';
import { cardLookStyle } from '../../lib/graph/nodeLook';

function DocumentNode({ data, id }: NodeProps) {
  const session = data.session as Session;
  const setDocumentEditor = useStore((state) => state.setDocumentEditor);
  const setReviewSession = useStore((state) => state.setReviewSession);
  const addSession = useStore((state) => state.addSession);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activity = session.review_activity;
  const source = session.document?.source;
  const actionClass = 'p-1.5 rounded-md hover:bg-canvas-border text-canvas-muted hover:text-canvas-text';
  return <div data-document-node={id}
    data-card-size={session.card_size ?? 'medium'}
    data-card-color={session.card_color ?? 'default'}
    style={cardLookStyle(session)}
    className={`w-[250px] rounded-xl border-2 bg-canvas-surface shadow-lg ${activity ? 'border-violet-400/70' : 'border-indigo-400/40'}`}>
    <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-canvas-accent !border-2 !border-canvas-bg" />
    <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-canvas-accent !border-2 !border-canvas-bg" />
    <div className="flex items-center gap-2 px-3 py-2 border-b border-canvas-border">
      <FileText size={17} className="text-indigo-300 shrink-0" aria-label="Markdown document" />
      <span className="text-sm font-semibold truncate" title={session.name}>{session.name}</span>
      <span className="ml-auto text-[10px] text-indigo-300">MD</span>
    </div>
    {activity && <button type="button" className="nodrag w-full flex items-center gap-1.5 px-3 py-1 text-[10px] text-violet-200 bg-violet-500/15 border-b border-violet-400/30"
      title="Open the review to follow the AI's progress" onClick={(event) => { event.stopPropagation(); setReviewSession(id); }}>
      <Loader2 size={11} className="animate-spin shrink-0" />
      <span className="truncate">AI is {activity.action === 'revision' ? 'revising' : 'reviewing'}{activity.model ? ` · ${activity.model}` : ''}</span>
    </button>}
    {source && <p className={`flex items-center gap-1.5 px-3 py-1 text-[10px] border-b border-canvas-border ${source.error ? 'text-amber-300' : 'text-emerald-300'}`}
      title={source.error ? `${source.path}\n${source.error}` : `Follows ${source.path}${source.branch ? ` (${source.branch})` : ''}`}>
      <GitBranch size={11} className="shrink-0" />
      <span className="truncate">{source.error ? 'Sync problem · ' : ''}{source.path.split('/').pop()}{source.commit ? ` @ ${source.commit}` : ''}</span>
    </p>}
    <p className="px-3 py-2 text-[11px] text-canvas-muted whitespace-pre-wrap break-words max-h-24 overflow-hidden">
      {session.document?.preview || 'Empty Markdown document'}
    </p>
    <div className="px-3 text-[10px] text-canvas-muted">{session.document?.line_count ?? 0} lines</div>
    <div className="nodrag flex items-center gap-1 px-2 py-1.5">
      <IconButton tooltip={source ? 'View document and sync settings' : 'Edit Markdown document'} className={actionClass} onClick={(event) => {
        event.stopPropagation(); setDocumentEditor(id);
      }}><Pencil size={14} /></IconButton>
      <IconButton tooltip="Review document" className={actionClass} onClick={(event) => {
        event.stopPropagation(); setReviewSession(id);
      }}><MessageSquare size={14} /></IconButton>
      <IconButton tooltip="New session from this document" className={actionClass} disabled={busy} onClick={(event) => {
        event.stopPropagation();
        setBusy(true); setError(null);
        void documentToSession(id).then((result) => addSession(result.session)).catch((reason) => {
          setError(reason instanceof Error ? reason.message : String(reason));
        }).finally(() => setBusy(false));
      }}><SquareTerminal size={14} /></IconButton>
      <span className="flex-1" />
      <IconButton tooltip="Delete Markdown document" className={`${actionClass} hover:text-red-400`} disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          if (!window.confirm('Delete this document, its reviews, and its managed local files? The original imported or followed file is not changed.')) return;
          setBusy(true); setError(null);
          void deleteSessionWithRecovery(session).catch((reason) => {
            setError(reason instanceof Error ? reason.message : String(reason));
          }).finally(() => setBusy(false));
        }}><Trash2 size={14} /></IconButton>
    </div>
    {error && <p role="alert" className="px-3 pb-2 text-xs text-red-300">{error}</p>}
  </div>;
}
export default memo(DocumentNode);
