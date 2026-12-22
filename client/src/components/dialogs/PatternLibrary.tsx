import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Shapes, Workflow, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { applyPattern, fetchPatterns, type AgenticPattern, type PatternGroup, type PatternLevel } from '../../lib/api/api';
import { requestTabsRefresh } from '../../hooks/useWebSocket';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';
import { flattenFolders } from '../panels/SpaceExplorer';

const GROUPS: { id: PatternGroup; label: string; hint: string }[] = [
  { id: 'simple', label: 'Start simple', hint: 'One agent. Try this first.' },
  { id: 'workflow', label: 'Workflows', hint: 'Fixed steps in a flow. Predictable.' },
  { id: 'team', label: 'Agent teams', hint: 'Agents decide the steps together.' },
];

const BOX_W = 240;
const BOX_H = 86;

type Preview = AgenticPattern['preview'];

/** The point where a line from `from` to the centre of a box leaves that box. */
function boxEdge(from: { x: number; y: number }, to: { x: number; y: number }, round: boolean) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return to;
  if (round) {
    const length = Math.hypot(dx, dy);
    return { x: to.x - (dx / length) * (BOX_H / 2 + 4), y: to.y - (dy / length) * (BOX_H / 2 + 4) };
  }
  const t = Math.min(dx === 0 ? Infinity : (BOX_W / 2 + 4) / Math.abs(dx), dy === 0 ? Infinity : (BOX_H / 2 + 4) / Math.abs(dy));
  return { x: to.x - dx * t, y: to.y - dy * t };
}

const EDGE_STYLE: Record<Preview['edges'][number]['kind'], { stroke: string; dash?: string; arrow: boolean }> = {
  success: { stroke: 'rgb(var(--canvas-accent))', arrow: true },
  reject: { stroke: '#f87171', dash: '14 10', arrow: true },
  member: { stroke: 'rgb(var(--canvas-muted))', dash: '4 8', arrow: false },
  lead: { stroke: '#fbbf24', arrow: false },
  producer: { stroke: '#f59e0b', arrow: true },
  worker: { stroke: '#f59e0b', arrow: true },
};

