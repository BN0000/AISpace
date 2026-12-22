import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bot, Download, ExternalLink, Loader2, RefreshCw, ScrollText, Search, Star, User, Wrench, X } from 'lucide-react';
import { exportSpaceLog, fetchSpaceLog, type SpaceLogEntry } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import { groupSpaceLogByDay, mergeSpaceLog, refreshReaches, SPACE_LOG_TYPES, spaceLogQuery, type SpaceLogFilters, type SpaceLogLevelFilter } from '../../lib/projects/spaceLog';
import type { SpaceLogCategory } from '../../lib/api/api';
import RightPanelFrame from './RightPanelFrame';

const POLL_MS = 10_000;
const PAGE = 100;

const chip = (active: boolean) => `rounded-full border px-2 py-0.5 text-[10px] ${active
  ? 'border-canvas-accent bg-canvas-accent/20 text-canvas-text'
  : 'border-canvas-border text-canvas-muted hover:text-canvas-text hover:border-canvas-accent'}`;
const button = 'flex items-center gap-1 rounded border border-canvas-border px-2 py-1 text-[11px] text-canvas-text hover:border-canvas-accent disabled:opacity-40';

const LEVELS: { value: SpaceLogLevelFilter; label: string; hint: string }[] = [
  { value: 'important', label: 'Important', hint: 'Changes, failures and finished runs' },
  { value: 'all', label: 'All', hint: 'Everything, including every status change' },
  { value: 'errors', label: 'Errors', hint: 'Only things that went wrong' },
];

const time = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function ActorIcon({ entry }: { entry: SpaceLogEntry }) {
  const props = { size: 11, 'aria-hidden': true as const, className: 'shrink-0' };
  if (entry.actor.type === 'user') return <User {...props} />;
  if (entry.actor.type === 'agent') return <Bot {...props} />;
  return <Wrench {...props} />;
}

