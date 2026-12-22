import React, { useEffect, useMemo, useState } from 'react';
import { Copy, RefreshCw, Trash2, X, Zap } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  addTriggerTarget, checkTrigger, deleteTrigger, fireTrigger, removeTriggerTarget, rotateTriggerSecret, updateTrigger, type TriggerPatch,
} from '../../lib/api/api';
import type { Trigger, TriggerConfig, TriggerKind } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import { TRIGGER_KIND_LABEL, TriggerKindIcon, relativeTime } from '../nodes/TriggerNode';

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-orange-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const label = 'text-[10px] font-semibold uppercase tracking-wide text-canvas-muted';

const DEFAULT_INTERVAL: Record<TriggerKind, number> = { webhook: 0, file: 30, github_pr: 120, command: 300 };

/** The config fields for one trigger kind; saved together with the Save button. */
function ConfigForm({ trigger, busy, onSave }: { trigger: Trigger; busy: boolean; onSave: (config: TriggerConfig) => void }) {
  const [draft, setDraft] = useState<TriggerConfig>(trigger.config);
  const [extensions, setExtensions] = useState((trigger.config.extensions ?? []).join(', '));
  useEffect(() => { setDraft(trigger.config); setExtensions((trigger.config.extensions ?? []).join(', ')); }, [trigger.id, trigger.updated_at]);
  if (trigger.kind === 'webhook') return null;
  const save = () => onSave({
    ...draft,
    ...(trigger.kind === 'file' ? { extensions: extensions.split(/[\s,]+/).map((ext) => ext.trim()).filter(Boolean) } : {}),
  });
  return (
    <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {trigger.kind === 'file' && (
        <>
          <input className={input} aria-label="Folder or file to watch" placeholder="Folder or file to watch, e.g. ~/project/docs" value={draft.path ?? ''} onChange={(e) => setDraft({ ...draft, path: e.target.value })} />
          <input className={input} aria-label="File types" placeholder="Only these file types (optional), e.g. .md, .ts" value={extensions} onChange={(e) => setExtensions(e.target.value)} />
        </>
      )}
      {trigger.kind === 'github_pr' && (
        <input className={input} aria-label="Repository" placeholder="owner/repo" value={draft.repo ?? ''} onChange={(e) => setDraft({ ...draft, repo: e.target.value })} />
      )}
      {trigger.kind === 'command' && (
        <>
          <input className={`${input} font-mono`} aria-label="Command" placeholder="Shell command; fires when its output changes" value={draft.command ?? ''} onChange={(e) => setDraft({ ...draft, command: e.target.value })} />
          <input className={input} aria-label="Working folder" placeholder="Run in folder (optional)" value={draft.cwd ?? ''} onChange={(e) => setDraft({ ...draft, cwd: e.target.value })} />
        </>
      )}
      <div className="flex items-center gap-2 text-[11px] text-canvas-muted">
        <label className="flex items-center gap-1">
          Check every
          <input type="number" min={10} className={`${input} !w-16`} aria-label="Check interval in seconds"
            value={draft.intervalSeconds ?? DEFAULT_INTERVAL[trigger.kind]}
            onChange={(e) => setDraft({ ...draft, intervalSeconds: Number(e.target.value) })} />
          s
        </label>
        <button type="submit" className={`${smallButton} ml-auto`} disabled={busy}>Save</button>
      </div>
      {trigger.kind === 'command' && <p className="text-[10px] text-amber-300/80">The command runs on this computer with your rights.</p>}
    </form>
  );
}

