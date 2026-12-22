import React, { useEffect, useRef, useState } from 'react';
import { Eye, FileText, Upload, MessageSquare, Pencil, X, GitBranch, FolderOpen, RefreshCw, SquareTerminal } from 'lucide-react';
import { MarkdownContent } from './MarkdownView';
import { MarkdownWidthToggle, markdownWidthClass, useMarkdownWide } from './MarkdownWidth';
import { useStore } from '../../lib/state/store';
import {
  createMarkdownDocument, fetchMarkdownDocument, saveMarkdownDocument, markdownDocumentFile, fetchLinkedContext,
  followDocumentSource, syncDocumentSource, unfollowDocumentSource, pickDocumentSourceFile, documentToSession,
  type DocumentResult,
} from '../../lib/api/api';
import type { MarkdownDocument, LinkedContextItem } from '../../types';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';

const button = 'inline-flex items-center gap-1.5 px-3 py-1.5 border border-canvas-border rounded text-xs hover:bg-canvas-border disabled:opacity-40 disabled:cursor-not-allowed';

export default function MarkdownDocumentDialog({ documentId }: { documentId: string }) {
  const { activeTabId, setDocumentEditor, setReviewSession, addSession, updateSession, focusSession } = useStore();
  const liveVersion = useStore((state) => state.sessions.find((item) => item.id === documentId)?.document?.version);
  const isNew = documentId === 'new';
  const [document, setDocument] = useState<MarkdownDocument | null>(null);
  const [name, setName] = useState('Untitled design');
  const [content, setContent] = useState('# Design\n\n');
  const [sources, setSources] = useState<LinkedContextItem[]>([]);
  const [contextError, setContextError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [sourcePath, setSourcePath] = useState('');
  const [sourceMode, setSourceMode] = useState<'working' | 'remote'>('working');
  const [sourceBranch, setSourceBranch] = useState('');
  const [notice, setNotice] = useState<{ text: string; sessionId?: string } | null>(null);
  const [preview, setPreview] = useState(false);
  const [wide, setWide] = useMarkdownWide();
  const following = !!document?.source;
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const dirty = document ? name !== document.name || content !== document.content : name !== 'Untitled design' || content !== '# Design\n\n';
  const close = () => { if (!dirty || window.confirm('Discard unsaved document edits?')) setDocumentEditor(null); };
  const show = (result: DocumentResult) => {
    setDocument(result.document); setName(result.document.name); setContent(result.document.content);
    updateSession(result.session);
  };
  const action = async (run: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await run(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    opener.current = window.document.activeElement instanceof HTMLElement ? window.document.activeElement : null;
    dialog.current?.focus();
    return () => opener.current?.focus();
  }, []);
  useEffect(() => {
    if (isNew) return;
    let active = true;
    void (async () => {
      try {
        const [result, context] = await Promise.allSettled([fetchMarkdownDocument(documentId), fetchLinkedContext(documentId)]);
        if (!active) return;
        if (result.status === 'fulfilled') show(result.value);
        else setError(result.reason instanceof Error ? result.reason.message : String(result.reason));
        if (context.status === 'fulfilled') setSources(context.value);
        else setContextError(context.reason instanceof Error ? context.reason.message : String(context.reason));
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : String(reason)); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [documentId]);
  // A followed file can change while this dialog is open; show the new content when nothing is being edited here.
  useEffect(() => {
    if (!following || dirty || busy || liveVersion === undefined || liveVersion === document?.version) return;
    void fetchMarkdownDocument(documentId).then(show).catch(() => {});
  }, [liveVersion, following]);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [dirty]);
  const save = () => void action(async () => {
    if (isNew) {
      const result = await createMarkdownDocument({ name, content, tabId: activeTabId ?? undefined, ...(useStore.getState().newDocumentSpot ?? {}) });
      addSession(result.session); setDocumentEditor(result.session.id);
    } else if (document) show(await saveMarkdownDocument(documentId, { name, content, version: document.version }));
  });
  return <div className={`fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 ${PHONE_SHEET_BACKDROP}`}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="markdown-title" tabIndex={-1}
      className={`w-full ${preview && wide ? 'max-w-7xl' : 'max-w-5xl'} h-[88vh] bg-canvas-surface border border-canvas-border rounded-xl flex flex-col text-canvas-text outline-none ${PHONE_SHEET_PANEL}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); if (!busy) close(); }
        if (event.key === 'Tab') {
          const items = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)');
          if (!items?.length) return;
          const first = items[0], last = items[items.length - 1];
          if (event.shiftKey && (window.document.activeElement === first || window.document.activeElement === dialog.current)) {
            event.preventDefault(); last.focus();
          } else if (!event.shiftKey && (window.document.activeElement === last || window.document.activeElement === dialog.current)) {
            event.preventDefault(); first.focus();
          }
        }
      }}>
      <header className="flex gap-2 items-center px-5 py-3 border-b border-canvas-border">
        <FileText size={18} className="text-indigo-300" />
        <h2 id="markdown-title" className="text-sm font-semibold flex-1">{isNew ? 'Add Markdown document' : 'Markdown document'}</h2>
        <button type="button" className={button} aria-label="Close Markdown document" disabled={busy} onClick={close}><X size={15} /></button>
      </header>
      {error && <div role="alert" className="mx-5 mt-3 text-xs text-red-300 whitespace-pre-wrap">
        {error}
        {!isNew && <button className="ml-3 underline" disabled={busy} onClick={() => {
          if (!dirty || window.confirm('Discard local form edits and reload the saved document?')) void action(async () => show(await fetchMarkdownDocument(documentId)));
        }}>Reload saved document</button>}
      </div>}
      {notice && <div role="status" className="mx-5 mt-3 p-2 text-xs rounded border border-sky-400/30 bg-sky-500/10 text-sky-200 flex gap-3 items-center">
        <span className="flex-1">{notice.text}</span>
        {notice.sessionId && <button type="button" className="underline" onClick={() => {
          if (!dirty || window.confirm('Discard unsaved document edits?')) { setDocumentEditor(null); focusSession(notice.sessionId!); }
        }}>Show on map</button>}
        <button type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}><X size={12} /></button>
      </div>}
      {loading ? <p className="m-auto text-sm">Loading document...</p> : !isNew && !document
        ? <p className="m-auto p-5 text-sm text-canvas-muted">The document could not be loaded. Reload the saved document or close and try again.</p>
        : <div className="p-5 flex-1 min-h-0 flex flex-col gap-3">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="flex-1 text-xs">Document name
            <input aria-label="Document name" value={name} maxLength={200} disabled={busy} onChange={(event) => setName(event.target.value)}
              className="block w-full mt-1 p-2 rounded border border-canvas-border bg-canvas-bg text-sm" />
          </label>
          {!following && <label className={`${button} cursor-pointer`}><Upload size={13} /> Import MD
            <input aria-label="Import Markdown file" className="sr-only" type="file" accept=".md,.markdown,text/markdown" disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0]; event.target.value = '';
                if (!file || dirty && !window.confirm('Replace the current form content with this Markdown file?')) return;
                void action(async () => {
                  if (file.size > 64 * 1024 || !/\.(md|markdown)$/i.test(file.name)) throw new Error('Choose a Markdown file up to 64 KB.');
                  const text = await file.text();
                  if (text.includes('\0')) throw new Error('Choose a text Markdown file, not binary data.');
                  setContent(text); setName(file.name.replace(/\.(md|markdown)$/i, ''));
                });
              }} />
          </label>}
        </div>
        <p className="text-[11px] text-canvas-muted">{following
          ? 'This document follows a file in a repository. Edit that file; AI Space updates this document automatically.'
          : 'Import makes an app-managed copy. Your original file is not modified or watched. To stay in sync with a file in a repository, follow it below.'}</p>
        <div className="flex items-center gap-2 -mb-2">
        <div role="group" aria-label="Document view" className="inline-flex rounded border border-canvas-border overflow-hidden text-xs">
          {([[false, following ? 'Markdown' : 'Write', Pencil], [true, 'Preview', Eye]] as const).map(([value, label, Icon]) => (
            <button key={label} type="button" aria-pressed={preview === value} onClick={() => setPreview(value)}
              className={`inline-flex items-center gap-1.5 px-3 py-1 ${preview === value ? 'bg-canvas-accent/25' : 'text-canvas-muted hover:bg-canvas-border'}`}>
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>
        {preview && <MarkdownWidthToggle wide={wide} onChange={setWide} className="!py-1 rounded" />}
        </div>
        {preview
          ? <div aria-label="Markdown preview" className="flex-1 min-h-40 overflow-y-auto rounded border border-canvas-border bg-canvas-bg px-6 py-4">
            {content.trim() ? <MarkdownContent content={content} className={markdownWidthClass(wide)} /> : <p className="text-xs text-canvas-muted">Nothing to preview yet.</p>}
          </div>
          : <textarea aria-label="Markdown content" value={content} disabled={busy} readOnly={following} onChange={(event) => setContent(event.target.value)}
            className={`flex-1 min-h-40 w-full resize-none rounded border border-canvas-border bg-canvas-bg p-3 font-mono text-xs leading-6 ${following ? 'opacity-80' : ''}`} />}
        {!isNew && document && <section aria-label="Repository file" className="rounded border border-canvas-border p-3 text-[11px] space-y-2">
          <h3 className="text-xs font-semibold flex items-center gap-1.5"><GitBranch size={13} className="text-emerald-300" /> Follow a file in a repository</h3>
          {document.source ? <>
            <p className="break-all"><span className="text-canvas-muted">File:</span> {document.source.path}</p>
            <p className="text-canvas-muted">
              {document.source.mode === 'remote'
                ? `Remote branch mode: fetches ${document.source.branch ?? 'the upstream branch'} every 5 minutes and reads the file from it. Your checkout is never changed.`
                : `Working copy mode: updates within seconds whenever the file on disk changes${document.source.branch ? ` (checked out: ${document.source.branch})` : ''}.`}
              {document.source.commit ? ` Last commit: ${document.source.commit}.` : ''}
              {document.source.synced_at ? ` Checked ${new Date(document.source.synced_at).toLocaleTimeString()}.` : ''}
            </p>
            {document.source.error && <p role="alert" className="text-amber-300">{document.source.error}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => void action(async () => show(await syncDocumentSource(documentId)))}>
                <RefreshCw size={12} /> Sync now</button>
              <button type="button" className={button} disabled={busy} onClick={() => void action(async () => show(await markdownDocumentFile(documentId, { open: true })))}>
                Open file</button>
              <button type="button" className={button} disabled={busy} onClick={() => {
                if (window.confirm('Stop following this file? The document keeps its current content and becomes editable here.')) {
                  void action(async () => show(await unfollowDocumentSource(documentId)));
                }
              }}>Stop following</button>
            </div>
          </> : <>
            <div className="flex flex-wrap gap-2 items-end">
              <label className="flex-1 min-w-64">Markdown file path
                <input aria-label="Repository file path" value={sourcePath} disabled={busy} placeholder="/Users/you/repos/specs/feature.md"
                  onChange={(event) => setSourcePath(event.target.value)}
                  className="block w-full mt-1 p-1.5 rounded border border-canvas-border bg-canvas-bg font-mono" />
              </label>
              <button type="button" className={button} disabled={busy} title="Choose a file (macOS)"
                onClick={() => void action(async () => { const picked = await pickDocumentSourceFile(); if (picked) setSourcePath(picked); })}>
                <FolderOpen size={12} /> Choose...</button>
            </div>
            <fieldset className="flex flex-wrap gap-4 items-center">
              <legend className="sr-only">Sync mode</legend>
              <label className="flex items-center gap-1"><input type="radio" name="source-mode" checked={sourceMode === 'working'} onChange={() => setSourceMode('working')} />
                Working copy (follows the file on disk)</label>
              <label className="flex items-center gap-1"><input type="radio" name="source-mode" checked={sourceMode === 'remote'} onChange={() => setSourceMode('remote')} />
                Remote branch (fetches the latest pushed version)</label>
              {sourceMode === 'remote' && <input aria-label="Remote branch" value={sourceBranch} onChange={(event) => setSourceBranch(event.target.value)}
                placeholder="upstream, or e.g. origin/main" className="p-1 rounded border border-canvas-border bg-canvas-bg font-mono w-48" />}
            </fieldset>
            <button type="button" className={button} disabled={busy || dirty || !sourcePath.trim()}
              title={dirty ? 'Save or discard your edits first' : undefined}
              onClick={() => {
                if (!document.content.trim() || window.confirm('Replace this document\'s content with the followed file? Earlier reviews keep their captured text.')) {
                  void action(async () => show(await followDocumentSource(documentId, {
                    path: sourcePath.trim(), mode: sourceMode, ...(sourceMode === 'remote' && sourceBranch.trim() ? { branch: sourceBranch.trim() } : {}),
                  })));
                }
              }}><GitBranch size={12} /> Follow file</button>
          </>}
        </section>}
        {!isNew && <div className="text-[11px] text-canvas-muted">
          <p>Connect an arrow into this document to give its AI review context. Connect from this document to share it with a session. History shares the full text; Summary shares a preview. Boundary rules still apply.</p>
          <p className={`mt-1 ${contextError ? 'text-amber-300' : ''}`}>{contextError
            ? `Incoming context could not be loaded: ${contextError}`
            : `Incoming context: ${sources.length ? sources.map((source) => `${source.source_name} (${source.type}${source.error ? ', unavailable' : ''})`).join(', ') : 'None. Add connections on the map.'}`}</p>
        </div>}
        {document?.local_file && <div className="text-[11px]">
          <p className="break-all text-canvas-muted">{document.local_file.path}</p>
          {document.local_file.error && <p role="alert" className="text-amber-300">{document.local_file.error}</p>}
        </div>}
        <footer className="flex flex-wrap gap-2 items-center">
          <button type="button" className={`${button} bg-indigo-500/20 text-indigo-200`} disabled={busy || !name.trim() || !isNew && !dirty} onClick={save}>{isNew ? 'Add to map' : 'Save document'}</button>
          {!isNew && document && <>
            {!following && <button type="button" className={button} disabled={busy || dirty} onClick={() => void action(async () => show(await markdownDocumentFile(documentId, { open: true })))}>Open local file</button>}
            {!following && <button type="button" className={button} disabled={busy || dirty || !document.local_file} onClick={() => void action(async () => show(await markdownDocumentFile(documentId, {}, true)))}>Reload from file</button>}
            {!following && document.local_file && <button type="button" className={button} disabled={busy || dirty} onClick={() => {
              if (window.confirm('Back up the local file and replace it with the saved document? The backup stays next to the file.')) {
                void action(async () => show(await markdownDocumentFile(documentId, { replace: true })));
              }
            }}>Replace local file</button>}
            <button type="button" className={`${button} ml-auto`} disabled={busy || dirty}
              title="Create a new session node that receives this document in full"
              onClick={() => void action(async () => {
                const created = await documentToSession(documentId);
                addSession(created.session);
                setNotice({ text: `Created the session "${created.session.name}" with this document shared in full. Start it from the map.`, sessionId: created.session.id });
              })}><SquareTerminal size={13} /> New session</button>
            <button type="button" className={button} disabled={busy || dirty || !content.trim()} onClick={() => {
              setDocumentEditor(null); setReviewSession(documentId);
            }}><MessageSquare size={13} /> Review document</button>
          </>}
          <span className="text-[11px] text-canvas-muted">{dirty ? 'Unsaved changes' : 'Saved'}</span>
        </footer>
      </div>}
    </div>
  </div>;
}
