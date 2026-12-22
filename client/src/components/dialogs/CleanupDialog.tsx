import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Folder, GitBranch, Layers, Loader2, Terminal, Trash2, X } from 'lucide-react';
import {
  closeTab, deleteLeftoverFolders, deleteSession, fetchCleanupCandidates, fetchCleanupDetails,
  prepareCleanup,
} from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import {
  CLEANUP_AGE_CHOICES, formatBytes, formatIdle, isRisky, planCleanup,
  type CleanupCandidates, type FolderDetails,
} from '../../lib/state/cleanup';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';

const DETAILS_BATCH = 20;

type Phase =
  | { step: 'pick' }
  | { step: 'confirm' }
  | { step: 'working'; done: number; total: number }
  | { step: 'result'; deleted: number; backupPath: string | null; problems: string[] };

function Badges({ details }: { details: FolderDetails | undefined }) {
  if (!details) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {details.unsavedChanges && (
        <span data-cleanup-badge="unsaved" className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] text-red-300">Unsaved code changes</span>
      )}
      {details.unpushedCommits && (
        <span data-cleanup-badge="unpushed" className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">Commits not pushed</span>
      )}
      {details.checkFailed && (
        <span data-cleanup-badge="unchecked" className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">Couldn't check</span>
      )}
      {details.checkouts > 0 && !details.unsavedChanges && !details.unpushedCommits && !details.checkFailed && (
        <span data-cleanup-badge="checkout" className="flex items-center gap-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-canvas-muted">
          <GitBranch size={9} aria-hidden="true" /> Code checkout
        </span>
      )}
    </span>
  );
}

function Size({ details }: { details: FolderDetails | undefined }) {
  if (!details) return <span className="text-[10px] text-canvas-muted">measuring…</span>;
  return <span className="text-[11px] font-medium text-canvas-text">{details.bytes === null ? '—' : formatBytes(details.bytes)}</span>;
}

function Section({
  title, icon, count, onSelectSafe, children,
}: {
  title: string; icon: React.ReactNode; count: number; onSelectSafe: () => void; children: React.ReactNode;
}) {
  return (
    <section data-cleanup-section={title}>
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-canvas-muted">{icon}</span>
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">{title} ({count})</h3>
        {count > 0 && (
          <button
            type="button"
            onClick={onSelectSafe}
            className="ml-auto rounded px-1.5 py-0.5 text-[10px] text-canvas-accent hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-canvas-accent"
          >
            Select all safe
          </button>
        )}
      </div>
      {count === 0
        ? <p className="rounded-lg border border-canvas-border bg-canvas-bg/60 p-2 text-[11px] text-canvas-muted">Nothing here.</p>
        : <div className="max-h-56 overflow-y-auto rounded-lg border border-canvas-border bg-canvas-bg/60">{children}</div>}
    </section>
  );
}

function Row({
  id, checked, disabled, onToggle, title, sub, idleDays, details, extra,
}: {
  id: string; checked: boolean; disabled?: boolean; onToggle: () => void; title: string; sub?: string;
  idleDays: number; details: FolderDetails | undefined; extra?: React.ReactNode;
}) {
  return (
    <label
      data-cleanup-row={id}
      className={`flex cursor-pointer items-start gap-2 border-b border-canvas-border/60 px-2.5 py-2 last:border-b-0 hover:bg-white/5 ${disabled ? 'opacity-60' : ''}`}
    >
      <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled} onChange={onToggle} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs text-canvas-text" title={title}>{title}</span>
        <span className="block truncate text-[10px] text-canvas-muted">
          {sub ? `${sub} · ` : ''}last used {formatIdle(idleDays)}
        </span>
        {extra}
        <Badges details={details} />
      </span>
      <Size details={details} />
    </label>
  );
}

