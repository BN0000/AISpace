import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight, ChevronDown, ChevronRight, CircleAlert, ExternalLink, FileText, Loader2, Pencil, Play, Plus, Rocket, Search, Trash2, X,
} from 'lucide-react';
import { checkRelease, createRelease, deleteRelease, fetchReleases, fetchScheduledAgents, updateRelease } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import {
  CHECK_EVERY_OPTIONS, DEFAULT_RINGS, RING_PRESETS, HEALTH_META, HEALTH_OPTIONS, RING_STATE_META, RING_STATE_OPTIONS, draftFromRelease, dueLabel,
  emptyReleaseDraft, filterReleases, needsAttention, releaseDateLabel, releaseDraftProblem, releasePayload, ringShort, sameRings,
  type Release, type ReleaseDraft, type ReleaseFilter, type Ring, type RingPreset,
} from '../../lib/projects/releases';
import { relativeTime, scheduleLabel, type ScheduledAgent } from '../../lib/projects/scheduledAgents';
import { MarkdownContent } from '../documents/MarkdownView';
import AgentAvatar from '../common/AgentAvatar';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';

const buttonClass =
  'flex items-center gap-1.5 rounded-lg border border-canvas-border px-2.5 py-1.5 text-xs text-canvas-text hover:border-canvas-accent disabled:opacity-50';
const inputClass =
  'w-full rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-1.5 text-xs text-canvas-text outline-none focus:border-canvas-accent';

const FILTERS: { value: ReleaseFilter; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'attention', label: 'Needs you' },
  { value: 'done', label: 'Done' },
  { value: 'all', label: 'All' },
];

function HealthBadge({ health }: { health: Release['health'] }) {
  const meta = HEALTH_META[health];
  return <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.className}`}>{meta.label}</span>;
}

function RingPills({ release }: { release: Release }) {
  return (
    <div className="flex flex-wrap items-center gap-1" aria-label="Rings">
      {release.rings.map((ring) => {
        const meta = RING_STATE_META[ring.state];
        const current = release.currentRing?.toLowerCase() === ring.name.toLowerCase();
        const tip = [`${ring.name}: ${meta.label}`, ring.date ? releaseDateLabel(ring.date) : null, ring.note].filter(Boolean).join(' · ');
        return (
          <span key={ring.name} title={tip} aria-label={tip}
            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${meta.className} ${current ? 'ring-1 ring-canvas-accent' : ''}`}>
            {ringShort(ring.name)}
          </span>
        );
      })}
    </div>
  );
}

function NextStep({ release, now }: { release: Release; now: Date }) {
  const due = dueLabel(release.nextDate, now);
  if (!release.currentRing && !release.nextRing && !release.nextDate) return <span className="text-canvas-muted">—</span>;
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-1 whitespace-nowrap">
        <span>{release.currentRing ?? '—'}</span>
        <ArrowRight size={11} className="text-canvas-muted" />
        <span className="font-medium">{release.nextRing ?? '—'}</span>
      </div>
      {release.nextDate && (
        <div className="whitespace-nowrap text-[11px] text-canvas-muted">
          {releaseDateLabel(release.nextDate)}
          {due && <span className={due.overdue ? 'ml-1 font-semibold text-red-400' : 'ml-1'}>({due.text})</span>}
        </div>
      )}
    </div>
  );
}

