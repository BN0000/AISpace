import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Trash2, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { deleteSource, removeSourceLink, setSourceLink, updateSource, type SourcePatch } from '../../lib/api/api';
import type { SourceKind, SourceNode } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import { SOURCE_KINDS, SOURCE_KIND_LABEL, SOURCE_PROVIDER_LABEL, SourceIcon, openSourceLink } from '../nodes/SourceNode';

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-emerald-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const heading = 'text-[10px] font-semibold uppercase tracking-wide text-canvas-muted';

/** Keyed on the source, so switching cards never shows the last card's form for a moment. */
export default function SourcePanel() {
  const sourceId = useStore((state) => state.sourceId);
  return <SourcePanelBody key={sourceId ?? 'none'} sourceId={sourceId} />;
}

function SourcePanelBody({ sourceId }: { sourceId: string | null }) {
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeSource = useStore((state) => state.closeSource);
  const upsertSource = useStore((state) => state.upsertSource);
  const removeSource = useStore((state) => state.removeSource);
  const source: SourceNode | undefined = messaging?.sources?.find((candidate) => candidate.id === sourceId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(source?.name ?? '');
  const [url, setUrl] = useState(source?.url ?? '');
  const [notes, setNotes] = useState(source?.notes ?? '');
  const [adding, setAdding] = useState('');
  useEffect(() => { setName(source?.name ?? ''); }, [source?.id, source?.name]);
  useEffect(() => { setUrl(source?.url ?? ''); }, [source?.id, source?.url]);
  useEffect(() => { setNotes(source?.notes ?? ''); }, [source?.id, source?.notes]);
  useEffect(() => { setError(null); setAdding(''); }, [source?.id]);

  const candidates = useMemo(() => {
    if (!source) return [];
    return sessions.filter((session) => session.tab_id === source.tab_id && session.kind !== 'document'
      && !source.links.some((link) => link.session_id === session.id));
  }, [source, sessions]);

  if (!source) {
    return (
      <RightPanelFrame panel="source" title="Source" icon={<ExternalLink size={16} className="text-emerald-300" />} widthClass="w-[390px]" resizable onClose={closeSource}>
        <p className="p-4 text-xs text-canvas-muted">This source no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const run = async (action: () => Promise<SourceNode | void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next) upsertSource(next);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally { setBusy(false); }
  };
  const patch = (value: SourcePatch) => run(() => updateSource(source.id, value));
  const kindInfo = SOURCE_KINDS.find((item) => item.kind === source.kind) ?? SOURCE_KINDS[0];
  const provider = source.provider ? SOURCE_PROVIDER_LABEL[source.provider] : null;

  return (
    <RightPanelFrame
      panel="source"
      title={source.name}
      subtitle={`${SOURCE_KIND_LABEL[source.kind]}${provider ? ` · ${provider}` : ''}`}
      icon={<SourceIcon kind={source.kind} provider={source.provider} size={16} className="text-emerald-300" />}
      widthClass="w-[390px]"
      resizable
      onClose={closeSource}
    >
      <div className="space-y-3 p-3" data-source-panel={source.id}>
        {error && <p className="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-200" data-source-error>{error}</p>}
        <div className="space-y-1.5">
          <p className={heading}>Name</p>
          <input className={input} aria-label="Source name" value={name} onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name !== source.name) void patch({ name }); }} />
          <p className={heading}>Type</p>
          <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Source type">
            {SOURCE_KINDS.map((item) => (
              <button
                key={item.kind}
                type="button"
                role="radio"
                aria-checked={source.kind === item.kind}
                title={item.hint}
                disabled={busy}
                className={`flex flex-col items-center gap-0.5 rounded border px-1 py-1.5 text-[10px] ${source.kind === item.kind
                  ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-canvas-border text-canvas-muted hover:text-canvas-text'}`}
                onClick={() => { if (item.kind !== source.kind) void patch({ kind: item.kind as SourceKind, url }); }}
              >
                <SourceIcon kind={item.kind} size={14} />
                {item.label}
              </button>
            ))}
          </div>
          <p className={heading}>Link</p>
          <div className="flex items-center gap-1">
            <input className={`${input} font-mono`} aria-label="Source link" placeholder={kindInfo.placeholder} value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              onBlur={() => { if (url !== source.url) void patch({ url }); }} />
            <button type="button" className={`${smallButton} flex shrink-0 items-center gap-1`} disabled={!source.url}
              onClick={() => openSourceLink(source.url)} title="Open in a new tab">
              <ExternalLink size={11} /> Open
            </button>
          </div>
          {source.kind === 'repo' && source.url && (
            <p className="text-[11px] text-canvas-muted">{provider ? `Detected ${provider}.` : 'Not a GitHub or Azure DevOps link; kept as a repository link.'}</p>
          )}
          <p className={heading}>Notes</p>
          <textarea className={`${input} min-h-[72px]`} aria-label="Source notes" placeholder="What it is and what to use it for (connected sessions see this)"
            value={notes} onChange={(e) => setNotes(e.target.value)}
            onBlur={() => { if (notes !== source.notes) void patch({ notes }); }} />
          <p className="text-[11px] text-canvas-muted/80">Sources keep a link and notes only. Don't put passwords or tokens here.</p>
        </div>

        <div>
          <p className={heading}>Connected sessions</p>
          {source.links.length === 0 && <p className="text-[11px] text-canvas-muted/80">Draw a line from the source to a session. It will see the source in its instructions.</p>}
          <ul className="space-y-0.5">
            {source.links.map((link) => (
              <li key={link.session_id} className="flex items-center gap-1.5 text-xs text-canvas-text" data-source-link={link.session_id}>
                <span className="truncate">{link.session_name}</span>
                <button type="button" className="ml-auto text-canvas-muted hover:text-rose-300" aria-label={`Disconnect ${link.session_name}`} title="Disconnect" disabled={busy}
                  onClick={() => run(() => removeSourceLink(source.id, link.session_id))}><X size={12} /></button>
              </li>
            ))}
          </ul>
          <div className="mt-1 flex items-center gap-1">
            <select className={input} aria-label="Session to connect" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">Connect a session…</option>
              {candidates.map((session) => <option key={session.id} value={session.id}>{session.name}</option>)}
            </select>
            <button type="button" className={smallButton} disabled={busy || !adding}
              onClick={() => run(() => setSourceLink(source.id, adding)).then(() => setAdding(''))}>Connect</button>
          </div>
        </div>

        <div className="flex items-center">
          <button type="button" className="ml-auto flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-300" disabled={busy}
            onClick={() => {
              if (window.confirm(`Delete source "${source.name}"?`)) {
                void run(async () => { await deleteSource(source.id); removeSource(source.id); closeSource(); });
              }
            }}>
            <Trash2 size={12} /> Delete source
          </button>
        </div>
      </div>
    </RightPanelFrame>
  );
}