export default function TriggerPanel() {
  const triggerId = useStore((state) => state.triggerId);
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeTrigger = useStore((state) => state.closeTrigger);
  const upsertTrigger = useStore((state) => state.upsertTrigger);
  const trigger: Trigger | undefined = messaging?.triggers?.find((candidate) => candidate.id === triggerId);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(trigger?.name ?? '');
  const [instructions, setInstructions] = useState(trigger?.instructions ?? '');
  const [note, setNote] = useState('');
  const [target, setTarget] = useState('');
  useEffect(() => { setName(trigger?.name ?? ''); setInstructions(trigger?.instructions ?? ''); }, [trigger?.id, trigger?.name, trigger?.instructions]);

  const candidates = useMemo(() => {
    if (!trigger) return [];
    const taken = new Set(trigger.targets.map((t) => t.target_id));
    const sessionOptions = sessions
      .filter((session) => session.tab_id === trigger.tab_id && session.kind !== 'document' && !taken.has(session.id))
      .map((session) => ({ id: session.id, kind: 'session' as const, name: session.name }));
    const queueOptions = (messaging?.queues ?? [])
      .filter((queue) => queue.tab_id === trigger.tab_id && !taken.has(queue.id))
      .map((queue) => ({ id: queue.id, kind: 'queue' as const, name: `Queue: ${queue.name}` }));
    return [...sessionOptions, ...queueOptions];
  }, [trigger, sessions, messaging?.queues]);

  if (!trigger) {
    return (
      <RightPanelFrame panel="trigger" title="Trigger" icon={<Zap size={16} className="text-orange-300" />} widthClass="w-[390px]" resizable onClose={closeTrigger}>
        <p className="p-4 text-xs text-canvas-muted">This trigger no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await action();
      const next = result && typeof result === 'object' && 'trigger' in result ? (result as { trigger: Trigger }).trigger : result;
      if (next && typeof next === 'object' && 'targets' in next && 'events' in next) upsertTrigger(next as Trigger);
      return result;
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return null; } finally { setBusy(false); }
  };
  const patch = (value: TriggerPatch) => run(() => updateTrigger(trigger.id, value));
  const hookUrl = `${window.location.origin}/api/hooks/${trigger.id}`;
  const curl = `curl -X POST -H "X-AI-Space-Hook-Secret: ${trigger.secret}" -H "Content-Type: application/json" -d '{"text":"hello"}' ${hookUrl}`;
  const report = (result: unknown) => {
    if (!result || typeof result !== 'object') return;
    const { sent = 0, skipped = 0, error: checkError } = result as { sent?: number; skipped?: number; error?: string };
    setNotice(checkError ? null : sent ? `Sent to ${sent} target${sent === 1 ? '' : 's'}.` : skipped ? 'Skipped (no targets or hourly limit).' : 'Nothing new.');
    if (checkError) setError(checkError);
  };

  return (
    <RightPanelFrame
      panel="trigger"
      title={trigger.name}
      subtitle={`Trigger · ${TRIGGER_KIND_LABEL[trigger.kind]} · ${trigger.enabled ? 'on' : 'off'}`}
      icon={<Zap size={16} className="text-orange-300" />}
      widthClass="w-[390px]"
      resizable
      onClose={closeTrigger}
    >
      <div className="space-y-3 p-3" data-trigger-panel={trigger.id}>
        {error && <p className="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-200">{error}</p>}
        {notice && <p className="rounded border border-emerald-400/40 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-200" role="status">{notice}</p>}

        <div className="space-y-1.5">
          <input className={input} aria-label="Trigger name" value={name} onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name !== trigger.name) void patch({ name }); }} />
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-canvas-muted">
            <span className="flex items-center gap-1"><TriggerKindIcon kind={trigger.kind} size={12} className="text-orange-300" />{TRIGGER_KIND_LABEL[trigger.kind]}</span>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={!!trigger.enabled} disabled={busy} onChange={(e) => patch({ enabled: e.target.checked })} />
              On
            </label>
            <label className="flex items-center gap-1" title="Fires above this are skipped">
              Max
              <input type="number" min={1} max={600} className={`${input} !w-14`} defaultValue={trigger.max_per_hour} key={`max-${trigger.max_per_hour}`}
                onBlur={(e) => { const value = Number(e.target.value); if (value !== trigger.max_per_hour) void patch({ maxPerHour: value }); }} />
              / hour
            </label>
          </div>
        </div>

        {trigger.kind === 'webhook' ? (
          <div className="space-y-1">
            <p className={label}>Webhook</p>
            <div className="flex items-center gap-1">
              <code className="min-w-0 flex-1 truncate rounded bg-canvas-bg px-1.5 py-0.5 text-[10px] text-canvas-text" title={hookUrl}>{hookUrl}</code>
              <button type="button" className="text-canvas-muted hover:text-canvas-text" title="Copy a curl example" aria-label="Copy curl example"
                onClick={() => { void navigator.clipboard?.writeText(curl); setNotice('Copied a curl example.'); }}><Copy size={12} /></button>
            </div>
            <p className="text-[10px] text-canvas-muted">Send POST with header <code>X-AI-Space-Hook-Secret</code>. The request body goes to the targets.</p>
            <div className="flex items-center gap-1">
              <code className="min-w-0 flex-1 truncate rounded bg-canvas-bg px-1.5 py-0.5 text-[10px] text-canvas-muted" data-hook-secret>{trigger.secret}</code>
              <button type="button" className={smallButton} disabled={busy} title="Old secret stops working"
                onClick={() => { if (window.confirm('Make a new secret? The old one stops working.')) void run(() => rotateTriggerSecret(trigger.id)); }}>New secret</button>
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <p className={label}>Watch</p>
            <ConfigForm trigger={trigger} busy={busy} onSave={(config) => void patch({ config })} />
            <p className="text-[10px] text-canvas-muted">
              Last look {relativeTime(trigger.last_checked_at)}{!trigger.baseline && trigger.enabled ? ' · the first look only records what is there now' : ''}
            </p>
          </div>
        )}
        {trigger.last_error && <p className="rounded border border-rose-400/30 px-2 py-1 text-[11px] text-rose-300" data-trigger-error>{trigger.last_error}</p>}

        <div className="space-y-1">
          <p className={label}>Instructions for the targets</p>
          <textarea className={`${input} min-h-[52px]`} aria-label="Trigger instructions" placeholder="What a session should do when this fires"
            value={instructions} onChange={(e) => setInstructions(e.target.value)}
            onBlur={() => { if (instructions !== trigger.instructions) void patch({ instructions }); }} />
        </div>

        <div className="space-y-1">
          <p className={label}>Targets</p>
          {trigger.targets.length === 0 && <p className="text-[11px] text-canvas-muted/80">Draw a line from the trigger to a session or a queue.</p>}
          <ul className="space-y-0.5">
            {trigger.targets.map((t) => (
              <li key={t.target_id} className="flex items-center gap-1.5 text-xs text-canvas-text" data-trigger-target={t.target_kind}>
                <span className="truncate">{t.target_kind === 'queue' ? `Queue: ${t.target_name}` : t.target_name}</span>
                <button type="button" className="ml-auto text-canvas-muted hover:text-rose-300" aria-label={`Remove ${t.target_name}`} title="Remove" disabled={busy}
                  onClick={() => run(() => removeTriggerTarget(trigger.id, t.target_id))}><X size={12} /></button>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-1">
            <select className={input} aria-label="Add target" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Add a target…</option>
              {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button type="button" className={smallButton} disabled={busy || !target}
              onClick={() => { const pick = candidates.find((c) => c.id === target); if (pick) void run(() => addTriggerTarget(trigger.id, pick.id, pick.kind)).then(() => setTarget('')); }}>Add</button>
          </div>
        </div>

        <div className="space-y-1">
          <p className={label}>Test</p>
          <div className="flex items-center gap-1">
            <input className={input} aria-label="Fire note" placeholder="Optional note" value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="button" className={smallButton} disabled={busy} onClick={() => void run(() => fireTrigger(trigger.id, note.trim() || undefined)).then((r) => { report(r); if (r) setNote(''); })}>Fire now</button>
            {trigger.kind !== 'webhook' && (
              <button type="button" className={smallButton} disabled={busy} title="Look for changes now" onClick={() => void run(() => checkTrigger(trigger.id)).then(report)}>
                <RefreshCw size={11} className="inline" /> Check
              </button>
            )}
          </div>
        </div>

        <div className="space-y-1">
          <p className={label}>History · fired {trigger.fire_count}×</p>
          {trigger.events.length === 0
            ? <p className="text-[11px] text-canvas-muted">Not fired yet.</p>
            : (
              <ul className="space-y-1">
                {trigger.events.map((event) => (
                  <li key={event.id} className="rounded bg-canvas-bg/50 px-2 py-1" data-trigger-event={event.status}>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className={event.status === 'sent' ? 'text-emerald-300' : 'text-amber-300'}>{event.status}</span>
                      <span className="min-w-0 flex-1 truncate text-canvas-text" title={event.summary}>{event.summary}</span>
                      <span className="shrink-0 text-[9px] text-canvas-muted">{relativeTime(event.created_at)}</span>
                    </div>
                    {event.note && <p className="text-[10px] text-canvas-muted">{event.note}</p>}
                    {event.detail && <p className="line-clamp-3 whitespace-pre-wrap font-mono text-[10px] text-canvas-muted">{event.detail}</p>}
                  </li>
                ))}
              </ul>
            )}
        </div>

        <button type="button" className="flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-300" disabled={busy}
          onClick={() => { if (window.confirm(`Delete trigger "${trigger.name}"?`)) void run(async () => { await deleteTrigger(trigger.id); closeTrigger(); }); }}>
          <Trash2 size={12} /> Delete trigger
        </button>
      </div>
    </RightPanelFrame>
  );
}