function download(text: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One readable history of a space: who changed what, what ran, what failed. */
export default function SpaceLogPanel() {
  const tabId = useStore((s) => s.activeTabId);
  const tabs = useStore((s) => s.tabs);
  const sessions = useStore((s) => s.sessions);
  const nodeId = useStore((s) => s.spaceLogNodeId);
  const version = useStore((s) => (tabId ? s.spaceLogVersion[tabId] ?? 0 : 0));
  const setActiveSession = useStore((s) => s.setActiveSession);

  const [level, setLevel] = useState<SpaceLogLevelFilter>('important');
  const [category, setCategory] = useState<SpaceLogCategory | null>(null);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [entries, setEntries] = useState<SpaceLogEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const loaded = useRef(false);
  const entriesRef = useRef<SpaceLogEntry[]>([]);
  entriesRef.current = entries;

  const tabName = tabs.find((tab) => tab.id === tabId)?.name ?? 'this space';
  const nodeName = nodeId ? sessions.find((s) => s.id === nodeId)?.name ?? entries.find((e) => e.node_id === nodeId)?.node_name ?? 'one node' : null;
  const filters: SpaceLogFilters = useMemo(() => ({ level, category, q, nodeId }), [level, category, q, nodeId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // A new space or new filters: start over from the newest entry.
  useEffect(() => {
    if (!tabId) return;
    const controller = new AbortController();
    loaded.current = false;
    setLoading(true);
    setError(null);
    fetchSpaceLog(tabId, spaceLogQuery(filters, { limit: PAGE }), controller.signal)
      .then((page) => {
        setEntries(page.entries);
        setNext(page.next);
        loaded.current = true;
      })
      .catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [tabId, filters]);

  // New entries arrive on top while the panel is open.
  const refreshTop = useCallback(async () => {
    if (!tabId || !loaded.current) return;
    try {
      const page = await fetchSpaceLog(tabId, spaceLogQuery(filters, { limit: PAGE }));
      const current = entriesRef.current;
      if (refreshReaches(current, page)) {
        setEntries(mergeSpaceLog(current, page.entries));
      } else {
        // More happened than one page: start over rather than leave a hole.
        setEntries(page.entries);
        setNext(page.next);
      }
    } catch { /* the next poll tries again */ }
  }, [tabId, filters]);

  useEffect(() => { if (version) void refreshTop(); }, [version, refreshTop]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshTop(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshTop]);

  const loadMore = async () => {
    if (!tabId || !next) return;
    setLoadingMore(true);
    try {
      const page = await fetchSpaceLog(tabId, spaceLogQuery(filters, { before: next, limit: PAGE }));
      setEntries((current) => mergeSpaceLog(current, page.entries));
      setNext(page.next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const runExport = async (format: 'md' | 'jsonl') => {
    if (!tabId) return;
    setExporting(true);
    try {
      const file = await exportSpaceLog(tabId, format, spaceLogQuery(filters));
      download(file.text, file.filename, format === 'md' ? 'text/markdown' : 'application/x-ndjson');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const close = useCallback(() => {
    if (useStore.getState().activeRightPanel === 'space-log') useStore.setState({ activeRightPanel: null, spaceLogNodeId: null });
  }, []);

  const groups = useMemo(() => groupSpaceLogByDay(entries), [entries]);
  const sessionIds = useMemo(() => new Set(sessions.map((s) => s.id)), [sessions]);

  return (
    <RightPanelFrame
      panel="space-log"
      title="Space log"
      subtitle={`What happened in ${tabName}`}
      icon={<ScrollText size={16} className="text-canvas-accent" />}
      widthClass="w-[390px]"
      resizable
      onClose={close}
      footer={(
        <div className="flex items-center gap-2 p-2">
          <span className="mr-auto text-[10px] text-canvas-muted">Kept for 90 days · no conversation text</span>
          <button type="button" className={button} disabled={exporting} onClick={() => void runExport('md')} title="Download the log with these filters as Markdown">
            <Download size={11} aria-hidden="true" /> Markdown
          </button>
          <button type="button" className={button} disabled={exporting} onClick={() => void runExport('jsonl')} title="Download the log with these filters as JSON Lines">
            <Download size={11} aria-hidden="true" /> JSONL
          </button>
        </div>
      )}
    >
      <div className="space-y-3 p-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="How much to show">
          {LEVELS.map((option) => (
            <button key={option.value} type="button" className={chip(level === option.value)} aria-pressed={level === option.value} title={option.hint} onClick={() => setLevel(option.value)}>
              {option.label}
            </button>
          ))}
          <select
            aria-label="Type"
            value={category ?? ''}
            onChange={(event) => setCategory((event.target.value || null) as SpaceLogCategory | null)}
            className="ml-auto rounded-md border border-canvas-border bg-canvas-bg px-1.5 py-0.5 text-[11px] text-canvas-text focus:border-canvas-accent focus:outline-none"
          >
            <option value="">Every type</option>
            {SPACE_LOG_TYPES.map((type) => <option key={type.value} value={type.value} title={type.hint}>{type.label}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-1.5 rounded-md border border-canvas-border bg-canvas-bg px-2 py-1 focus-within:border-canvas-accent">
          <Search size={12} className="text-canvas-muted" aria-hidden="true" />
          <input
            aria-label="Search the log"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search: a name, an error, a word"
            className="w-full bg-transparent text-xs text-canvas-text placeholder:text-canvas-muted/70 focus:outline-none"
          />
          {search && <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><X size={12} className="text-canvas-muted" /></button>}
        </label>
        {nodeId && (
          <div className="flex items-center gap-2 rounded-md border border-canvas-accent/50 bg-canvas-accent/10 px-2 py-1 text-[11px]">
            <span className="truncate">Only <strong>{nodeName}</strong></span>
            <button type="button" className="ml-auto text-canvas-muted underline hover:text-canvas-text" onClick={() => useStore.setState({ spaceLogNodeId: null })}>Show everything</button>
          </div>
        )}
        {error && (
          <p role="alert" className="rounded border border-red-400/40 bg-red-500/10 p-2 text-[11px] text-red-300">
            {error} <button type="button" className="ml-1 underline" onClick={() => setError(null)}>Dismiss</button>
          </p>
        )}

        {loading && entries.length === 0 ? (
          <p className="flex items-center gap-2 text-canvas-muted"><Loader2 size={12} className="animate-spin" /> Reading the log…</p>
        ) : entries.length === 0 ? (
          <p className="rounded-md border border-dashed border-canvas-border p-4 text-center text-canvas-muted">
            Nothing here yet{level !== 'all' || category || q || nodeId ? ' with these filters' : ''}.
          </p>
        ) : (
          <div data-space-log="" className="space-y-3">
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h3 className="sticky top-0 z-[1] bg-canvas-surface/95 py-1 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">{group.label}</h3>
                <ol className="space-y-1">
                  {group.entries.map((entry) => {
                    const open = expanded === entry.id;
                    const tone = entry.level === 'error'
                      ? 'border-red-400/40 bg-red-500/10'
                      : entry.level === 'important' ? 'border-canvas-border bg-canvas-bg/60' : 'border-transparent';
                    return (
                      <li key={entry.id} data-level={entry.level} className={`rounded-md border px-2 py-1.5 ${tone}`}>
                        <div className="flex items-start gap-2">
                          <span className="w-14 shrink-0 whitespace-nowrap pt-px font-mono text-[10px] text-canvas-muted">{time(entry.at)}</span>
                          <span className="pt-0.5 text-canvas-muted">
                            {entry.level === 'error' ? <AlertTriangle size={11} className="text-red-300" aria-label="Error" />
                              : entry.level === 'important' ? <Star size={11} className="text-amber-300" aria-label="Important" />
                                : <span className="block h-[11px] w-[11px]" />}
                          </span>
                          <button
                            type="button"
                            className={`min-w-0 flex-1 text-left ${entry.level === 'info' ? 'text-canvas-muted' : 'text-canvas-text'}`}
                            onClick={() => setExpanded(open ? null : entry.id)}
                            aria-expanded={open}
                          >
                            <span className="break-words">{entry.summary}</span>
                          </button>
                        </div>
                        {open && (
                          <div className="ml-[5.25rem] mt-1 space-y-1 text-[11px] text-canvas-muted">
                            {entry.detail && <p className="whitespace-pre-wrap break-words">{entry.detail}</p>}
                            <p className="flex items-center gap-1"><ActorIcon entry={entry} /> {entry.actor.name} · {new Date(entry.at).toLocaleString()}</p>
                            {entry.node_id && (
                              <div className="flex flex-wrap gap-1.5">
                                {entry.node_id !== nodeId && (
                                  <button type="button" className={button} onClick={() => useStore.setState({ spaceLogNodeId: entry.node_id })}>
                                    Only {entry.node_name ?? 'this node'}
                                  </button>
                                )}
                                {sessionIds.has(entry.node_id) && (
                                  <button type="button" className={button} onClick={() => setActiveSession(entry.node_id)}>
                                    <ExternalLink size={11} aria-hidden="true" /> Open
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
            <div className="flex justify-center pt-1">
              {next ? (
                <button type="button" className={button} disabled={loadingMore} onClick={() => void loadMore()}>
                  {loadingMore ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} aria-hidden="true" />} Older entries
                </button>
              ) : (
                <span className="text-[10px] text-canvas-muted">That's the start of the log.</span>
              )}
            </div>
          </div>
        )}
      </div>
    </RightPanelFrame>
  );
}