/** Lets the user pick old projects, sessions and left-over folders and delete them for good. */
export default function CleanupDialog({ onClose, onDone }: { onClose: () => void; onDone?: () => void }) {
  const [days, setDays] = useState(30);
  const [candidates, setCandidates] = useState<CleanupCandidates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<Map<string, FolderDetails>>(new Map());
  const [tabIds, setTabIds] = useState<Set<string>>(new Set());
  const [sessionIds, setSessionIds] = useState<Set<string>>(new Set());
  const [folders, setFolders] = useState<Set<string>>(new Set());
  const [phase, setPhase] = useState<Phase>({ step: 'pick' });
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setCandidates(null);
    setError(null);
    setTabIds(new Set());
    setSessionIds(new Set());
    setFolders(new Set());
    (async () => {
      try {
        const found = await fetchCleanupCandidates(days, controller.signal);
        setCandidates(found);
        const names = [...new Set([
          ...found.tabs.flatMap((tab) => tab.sessionIds),
          ...found.sessions.map((session) => session.id),
          ...found.folders.map((folder) => folder.name),
        ])];
        for (let i = 0; i < names.length; i += DETAILS_BATCH) {
          const batch = names.slice(i, i + DETAILS_BATCH).filter((name) => !details.has(name));
          if (batch.length === 0) continue;
          const results = await fetchCleanupDetails(batch, controller.signal);
          setDetails((previous) => {
            const next = new Map(previous);
            for (const item of results) next.set(item.name, item);
            return next;
          });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => controller.abort();
  }, [days]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && phase.step !== 'working') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, phase.step]);

  useEffect(() => dialogRef.current?.focus(), []);

  const tabSessions = useMemo(() => {
    const result = new Set<string>();
    for (const tab of candidates?.tabs ?? []) if (tabIds.has(tab.id)) tab.sessionIds.forEach((id) => result.add(id));
    return result;
  }, [candidates, tabIds]);

  const plan = useMemo(
    () => candidates ? planCleanup(candidates, { tabIds, sessionIds, folders }, details) : null,
    [candidates, tabIds, sessionIds, folders, details],
  );

  const tabDetails = useCallback((ids: string[]): FolderDetails | undefined => {
    let bytes = 0;
    let risky: FolderDetails | undefined;
    for (const id of ids) {
      const info = details.get(id);
      if (!info) return undefined;
      bytes += info.bytes ?? 0;
      if (isRisky(info)) risky = info;
    }
    return {
      name: '', exists: true, bytes, checkouts: 0,
      unsavedChanges: risky?.unsavedChanges ?? false,
      unpushedCommits: risky?.unpushedCommits ?? false,
      checkFailed: risky?.checkFailed ?? false,
    };
  }, [details]);

  const toggle = (set: Set<string>, update: (next: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    update(next);
  };

  const run = async () => {
    if (!plan || !candidates) return;
    const problems: string[] = [];
    let deleted = 0;
    setPhase({ step: 'working', done: 0, total: plan.count });
    try {
      const prepared = await prepareCleanup({
        days, tabIds: plan.tabIds, sessionIds: plan.sessionIds, folders: plan.folders,
      });
      for (const skip of prepared.skipped) problems.push(`Skipped ${skip.kind} ${skip.id}: ${skip.reason}`);
      const total = prepared.tabIds.length + prepared.sessionIds.length + prepared.folders.length;
      let done = 0;
      const step = () => setPhase({ step: 'working', done: ++done, total });
      const names = new Map<string, string>([
        ...candidates.tabs.map((tab) => [tab.id, tab.name] as [string, string]),
        ...candidates.sessions.map((session) => [session.id, session.name] as [string, string]),
      ]);

      for (const id of prepared.tabIds) {
        try {
          const result = await closeTab(id, 'terminate');
          useStore.getState().applyTabClose(result);
          for (const warning of result.warnings) problems.push(`Project "${names.get(id) ?? id}": ${warning}`);
          deleted++;
        } catch (err) {
          problems.push(`Project "${names.get(id) ?? id}": ${err instanceof Error ? err.message : String(err)}`);
        }
        step();
      }
      for (const id of prepared.sessionIds) {
        try {
          await deleteSession(id);
          deleted++;
        } catch (err) {
          problems.push(`Session "${names.get(id) ?? id}": ${err instanceof Error ? err.message : String(err)}`);
        }
        step();
      }
      if (prepared.folders.length > 0) {
        try {
          const result = await deleteLeftoverFolders(prepared.folders);
          deleted += result.deleted.length;
          for (const skip of result.skipped) problems.push(`Skipped folder ${skip.id}: ${skip.reason}`);
        } catch (err) {
          problems.push(`Folders: ${err instanceof Error ? err.message : String(err)}`);
        }
        done += prepared.folders.length - 1;
        step();
      }

      const state = useStore.getState();
      for (const id of prepared.sessionIds) {
        if (state.sessions.some((session) => session.id === id)) state.removeSession(id);
      }
      setPhase({ step: 'result', deleted, backupPath: prepared.backupPath, problems });
      onDone?.();
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
      setPhase({ step: 'result', deleted, backupPath: null, problems });
    }
  };

  const sessionsOutsideTabs = (candidates?.sessions ?? []);

  return (
    <div className={`fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm ${PHONE_SHEET_BACKDROP}`} onMouseDown={(event) => {
      if (event.target === event.currentTarget && phase.step !== 'working') onClose();
    }}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Clean up"
        data-cleanup-dialog
        className={`flex max-h-[85vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl focus:outline-none ${PHONE_SHEET_PANEL}`}
      >
        <div className="flex items-center gap-2 border-b border-canvas-border px-4 py-3">
          <Trash2 size={16} className="text-canvas-accent" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-canvas-text">Clean up</h2>
            <p className="text-[11px] text-canvas-muted">Pick what to delete. Nothing is deleted until you confirm.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={phase.step === 'working'}
            aria-label="Close clean up"
            className="ml-auto rounded p-1 text-canvas-muted hover:bg-canvas-border hover:text-canvas-text disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {phase.step === 'result' ? (
          <div data-cleanup-result className="space-y-3 overflow-y-auto p-4 text-xs text-canvas-text">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <CheckCircle2 size={16} className="text-green-400" aria-hidden="true" />
              Deleted {phase.deleted} item{phase.deleted === 1 ? '' : 's'}.
            </div>
            {phase.backupPath && (
              <p className="text-canvas-muted">Database backup: <span className="break-all text-canvas-text">{phase.backupPath}</span></p>
            )}
            {phase.problems.length > 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
                <p className="mb-1 font-medium text-amber-200">Some items were not deleted:</p>
                <ul className="list-disc space-y-0.5 pl-4 text-amber-100">
                  {phase.problems.map((problem) => <li key={problem}>{problem}</li>)}
                </ul>
              </div>
            )}
            <p className="text-canvas-muted">Folders are removed in the background, so free disk space grows over the next minute.</p>
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="rounded-md bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">Close</button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-canvas-border px-4 py-2 text-xs text-canvas-text">
              <label htmlFor="cleanup-days">Not used for</label>
              <select
                id="cleanup-days"
                data-cleanup-days
                value={days}
                disabled={phase.step !== 'pick'}
                onChange={(event) => setDays(Number(event.target.value))}
                className="rounded border border-canvas-border bg-canvas-bg px-1.5 py-0.5 text-xs text-canvas-text"
              >
                {CLEANUP_AGE_CHOICES.map((value) => <option key={value} value={value}>{value} days</option>)}
              </select>
              <span className="text-canvas-muted">· Running sessions are never listed.</span>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {error && <div className="rounded-md border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-200">{error}</div>}
              {!candidates && !error && (
                <div className="flex items-center gap-2 text-sm text-canvas-muted"><Loader2 size={15} className="animate-spin" /> Looking for old items…</div>
              )}
              {candidates && (
                <>
                  <Section
                    title="Old projects"
                    icon={<Layers size={13} />}
                    count={candidates.tabs.length}
                    onSelectSafe={() => setTabIds(new Set(candidates.tabs
                      .filter((tab) => { const info = tabDetails(tab.sessionIds); return !!info && !isRisky(info); })
                      .map((tab) => tab.id)))}
                  >
                    {candidates.tabs.map((tab) => (
                      <Row
                        key={tab.id}
                        id={`tab:${tab.id}`}
                        checked={tabIds.has(tab.id)}
                        onToggle={() => toggle(tabIds, setTabIds, tab.id)}
                        title={tab.name}
                        sub={`${tab.sessionIds.length} session${tab.sessionIds.length === 1 ? '' : 's'}${tab.documents ? ` · ${tab.documents} document${tab.documents === 1 ? '' : 's'}` : ''}`}
                        idleDays={tab.idleDays}
                        details={tabDetails(tab.sessionIds)}
                      />
                    ))}
                  </Section>

                  <Section
                    title="Old sessions"
                    icon={<Terminal size={13} />}
                    count={sessionsOutsideTabs.length}
                    onSelectSafe={() => setSessionIds(new Set(sessionsOutsideTabs
                      .filter((session) => { const info = details.get(session.id); return !!info && !isRisky(info); })
                      .map((session) => session.id)))}
                  >
                    {sessionsOutsideTabs.map((session) => {
                      const viaTab = tabSessions.has(session.id);
                      return (
                        <Row
                          key={session.id}
                          id={`session:${session.id}`}
                          checked={viaTab || sessionIds.has(session.id)}
                          disabled={viaTab}
                          onToggle={() => toggle(sessionIds, setSessionIds, session.id)}
                          title={session.name}
                          sub={`${session.tabName ?? 'No project'}${session.remote ? ' · remote' : ''}${viaTab ? ' · goes with its project' : ''}`}
                          idleDays={session.idleDays}
                          details={details.get(session.id)}
                        />
                      );
                    })}
                  </Section>

                  <Section
                    title="Left-over folders"
                    icon={<Folder size={13} />}
                    count={candidates.folders.length}
                    onSelectSafe={() => setFolders(new Set(candidates.folders
                      .filter((folder) => { const info = details.get(folder.name); return !!info && !isRisky(info); })
                      .map((folder) => folder.name)))}
                  >
                    {candidates.folders.map((folder) => (
                      <Row
                        key={folder.name}
                        id={`folder:${folder.name}`}
                        checked={folders.has(folder.name)}
                        onToggle={() => toggle(folders, setFolders, folder.name)}
                        title={folder.name}
                        sub="No session uses this folder"
                        idleDays={folder.idleDays}
                        details={details.get(folder.name)}
                      />
                    ))}
                  </Section>
                </>
              )}
            </div>

            <div className="border-t border-canvas-border px-4 py-3">
              {phase.step === 'working' ? (
                <div data-cleanup-progress className="flex items-center gap-2 text-xs text-canvas-text">
                  <Loader2 size={14} className="animate-spin" /> Deleting… {phase.done} of {phase.total}
                </div>
              ) : phase.step === 'confirm' && plan ? (
                <div data-cleanup-confirm className="space-y-2">
                  <p className="text-xs text-canvas-text">
                    Delete <strong>{plan.count}</strong> item{plan.count === 1 ? '' : 's'} for good? This frees about{' '}
                    <strong>{formatBytes(plan.bytes)}</strong>{plan.bytesPending ? ' (still measuring)' : ''}. A database backup is saved first.
                  </p>
                  {plan.risky > 0 && (
                    <p className="flex items-center gap-1.5 text-xs text-red-300">
                      <AlertTriangle size={13} aria-hidden="true" />
                      {plan.risky} folder{plan.risky === 1 ? ' has' : 's have'} code that may not be saved anywhere else.
                    </p>
                  )}
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setPhase({ step: 'pick' })} className="rounded-md px-3 py-1.5 text-xs text-canvas-text hover:bg-white/10">Back</button>
                    <button
                      type="button"
                      data-cleanup-delete
                      onClick={() => void run()}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                    >
                      Delete for good
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-canvas-muted">
                    {plan && plan.count > 0
                      ? `${plan.count} selected · about ${formatBytes(plan.bytes)}${plan.bytesPending ? '+' : ''}`
                      : 'Nothing selected.'}
                  </span>
                  <button
                    type="button"
                    data-cleanup-review
                    disabled={!plan || plan.count === 0}
                    onClick={() => setPhase({ step: 'confirm' })}
                    className="ml-auto rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-40"
                  >
                    Delete selected…
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