/** A small drawing of the pattern: its agents and how they connect. */
export function PatternDiagram({ preview, labels = true, className = '' }: { preview: Preview; labels?: boolean; className?: string }) {
  const byId = new Map(preview.nodes.map((node) => [node.id, node]));
  const xs = preview.nodes.map((node) => node.x);
  const ys = preview.nodes.map((node) => node.y);
  const pad = 40;
  const minX = Math.min(...xs) - BOX_W / 2 - pad;
  const minY = Math.min(...ys) - BOX_H / 2 - pad - 50;
  const width = Math.max(...xs) - Math.min(...xs) + BOX_W + pad * 2;
  const height = Math.max(...ys) - Math.min(...ys) + BOX_H + pad * 2 + 50;
  const round = (id: string) => byId.get(id)?.kind !== 'session';
  // Thumbnails are drawn tiny, so their lines need to be much thicker to stay visible.
  const k = labels ? 1 : 4;
  return (
    <svg viewBox={`${minX} ${minY} ${width} ${height}`} className={className} role="img" aria-label="Pattern diagram" preserveAspectRatio="xMidYMid meet">
      <defs>
        {(['accent', 'reject', 'queue'] as const).map((id) => (
          <marker key={id} id={`pattern-arrow-${id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={id === 'accent' ? 'rgb(var(--canvas-accent))' : id === 'reject' ? '#f87171' : '#f59e0b'} />
          </marker>
        ))}
      </defs>
      {preview.edges.map((edge, index) => {
        const a = byId.get(edge.source);
        const b = byId.get(edge.target);
        if (!a || !b) return null;
        const style = EDGE_STYLE[edge.kind];
        const marker = style.arrow ? `url(#pattern-arrow-${edge.kind === 'reject' ? 'reject' : edge.kind === 'success' ? 'accent' : 'queue'})` : undefined;
        if (edge.kind === 'reject') {
          // Loop back above the boxes so it does not hide the forward arrow.
          const lift = BOX_H / 2 + 50;
          const d = `M${a.x},${a.y - BOX_H / 2} C${a.x},${a.y - lift} ${b.x},${b.y - lift} ${b.x},${b.y - BOX_H / 2 - 4}`;
          return <path key={index} d={d} fill="none" stroke={style.stroke} strokeWidth={5 * k} strokeDasharray={labels ? style.dash : undefined} markerEnd={labels ? marker : undefined} />;
        }
        const end = boxEdge(a, b, round(b.id));
        const start = boxEdge(b, a, round(a.id));
        return (
          <g key={index}>
            <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke={style.stroke} strokeWidth={(edge.kind === 'member' ? 4 : 5) * k} strokeDasharray={labels ? style.dash : undefined} markerEnd={labels ? marker : undefined} />
            {edge.approval && (
              <text x={(start.x + end.x) / 2} y={Math.min(start.y, end.y) - BOX_H / 2 - 22} textAnchor="middle" fontSize={26} fill="#fbbf24">✋ you approve</text>
            )}
          </g>
        );
      })}
      {preview.nodes.map((node) => {
        const label = node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;
        if (node.kind === 'session') {
          return (
            <g key={node.id}>
              <rect x={node.x - BOX_W / 2} y={node.y - BOX_H / 2} width={BOX_W} height={BOX_H} rx={18}
                fill={labels ? 'rgb(var(--canvas-surface))' : 'rgb(var(--canvas-accent) / 0.55)'} stroke={labels ? 'rgb(var(--canvas-border))' : 'rgb(var(--canvas-accent))'} strokeWidth={4 * k} />
              {labels && <text x={node.x} y={node.y + 10} textAnchor="middle" fontSize={28} fill="rgb(var(--canvas-text))">{label}</text>}
            </g>
          );
        }
        const color = node.kind === 'queue' ? '#f59e0b' : node.kind === 'team' ? '#fbbf24' : '#a78bfa';
        return (
          <g key={node.id}>
            {node.kind === 'queue'
              ? <rect x={node.x - BOX_H / 2} y={node.y - BOX_H / 2} width={BOX_H} height={BOX_H} rx={10} fill={labels ? 'rgb(var(--canvas-bg))' : color} stroke={color} strokeWidth={5 * k} />
              : <circle cx={node.x} cy={node.y} r={BOX_H / 2} fill={labels ? 'rgb(var(--canvas-bg))' : color} stroke={color} strokeWidth={5 * k} />}
            {labels && <text x={node.x} y={node.y + BOX_H / 2 + 34} textAnchor="middle" fontSize={26} fill={color}>{label}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function Level({ label, value, good }: { label: string; value: PatternLevel; good: 'Low' | 'High' }) {
  const tone = value === 'Medium' ? 'text-amber-300 border-amber-500/40' : value === good ? 'text-green-300 border-green-500/40' : 'text-red-300 border-red-500/40';
  return <span className={`rounded-full border px-2 py-0.5 text-[10px] ${tone}`}>{label}: {value.toLowerCase()}</span>;
}

function AgentFlowBadge() {
  return (
    <span data-agent-flow-badge="" title="This pattern runs as an Agent Flow" className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-500/50 bg-sky-500/10 px-1.5 py-px text-[9px] font-medium text-sky-300">
      <Workflow size={9} /> Agent Flow
    </span>
  );
}

/** Shows the pattern gallery when the store asks for it. */
export default function PatternLibrary() {
  const library = useStore((state) => state.patternLibrary);
  const setPatternLibrary = useStore((state) => state.setPatternLibrary);
  if (!library) return null;
  return <PatternLibraryDialog target={library.target} folderId={library.folderId} onClose={() => setPatternLibrary(null)} />;
}

function PatternLibraryDialog({ target: initialTarget, folderId, onClose }: { target: 'new' | 'tab'; folderId: string | null; onClose: () => void }) {
  const tabs = useStore((state) => state.tabs);
  const tabFolders = useStore((state) => state.tabFolders);
  const activeTabId = useStore((state) => state.activeTabId);
  const setActiveTab = useStore((state) => state.setActiveTab);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;

  const [patterns, setPatterns] = useState<AgenticPattern[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [target, setTarget] = useState<'new' | 'tab'>(activeTab ? initialTarget : 'new');
  const [name, setName] = useState('');
  const [galaxy, setGalaxy] = useState(folderId ?? '');
  const [start, setStart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ pattern: string; notes: string[] } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchPatterns(controller.signal).then((list) => {
      setPatterns(list);
      setSelectedId((current) => current ?? list[0]?.id ?? null);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load the patterns');
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const selected = useMemo(() => patterns?.find((pattern) => pattern.id === selectedId) ?? null, [patterns, selectedId]);
  useEffect(() => { if (selected) setName(selected.name); }, [selected]);
  useEffect(() => { if (!goal.trim()) setStart(false); }, [goal]);

  const use = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const result = await applyPattern(selected.id, target === 'tab' && activeTab
        ? { target: 'tab', tabId: activeTab.id, goal, start }
        : { target: 'new', name, folderId: galaxy || null, goal, start });
      requestTabsRefresh();
      setActiveTab(result.id);
      setDone({ pattern: result.pattern, notes: result.notes });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the pattern');
    } finally {
      setBusy(false);
    }
  };

  const inputClass = 'w-full rounded-lg border border-canvas-border bg-canvas-bg px-2 py-1.5 text-xs text-canvas-text outline-none focus:border-canvas-accent';

  return (
    <div
      className={`fixed inset-0 z-[95] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Agentic patterns"
        data-testid="pattern-library"
        className={`flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl ${PHONE_SHEET_PANEL}`}
      >
        <div className="flex items-center gap-3 border-b border-canvas-border px-5 py-3">
          <Shapes size={18} className="text-canvas-accent" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-canvas-text">Agentic patterns</h2>
            <p className="mt-0.5 text-[11px] text-canvas-muted">Ready-made agent setups. Pick one, give it a goal, and use it in one click.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="ml-auto rounded-md p-1.5 text-canvas-muted hover:bg-canvas-border hover:text-canvas-text disabled:opacity-40">
            <X size={16} />
          </button>
        </div>

        {done ? (
          <div className="flex-1 overflow-y-auto px-5 py-4 text-xs text-canvas-text" data-pattern-done="">
            <p className="mb-2 text-sm font-medium">Added "{done.pattern}".</p>
            <p className="mb-3 text-canvas-muted">It is on the map now, with a playbook document that tells every agent its job.</p>
            {done.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5" data-pattern-notes="">
                {done.notes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            )}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={onClose} className="rounded-lg bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">Done</button>
              <button type="button" onClick={() => { setDone(null); setGoal(''); }} className="rounded-lg border border-canvas-border px-3 py-1.5 text-xs text-canvas-text hover:border-canvas-accent">Add another</button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <nav aria-label="Patterns" className="max-h-56 shrink-0 overflow-y-auto border-b border-canvas-border p-3 md:max-h-none md:w-72 md:border-b-0 md:border-r">
              {!patterns && !error && <p className="text-xs text-canvas-muted">Loading…</p>}
              {GROUPS.map((group) => {
                const items = (patterns ?? []).filter((pattern) => pattern.group === group.id);
                if (items.length === 0) return null;
                return (
                  <section key={group.id} className="mb-3">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">{group.label}</h3>
                    <p className="mb-1.5 text-[10px] text-canvas-muted">{group.hint}</p>
                    <ul className="space-y-1.5">
                      {items.map((pattern) => (
                        <li key={pattern.id}>
                          <button
                            type="button"
                            data-pattern-card={pattern.id}
                            aria-pressed={pattern.id === selectedId}
                            onClick={() => setSelectedId(pattern.id)}
                            className={`flex w-full items-center gap-2 rounded-lg border p-2 text-left ${pattern.id === selectedId ? 'border-canvas-accent bg-canvas-accent/10' : 'border-canvas-border hover:border-canvas-accent/60'}`}
                          >
                            <PatternDiagram preview={pattern.preview} labels={false} className="h-10 w-16 shrink-0" />
                            <span className="min-w-0">
                              <span className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-canvas-text">{pattern.name}</span>
                                {pattern.usesAgentFlow && <AgentFlowBadge />}
                              </span>
                              <span className="line-clamp-2 block text-[10px] text-canvas-muted">{pattern.tagline}</span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </nav>

            {selected && (
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-xs text-canvas-text" data-pattern-detail={selected.id}>
                <h3 className="flex items-center gap-2 text-base font-semibold">{selected.name}{selected.usesAgentFlow && <AgentFlowBadge />}</h3>
                <p className="text-[11px] text-canvas-muted">Also called: {selected.aka.join(' · ')}</p>
                <p className="mt-2">{selected.tagline}</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Level label="Cost" value={selected.cost} good="Low" />
                  <Level label="Speed" value={selected.speed} good="High" />
                  <Level label="Predictable" value={selected.control} good="High" />
                </div>
                {selected.usesAgentFlow && (
                  <p data-agent-flow-note="" className="mt-2 flex items-start gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                    <Workflow size={12} className="mt-0.5 shrink-0" />
                    <span>
                      Needs an Agent Flow. It adds the flow "{selected.name} flow" with these steps. Run it from the Agent Flow panel
                      (press Start there, watch each step{selected.preview.edges.some((edge) => edge.approval) ? ', approve the gated step' : ''}), or tick Start now below.
                    </span>
                  </p>
                )}
                <div className="mt-3 rounded-lg border border-canvas-border bg-canvas-bg p-2">
                  <PatternDiagram preview={selected.preview} className="h-48 w-full" />
                </div>
                <p className="mt-3 leading-relaxed">{selected.how}</p>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <h4 className="mb-1 font-semibold text-green-300">Use it when</h4>
                    <ul className="list-disc space-y-0.5 pl-4">{selected.whenToUse.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                  <div>
                    <h4 className="mb-1 font-semibold text-red-300">Avoid it when</h4>
                    <ul className="list-disc space-y-0.5 pl-4">{selected.avoidWhen.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                </div>

                <h4 className="mb-1 mt-3 font-semibold">Who does what</h4>
                <ul className="space-y-1">
                  {selected.roles.map((role) => (
                    <li key={role.name}><span className="font-medium">{role.name}</span> <span className="text-canvas-muted">({role.role})</span>: {role.job}</li>
                  ))}
                </ul>

                <h4 className="mb-1 mt-3 font-semibold">Learn more</h4>
                <ul className="space-y-0.5">
                  {selected.sources.map((source) => (
                    <li key={source.url}>
                      <a href={source.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-canvas-accent hover:underline">
                        {source.title} <ExternalLink size={10} />
                      </a>
                    </li>
                  ))}
                </ul>

                <form
                  className="mt-4 space-y-2.5 rounded-lg border border-canvas-accent/40 bg-canvas-accent/5 p-3"
                  onSubmit={(event) => { event.preventDefault(); void use(); }}
                >
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-canvas-muted">Goal (optional; you can give it later)</span>
                    <textarea
                      value={goal}
                      onChange={(event) => setGoal(event.target.value)}
                      maxLength={4000}
                      rows={3}
                      placeholder="What should these agents do? e.g. Add dark mode to the settings page"
                      aria-label="Goal"
                      className={inputClass}
                    />
                  </label>
                  <fieldset className="space-y-1">
                    <legend className="mb-1 text-[11px] text-canvas-muted">Where</legend>
                    <label className={`flex items-center gap-2 ${activeTab ? '' : 'opacity-40'}`}>
                      <input type="radio" name="pattern-target" checked={target === 'tab'} disabled={!activeTab} onChange={() => setTarget('tab')} />
                      Add to this space{activeTab ? ` ("${activeTab.name}")` : ''}
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="radio" name="pattern-target" checked={target === 'new'} onChange={() => setTarget('new')} />
                      New space
                    </label>
                    {target === 'new' && (
                      <div className="grid gap-2 pl-6 sm:grid-cols-2">
                        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} aria-label="Space name" className={inputClass} />
                        <select value={galaxy} onChange={(event) => setGalaxy(event.target.value)} aria-label="Galaxy" className={inputClass}>
                          <option value="">Top level</option>
                          {flattenFolders(tabFolders).map(({ folder, depth }) => (
                            <option key={folder.id} value={folder.id}>{`${'\u00a0\u00a0'.repeat(depth)}${folder.name}`}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </fieldset>
                  <label className={`flex items-start gap-2 ${goal.trim() ? '' : 'opacity-50'}`}>
                    <input type="checkbox" className="mt-0.5" checked={start} disabled={!goal.trim()} onChange={(event) => setStart(event.target.checked)} aria-label="Start now" />
                    <span>
                      Start now
                      <span className="block text-[10px] text-canvas-muted">
                        {goal.trim() ? `${selected.startsWith} Agents start working right away.` : 'Write a goal to start right away.'}
                      </span>
                    </span>
                  </label>
                  {error && <p className="text-[11px] text-red-400" role="alert">{error}</p>}
                  <button
                    type="submit"
                    disabled={busy || (target === 'new' && !name.trim())}
                    className="w-full rounded-lg bg-canvas-accent py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
                  >
                    {busy ? 'Adding…' : start ? 'Use pattern and start' : 'Use pattern'}
                  </button>
                </form>
              </div>
            )}
            {!selected && error && <p className="p-5 text-[11px] text-red-400" role="alert">{error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
