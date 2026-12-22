import React, { useEffect, useMemo, useState } from 'react';
import { ListOrdered, Pause, Play, RotateCcw, Trash2, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  addQueueItems, addQueueLink, clearQueueItems, deleteQueue, deleteQueueItem, removeQueueLink, retryQueueItem, updateQueue, type QueuePatch,
} from '../../lib/api/api';
import type { QueueItem, QueueLink, WorkQueue } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import { relativeTime } from '../nodes/TriggerNode';

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-teal-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const statusStyle: Record<QueueItem['status'], string> = {
  waiting: 'text-teal-300 border-teal-400/40',
  taken: 'text-sky-300 border-sky-400/40',
  done: 'text-emerald-300 border-emerald-400/40',
  failed: 'text-rose-300 border-rose-400/40',
};

function ItemRow({ item, busy, onRetry, onDelete }: { item: QueueItem; busy: boolean; onRetry: () => void; onDelete: () => void }) {
  return (
    <li className="rounded border border-canvas-border bg-canvas-bg/50 px-2 py-1.5" data-queue-item={item.id} data-status={item.status}>
      <div className="flex items-start gap-1.5">
        <span className={`mt-0.5 shrink-0 rounded-full border px-1.5 text-[9px] font-semibold uppercase ${statusStyle[item.status]}`}>{item.status}</span>
        <span className="min-w-0 flex-1 break-words text-xs text-canvas-text">{item.title}</span>
        {(item.status === 'failed' || item.status === 'done') && (
          <button type="button" className="shrink-0 text-canvas-muted hover:text-canvas-text" title="Put back in line" aria-label="Retry item" disabled={busy} onClick={onRetry}><RotateCcw size={12} /></button>
        )}
        <button type="button" className="shrink-0 text-canvas-muted hover:text-rose-300" title="Delete item" aria-label="Delete item" disabled={busy} onClick={onDelete}><Trash2 size={12} /></button>
      </div>
      {item.body && <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-[11px] text-canvas-muted">{item.body}</p>}
      <p className="mt-0.5 text-[10px] text-canvas-muted">
        Added by {item.added_by} · {relativeTime(item.created_at)}
        {item.owner_name && ` · ${item.status === 'taken' ? 'taken by' : 'by'} ${item.owner_name}`}
        {item.attempts > 1 && ` · attempt ${item.attempts}`}
      </p>
      {item.result && <p className="mt-0.5 whitespace-pre-wrap text-[11px] text-emerald-300/90">{item.result}</p>}
      {item.error && <p className="mt-0.5 whitespace-pre-wrap text-[11px] text-rose-300/90">{item.error}</p>}
    </li>
  );
}

export default function QueuePanel() {
  const queueId = useStore((state) => state.queueId);
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeQueue = useStore((state) => state.closeQueue);
  const upsertQueue = useStore((state) => state.upsertQueue);
  const queue: WorkQueue | undefined = messaging?.queues?.find((candidate) => candidate.id === queueId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState('');
  const [name, setName] = useState(queue?.name ?? '');
  const [description, setDescription] = useState(queue?.description ?? '');
  const [view, setView] = useState<'open' | 'finished'>('open');
  const [adding, setAdding] = useState<{ role: QueueLink['role']; sessionId: string }>({ role: 'worker', sessionId: '' });
  useEffect(() => { setName(queue?.name ?? ''); setDescription(queue?.description ?? ''); }, [queue?.id, queue?.name, queue?.description]);

  const candidates = useMemo(() => {
    if (!queue) return [];
    return sessions.filter((session) => session.tab_id === queue.tab_id && session.kind !== 'document'
      && !queue.links.some((link) => link.session_id === session.id && link.role === adding.role));
  }, [queue, sessions, adding.role]);

  if (!queue) {
    return (
      <RightPanelFrame panel="queue" title="Queue" icon={<ListOrdered size={16} className="text-teal-300" />} widthClass="w-[390px]" resizable onClose={closeQueue}>
        <p className="p-4 text-xs text-canvas-muted">This queue no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      const next = result && typeof result === 'object' && 'queue' in result ? (result as { queue: WorkQueue }).queue : result;
      if (next && typeof next === 'object' && 'items' in next && 'links' in next) upsertQueue(next as WorkQueue);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const patch = (value: QueuePatch) => run(() => updateQueue(queue.id, value));
  const items = queue.items.filter((item) => (view === 'open' ? item.status === 'waiting' || item.status === 'taken' : item.status === 'done' || item.status === 'failed'));
  const finished = queue.counts.done + queue.counts.failed;
  const workers = queue.links.filter((link) => link.role === 'worker');
  const producers = queue.links.filter((link) => link.role === 'producer');

  const LinkList = ({ title, links, hint }: { title: string; links: QueueLink[]; hint: string }) => (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">{title}</p>
      {links.length === 0 && <p className="text-[11px] text-canvas-muted/80">{hint}</p>}
      <ul className="space-y-0.5">
        {links.map((link) => {
          return (
            <li key={`${link.session_id}-${link.role}`} className="flex items-center gap-1.5 text-xs text-canvas-text" data-link-role={link.role}>
              <span className="truncate">{link.session_name}</span>
              {link.role === 'worker' && link.last_wake_at && <span className="text-[10px] text-canvas-muted">woken {relativeTime(link.last_wake_at)}</span>}
              <button type="button" className="ml-auto text-canvas-muted hover:text-rose-300" aria-label={`Unlink ${link.session_name}`} title="Unlink" disabled={busy}
                onClick={() => run(() => removeQueueLink(queue.id, link.session_id, link.role))}><X size={12} /></button>
            </li>
          );
        })}
      </ul>
      {links.filter((link) => messaging?.waiting?.[link.session_id]).map((link) => (
        <p key={`note-${link.session_id}`} className="text-[10px] text-amber-300/90">{link.session_name}: {messaging?.waiting?.[link.session_id]}</p>
      ))}
    </div>
  );

  return (
    <RightPanelFrame
      panel="queue"
      title={queue.name}
      subtitle={`Queue · ${queue.counts.waiting} waiting · ${queue.counts.taken} taken · ${queue.counts.done} done · ${queue.counts.failed} failed`}
      icon={<ListOrdered size={16} className="text-teal-300" />}
      widthClass="w-[390px]"
      resizable
      onClose={closeQueue}
    >
      <div className="space-y-3 p-3" data-queue-panel={queue.id}>
        {error && <p className="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-200">{error}</p>}
        <div className="space-y-1.5">
          <input className={input} aria-label="Queue name" value={name} onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name !== queue.name) void patch({ name }); }} />
          <textarea className={`${input} min-h-[44px]`} aria-label="Queue description" placeholder="What this queue is for (workers see it)"
            value={description} onChange={(e) => setDescription(e.target.value)}
            onBlur={() => { if (description !== queue.description) void patch({ description }); }} />
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-canvas-muted">
            <button type="button" className={smallButton} disabled={busy} onClick={() => patch({ paused: !queue.paused })}>
              {queue.paused ? <><Play size={11} className="mr-1 inline" />Resume</> : <><Pause size={11} className="mr-1 inline" />Pause</>}
            </button>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={!!queue.auto_wake} disabled={busy} onChange={(e) => patch({ autoWake: e.target.checked })} />
              Wake workers
            </label>
            <label className="flex items-center gap-1" title="How long a worker may hold an item before it goes back in line">
              Lease
              <input type="number" min={1} max={1440} className={`${input} !w-14`} defaultValue={queue.lease_minutes} key={`lease-${queue.lease_minutes}`}
                onBlur={(e) => { const value = Number(e.target.value); if (value !== queue.lease_minutes) void patch({ leaseMinutes: value }); }} />
              min
            </label>
            <label className="flex items-center gap-1" title="Tries before an item fails">
              Tries
              <input type="number" min={1} max={20} className={`${input} !w-12`} defaultValue={queue.max_attempts} key={`tries-${queue.max_attempts}`}
                onBlur={(e) => { const value = Number(e.target.value); if (value !== queue.max_attempts) void patch({ maxAttempts: value }); }} />
            </label>
          </div>
        </div>

        <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); if (lines.trim()) void run(() => addQueueItems(queue.id, lines)).then(() => setLines('')); }}>
          <textarea className={`${input} min-h-[60px]`} aria-label="New items" placeholder="Add work: one item per line" value={lines} onChange={(e) => setLines(e.target.value)} />
          <button type="submit" className={smallButton} disabled={busy || !lines.trim()}>Add items</button>
        </form>

        <div className="grid grid-cols-2 gap-3">
          <LinkList title="Producers (add work)" links={producers} hint="Draw a line from a session to the queue." />
          <LinkList title="Workers (do work)" links={workers} hint="Draw a line from the queue to a session." />
        </div>
        <div className="flex items-center gap-1">
          <select className={`${input} !w-24`} aria-label="Link role" value={adding.role} onChange={(e) => setAdding({ role: e.target.value as QueueLink['role'], sessionId: '' })}>
            <option value="worker">Worker</option>
            <option value="producer">Producer</option>
          </select>
          <select className={input} aria-label="Session to link" value={adding.sessionId} onChange={(e) => setAdding({ ...adding, sessionId: e.target.value })}>
            <option value="">Add a session…</option>
            {candidates.map((session) => <option key={session.id} value={session.id}>{session.name}</option>)}
          </select>
          <button type="button" className={smallButton} disabled={busy || !adding.sessionId}
            onClick={() => run(() => addQueueLink(queue.id, adding.sessionId, adding.role)).then(() => setAdding({ ...adding, sessionId: '' }))}>Add</button>
        </div>

        <div>
          <div className="mb-1 flex items-center gap-1">
            {(['open', 'finished'] as const).map((value) => (
              <button key={value} type="button" onClick={() => setView(value)}
                className={`rounded px-2 py-0.5 text-[11px] ${view === value ? 'bg-teal-500/20 text-teal-200' : 'text-canvas-muted hover:text-canvas-text'}`}>
                {value === 'open' ? `Open (${queue.counts.waiting + queue.counts.taken})` : `Finished (${finished})`}
              </button>
            ))}
            {view === 'finished' && finished > 0 && (
              <button type="button" className={`${smallButton} ml-auto`} disabled={busy} onClick={() => run(() => clearQueueItems(queue.id, 'finished'))}>Clear finished</button>
            )}
            {view === 'open' && queue.counts.waiting > 0 && (
              <button type="button" className={`${smallButton} ml-auto`} disabled={busy} onClick={() => { if (window.confirm('Remove every waiting item?')) void run(() => clearQueueItems(queue.id, 'waiting')); }}>Clear waiting</button>
            )}
          </div>
          {items.length === 0
            ? <p className="text-[11px] text-canvas-muted">{view === 'open' ? 'Nothing waiting.' : 'Nothing finished yet.'}</p>
            : (
              <ul className="space-y-1">
                {items.map((item) => (
                  <ItemRow key={item.id} item={item} busy={busy}
                    onRetry={() => run(() => retryQueueItem(queue.id, item.id))}
                    onDelete={() => run(() => deleteQueueItem(queue.id, item.id))} />
                ))}
              </ul>
            )}
        </div>

        <button type="button" className="flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-300" disabled={busy}
          onClick={() => { if (window.confirm(`Delete queue "${queue.name}" and all its items?`)) void run(async () => { await deleteQueue(queue.id); closeQueue(); }); }}>
          <Trash2 size={12} /> Delete queue
        </button>
      </div>
    </RightPanelFrame>
  );
}