function AgentCell({ release, onCheck, onOpenRun, checking }: {
  release: Release; onCheck: () => void; onOpenRun: (runId: string) => void; checking: boolean;
}) {
  const agent = release.agent;
  if (!agent) return <span className="text-[11px] text-canvas-muted">No agent · edit to add one</span>;
  const running = agent.running || checking;
  return (
    <div className="flex items-start gap-2">
      <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={22} />
      <div className="min-w-0 space-y-0.5 text-[11px]">
        <div className="truncate text-canvas-text" title={agent.name}>{agent.name}</div>
        <div className="text-canvas-muted">{agent.enabled ? scheduleLabel(agent.schedule) : 'Paused'}</div>
        <div className="text-canvas-muted">
          {running
            ? <span className="flex items-center gap-1 text-sky-300"><Loader2 size={11} className="animate-spin" /> Checking…</span>
            : `Checked ${release.lastCheckedAt ? relativeTime(release.lastCheckedAt) : 'never'}`}
        </div>
        <div className="flex gap-2 pt-0.5">
          <button onClick={onCheck} disabled={running} className="flex items-center gap-1 text-canvas-accent hover:underline disabled:opacity-50">
            <Play size={10} /> Check now
          </button>
          {(release.lastRunId ?? agent.lastRun?.id) && (
            <button onClick={() => onOpenRun((release.lastRunId ?? agent.lastRun?.id)!)} className="flex items-center gap-1 text-canvas-muted hover:text-canvas-text hover:underline">
              <FileText size={10} /> Report
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function RingsEditor({ rings, onChange }: { rings: Ring[]; onChange: (rings: Ring[]) => void }) {
  const patch = (index: number, value: Partial<Ring>) => onChange(rings.map((ring, i) => (i === index ? { ...ring, ...value } : ring)));
  return (
    <div className="space-y-1.5">
      {rings.map((ring, index) => (
        <div key={index} className="grid grid-cols-[1fr_120px_130px_1.3fr_auto] items-center gap-1.5">
          <input className={inputClass} value={ring.name} aria-label={`Ring ${index + 1} name`} onChange={(e) => patch(index, { name: e.target.value })} />
          <select className={inputClass} value={ring.state} aria-label={`${ring.name || 'Ring'} state`} onChange={(e) => patch(index, { state: e.target.value as Ring['state'] })}>
            {RING_STATE_OPTIONS.map((state) => <option key={state} value={state}>{RING_STATE_META[state].label}</option>)}
          </select>
          <input type="date" className={inputClass} value={ring.date?.slice(0, 10) ?? ''} aria-label={`${ring.name || 'Ring'} date`}
            onChange={(e) => patch(index, { date: e.target.value || null })} />
          <input className={inputClass} value={ring.note ?? ''} placeholder="Note" aria-label={`${ring.name || 'Ring'} note`}
            onChange={(e) => patch(index, { note: e.target.value || null })} />
          <button onClick={() => onChange(rings.filter((_, i) => i !== index))} className="rounded p-1 text-canvas-muted hover:text-red-400"
            aria-label={`Remove ring ${ring.name}`}>
            <X size={13} />
          </button>
        </div>
      ))}
      <button onClick={() => onChange([...rings, { name: '', state: 'off', date: null, note: null }])} className="flex items-center gap-1 text-xs text-canvas-accent hover:underline">
        <Plus size={12} /> Add ring
      </button>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-canvas-text">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-canvas-muted">{hint}</span>}
    </label>
  );
}

function ReleaseEditor({ release, defaultRings, ringPresets, agents, freeAgentIds, onClose, onSaved }: {
  release: Release | null;
  defaultRings: string[];
  ringPresets: RingPreset[];
  agents: ScheduledAgent[];
  freeAgentIds: Set<string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<ReleaseDraft>(() => (release ? draftFromRelease(release) : emptyReleaseDraft(defaultRings)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<ReleaseDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const problem = releaseDraftProblem(draft);
  const choosable = agents.filter((agent) => freeAgentIds.has(agent.id) || agent.id === release?.agent?.id);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const save = async () => {
    if (problem) return;
    setSaving(true);
    setError(null);
    try {
      const body = releasePayload(draft, release);
      if (release) await updateRelease(release.id, body);
      else await createRelease(body);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  const agentModes: { value: ReleaseDraft['agentMode']; label: string }[] = [
    ...(release?.agent ? [{ value: 'keep' as const, label: `Keep ${release.agent.name}` }] : []),
    { value: 'new', label: 'New agent made for this release' },
    { value: 'existing', label: 'An agent I already have' },
    { value: 'none', label: 'No agent (I update it myself)' },
  ];

  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 ${PHONE_SHEET_BACKDROP}`} role="dialog" aria-label={release ? 'Edit release' : 'New release'}>
      <div className={`flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl ${PHONE_SHEET_PANEL}`}>
        <header className="flex items-center gap-2 border-b border-canvas-border px-4 py-3">
          <Rocket size={15} className="text-canvas-accent" />
          <h2 className="text-sm font-semibold">{release ? `Edit ${release.name}` : 'Follow a feature switch release'}</h2>
          <button onClick={onClose} className="ml-auto rounded p-1 text-canvas-muted hover:text-canvas-text" aria-label="Close"><X size={15} /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <Field label="Feature switch">
            <input className={inputClass} value={draft.name} autoFocus placeholder="newCheckoutFlow" onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Feature flag link" hint="Where the switch lives: your flag tool, config or work item.">
              <input className={inputClass} value={draft.flightUrl} placeholder="https://…" onChange={(e) => set({ flightUrl: e.target.value })} />
            </Field>
            <Field label="Tracking issue" hint="The issue or plan that tracks the rollout.">
              <input className={inputClass} value={draft.trackerUrl} placeholder="https://…" onChange={(e) => set({ trackerUrl: e.target.value })} />
            </Field>
          </div>
          <Field label="Notes" hint="Anything the agent should know: owners, where to look, rules for moving on.">
            <textarea className={`${inputClass} h-16 resize-y`} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} />
          </Field>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">Rings</span>
              {!release && (
                <label className="flex items-center gap-1.5 text-[11px] text-canvas-muted">
                  Start from
                  <select aria-label="Ring preset" className="rounded border border-canvas-border bg-canvas-bg px-1 py-0.5 text-[11px] text-canvas-text"
                    value={ringPresets.find((preset) => sameRings(preset.rings, draft.rings.map((ring) => ring.name)))?.id ?? ''}
                    onChange={(e) => {
                      const preset = ringPresets.find((p) => p.id === e.target.value);
                      if (preset) set({ rings: preset.rings.map((name) => ({ name, state: 'off', date: null, note: null })) });
                    }}>
                    <option value="" disabled>Custom</option>
                    {ringPresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                  </select>
                </label>
              )}
            </div>
            <RingsEditor rings={draft.rings} onChange={(rings) => set({ rings })} />
          </div>

          <div className="space-y-2 rounded-lg border border-canvas-border p-3">
            <span className="text-xs font-medium">Who checks it</span>
            <div className="space-y-1">
              {agentModes.map((mode) => (
                <label key={mode.value} className="flex items-center gap-2 text-xs">
                  <input type="radio" name="agentMode" checked={draft.agentMode === mode.value} onChange={() => set({ agentMode: mode.value })} />
                  {mode.label}
                </label>
              ))}
            </div>
            {draft.agentMode === 'new' && (
              <Field label="Check" hint="The agent reads the links, updates this row and tells you when you need to act. It runs once right after you save.">
                <select className={inputClass} value={draft.checkEvery} onChange={(e) => set({ checkEvery: e.target.value as ReleaseDraft['checkEvery'] })}>
                  {CHECK_EVERY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </Field>
            )}
            {draft.agentMode === 'existing' && (
              <Field label="Agent" hint="From now on its runs also fill this row. Each agent can follow one release.">
                <select className={inputClass} value={draft.agentId} onChange={(e) => set({ agentId: e.target.value })} aria-label="Agent">
                  <option value="">Pick an agent…</option>
                  {choosable.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </Field>
            )}
          </div>

          {release && (
            <details className="rounded-lg border border-canvas-border p-3">
              <summary className="cursor-pointer text-xs font-medium">Change the status by hand</summary>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <Field label="Health">
                  <select className={inputClass} value={draft.health} onChange={(e) => set({ health: e.target.value as ReleaseDraft['health'] })}>
                    {HEALTH_OPTIONS.map((health) => <option key={health} value={health}>{HEALTH_META[health].label}</option>)}
                  </select>
                </Field>
                <Field label="Next date">
                  <input type="date" className={inputClass} value={draft.nextDate} onChange={(e) => set({ nextDate: e.target.value })} />
                </Field>
                <Field label="Now in">
                  <input className={inputClass} value={draft.currentRing} onChange={(e) => set({ currentRing: e.target.value })} />
                </Field>
                <Field label="Next ring">
                  <input className={inputClass} value={draft.nextRing} onChange={(e) => set({ nextRing: e.target.value })} />
                </Field>
                <div className="col-span-2">
                  <Field label="Next step">
                    <input className={inputClass} value={draft.nextAction} onChange={(e) => set({ nextAction: e.target.value })} />
                  </Field>
                </div>
              </div>
            </details>
          )}
        </div>
        <footer className="flex items-center gap-2 border-t border-canvas-border px-4 py-3">
          <span className="text-[11px] text-red-400">{error ?? problem ?? ''}</span>
          <button onClick={onClose} className={`${buttonClass} ml-auto`}>Cancel</button>
          <button onClick={save} disabled={!!problem || saving}
            className="flex items-center gap-1.5 rounded-lg bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
            {saving && <Loader2 size={12} className="animate-spin" />}
            {release ? 'Save' : draft.agentMode === 'new' ? 'Add and check now' : 'Add'}
          </button>
        </footer>
      </div>
    </div>
  );
}

function DeleteDialog({ release, onClose, onDeleted }: { release: Release; onClose: () => void; onDeleted: () => void }) {
  const [alsoAgent, setAlsoAgent] = useState(!!release.agent?.name.startsWith('FS release:'));
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    try {
      await deleteRelease(release.id, alsoAgent && !!release.agent);
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-label="Remove release">
      <div className="w-full max-w-sm space-y-3 rounded-xl border border-canvas-border bg-canvas-surface p-4 text-xs">
        <p className="text-sm font-semibold">Remove {release.name}?</p>
        <p className="text-canvas-muted">The row leaves the table.</p>
        {release.agent && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={alsoAgent} onChange={(e) => setAlsoAgent(e.target.checked)} />
            Also delete its agent ({release.agent.name})
          </label>
        )}
        {error && <p className="text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className={buttonClass}>Cancel</button>
          <button onClick={remove} className="rounded-lg bg-red-600 px-3 py-1.5 text-white">Remove</button>
        </div>
      </div>
    </div>
  );
}

function Details({ release }: { release: Release }) {
  return (
    <div className="grid gap-4 px-4 pb-4 pt-1 text-xs md:grid-cols-[2fr_1fr]">
      <div className="space-y-2">
        {release.checkProblem && (
          <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-amber-200">
            <CircleAlert size={13} className="mt-0.5 shrink-0" /> {release.checkProblem}
          </div>
        )}
        {release.summary
          ? <MarkdownContent content={release.summary} compact />
          : <p className="text-canvas-muted">No summary yet. {release.agent ? 'Click Check now to fill it.' : 'Add an agent or edit the status by hand.'}</p>}
      </div>
      <div className="space-y-2 text-canvas-muted">
        <div className="space-y-1">
          {release.rings.map((ring) => (
            <div key={ring.name} className="flex gap-2">
              <span className="w-20 shrink-0 text-canvas-text">{ring.name}</span>
              <span>{RING_STATE_META[ring.state].label}{ring.date ? ` · ${releaseDateLabel(ring.date)}` : ''}{ring.note ? ` · ${ring.note}` : ''}</span>
            </div>
          ))}
        </div>
        {release.notes && <p className="whitespace-pre-wrap border-t border-canvas-border pt-2">{release.notes}</p>}
        {release.statusUpdatedAt && (
          <p className="border-t border-canvas-border pt-2">
            Status from {release.updatedBy === 'user' ? 'you' : release.updatedBy === 'agent' ? 'the agent' : release.updatedBy?.replace(/^session:/, 'session ')}
            {' · '}{relativeTime(release.statusUpdatedAt)}
          </p>
        )}
      </div>
    </div>
  );
}

export default function ReleasesSpace() {
  const close = useStore((s) => s.closeReleasesSpace);
  const releasesVersion = useStore((s) => s.releasesVersion);
  const scheduledVersion = useStore((s) => s.scheduledVersion);
  const setAttention = useStore((s) => s.setReleasesAttention);
  const openScheduledSpace = useStore((s) => s.openScheduledSpace);

  const [releases, setReleases] = useState<Release[]>([]);
  const [defaultRings, setDefaultRings] = useState<string[]>(DEFAULT_RINGS);
  const [ringPresets, setRingPresets] = useState<RingPreset[]>(RING_PRESETS);
  const [agents, setAgents] = useState<ScheduledAgent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ReleaseFilter>('active');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Release | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Release | null>(null);
  const [checking, setChecking] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const overview = await fetchReleases(signal);
      if (signal?.aborted) return;
      setReleases(overview.releases);
      setDefaultRings(overview.defaultRings);
      if (overview.ringPresets?.length) setRingPresets(overview.ringPresets);
      setAttention(overview.releases.filter(needsAttention).length);
      setLoadError(null);
      setLoaded(true);
    } catch (error) {
      if (!signal?.aborted) setLoadError((error as Error).message);
    }
  }, [setAttention]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, releasesVersion, scheduledVersion]);

  useEffect(() => {
    if (!editing) return;
    const controller = new AbortController();
    void fetchScheduledAgents(controller.signal).then((overview) => setAgents(overview.agents)).catch(() => {});
    return () => controller.abort();
  }, [editing]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !editing && !deleting) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, editing, deleting]);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.value, filterReleases(releases, f.value, '').length])), [releases]);
  const shown = useMemo(() => filterReleases(releases, filter, query), [releases, filter, query]);
  const freeAgentIds = useMemo(() => {
    const taken = new Set(releases.map((release) => release.agent?.id).filter(Boolean));
    return new Set(agents.map((agent) => agent.id).filter((id) => !taken.has(id)));
  }, [agents, releases]);

  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const check = async (release: Release) => {
    setActionError(null);
    setChecking((current) => new Set(current).add(release.id));
    try {
      await checkRelease(release.id);
      await load();
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setChecking((current) => { const next = new Set(current); next.delete(release.id); return next; });
    }
  };

  const openRun = (runId: string) => { close(); openScheduledSpace(runId); };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas-bg text-canvas-text" role="dialog" aria-label="Releases">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-canvas-border bg-canvas-surface px-4">
        <Rocket size={17} className="text-canvas-accent" />
        <h1 className="text-sm font-semibold">Releases</h1>
        <span className="hidden truncate text-xs text-canvas-muted md:inline">Every feature switch rollout in one table. Agents check them and fill the rows.</span>
        <button onClick={close} className="ml-auto rounded p-1.5 text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text" aria-label="Close releases">
          <X size={16} />
        </button>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-canvas-border px-4 py-2">
        <div className="flex max-w-full overflow-x-auto rounded-lg border border-canvas-border p-0.5 max-md:no-scrollbar" role="tablist" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.value} role="tab" aria-selected={filter === f.value} onClick={() => setFilter(f.value)}
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs ${filter === f.value ? 'bg-canvas-accent/20 text-canvas-text' : 'text-canvas-muted hover:text-canvas-text'}`}>
              {f.label} <span className="text-canvas-muted">{counts[f.value]}</span>
            </button>
          ))}
        </div>
        <div className="relative w-64 max-sm:order-last max-sm:w-full">
          <Search size={12} className="absolute left-2.5 top-2 text-canvas-muted" />
          <input className={`${inputClass} pl-7`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search feature switches" aria-label="Search releases" />
        </div>
        {actionError && <span className="text-xs text-red-400">{actionError}</span>}
        <button onClick={() => setEditing('new')} className="ml-auto flex items-center gap-1.5 rounded-lg bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white">
          <Plus size={13} /> New release
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {loadError && <p className="p-4 text-xs text-red-400">Could not load releases: {loadError}</p>}
        {loaded && releases.length === 0 && (
          <div className="mx-auto mt-20 max-w-md space-y-3 text-center text-sm text-canvas-muted">
            <Rocket size={28} className="mx-auto text-canvas-accent" />
            <p className="text-canvas-text">No releases yet.</p>
            <p>Add a feature switch, paste its feature flag and tracking issue links, and let an agent check it every day. The table shows where each one is and what you need to do next.</p>
            <button onClick={() => setEditing('new')} className={`${buttonClass} mx-auto`}><Plus size={13} /> Add the first one</button>
          </div>
        )}
        {loaded && releases.length > 0 && (
          <table className="w-full min-w-[880px] border-collapse text-xs" aria-label="Feature switch releases">
            <thead className="sticky top-0 z-10 bg-canvas-surface text-left text-[11px] uppercase tracking-wide text-canvas-muted">
              <tr>
                <th className="w-6 px-2 py-2" />
                <th className="px-2 py-2">Feature switch</th>
                <th className="px-2 py-2">Rings</th>
                <th className="px-2 py-2">Now → next</th>
                <th className="px-2 py-2">Health</th>
                <th className="px-2 py-2">Next step</th>
                <th className="px-2 py-2">Agent</th>
                <th className="w-16 px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {shown.map((release) => {
                const open = expanded.has(release.id);
                return (
                  <React.Fragment key={release.id}>
                    <tr className={`border-t border-canvas-border align-top hover:bg-canvas-surface/50 ${needsAttention(release) ? 'bg-orange-500/[0.04]' : ''}`}
                      data-release={release.name}>
                      <td className="px-2 py-2.5">
                        <button onClick={() => toggle(release.id)} className="text-canvas-muted hover:text-canvas-text" aria-label={open ? 'Hide details' : 'Show details'}
                          aria-expanded={open}>
                          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>
                      </td>
                      <td className="max-w-[260px] px-2 py-2.5">
                        <button onClick={() => toggle(release.id)} className="block max-w-full truncate text-left font-medium hover:underline" title={release.name}>
                          {release.name}
                        </button>
                        <div className="mt-0.5 flex gap-2 text-[11px]">
                          {release.flightUrl && <a href={release.flightUrl} target="_blank" rel="noreferrer" className="flex items-center gap-0.5 text-canvas-accent hover:underline">Flag <ExternalLink size={9} /></a>}
                          {release.trackerUrl && <a href={release.trackerUrl} target="_blank" rel="noreferrer" className="flex items-center gap-0.5 text-canvas-accent hover:underline">Issue <ExternalLink size={9} /></a>}
                        </div>
                      </td>
                      <td className="px-2 py-2.5"><RingPills release={release} /></td>
                      <td className="px-2 py-2.5"><NextStep release={release} now={now} /></td>
                      <td className="px-2 py-2.5">
                        <HealthBadge health={release.health} />
                        {release.checkProblem && (
                          <span title={release.checkProblem} className="ml-1 inline-flex text-amber-400" aria-label={`Check problem: ${release.checkProblem}`}>
                            <CircleAlert size={12} />
                          </span>
                        )}
                      </td>
                      <td className="max-w-[320px] px-2 py-2.5">
                        <span className={needsAttention(release) ? 'text-canvas-text' : 'text-canvas-muted'}>{release.nextAction ?? '—'}</span>
                      </td>
                      <td className="px-2 py-2.5">
                        <AgentCell release={release} checking={checking.has(release.id)} onCheck={() => void check(release)} onOpenRun={openRun} />
                      </td>
                      <td className="px-2 py-2.5">
                        <div className="flex gap-1">
                          <button onClick={() => setEditing(release)} className="rounded p-1 text-canvas-muted hover:text-canvas-text" aria-label={`Edit ${release.name}`}><Pencil size={13} /></button>
                          <button onClick={() => setDeleting(release)} className="rounded p-1 text-canvas-muted hover:text-red-400" aria-label={`Remove ${release.name}`}><Trash2 size={13} /></button>
                        </div>
                      </td>
                    </tr>
                    {open && (
                      <tr className="bg-canvas-surface/30">
                        <td />
                        <td colSpan={7}><Details release={release} /></td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {shown.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-canvas-muted">Nothing here. Try another filter.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {editing && (
        <ReleaseEditor
          release={editing === 'new' ? null : editing}
          defaultRings={defaultRings}
          ringPresets={ringPresets}
          agents={agents}
          freeAgentIds={freeAgentIds}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
      {deleting && <DeleteDialog release={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); void load(); }} />}
    </div>
  );
}
