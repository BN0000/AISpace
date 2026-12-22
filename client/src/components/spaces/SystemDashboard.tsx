import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, Database, HardDrive, Loader2, MemoryStick,
  RefreshCw, Server, Trash2, X,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import type { ResourceHealth, ResourceLevel } from '../../lib/api/systemAlive';
import IconButton from '../common/IconButton';
import CleanupDialog from '../dialogs/CleanupDialog';

interface SizeResult {
  path: string;
  exists: boolean;
  bytes: number;
  fileCount: number;
  directoryCount: number;
  symlinkCount: number;
  errors: string[];
  truncated: boolean;
  scanMs: number;
  cached: boolean;
  calculating: boolean;
}

interface StatsResponse {
  generatedAt: string;
  resources?: ResourceHealth | null;
  responseMs: number;
  process: {
    pid: number;
    ppid: number;
    platform: string;
    uptimeSeconds: number;
    memory: {
      rss: number;
      heapTotal: number;
      heapUsed: number;
      external: number;
      arrayBuffers: number;
    };
  };
  disk: {
    projectRoot: string;
    database: {
      path: string;
      bytes: number;
      files: { path: string; exists: boolean; bytes: number }[];
    };
    paths: Record<string, SizeResult>;
    cacheTtlMs: number;
    maxScanEntries: number;
  };
  app: {
    counts: Record<string, number>;
    childProcesses: {
      trackedTerminalProcesses: number;
      liveTerminalProcesses: number;
      live: {
        sessionId: string;
        sessionName: string;
        status: string;
        terminalRuntimeState: string;
        pid: number;
      }[];
    };
  };
}

const REFRESH_MS = 10_000;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function displayPath(value: string): string {
  const home = typeof window === 'undefined' ? '' : '';
  return home ? value.replace(home, '~') : value;
}

function StatCard({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-canvas-border bg-canvas-bg/70 p-3">
      <div className="flex items-center gap-2 text-canvas-muted">
        {icon}
        <span className="text-[10px] uppercase tracking-wide font-semibold">{label}</span>
      </div>
      <div className="mt-2 text-lg font-semibold text-canvas-text">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-canvas-muted truncate">{sub}</div>}
    </div>
  );
}

const CHECK_DOT: Record<ResourceLevel, string> = {
  ok: 'bg-green-400',
  warning: 'bg-amber-400',
  critical: 'bg-red-500 shadow-[0_0_6px_2px_rgba(239,68,68,0.7)]',
};

function HealthChecks({ resources, onCleanup }: { resources: ResourceHealth; onCleanup: () => void }) {
  const old = resources.oldSessions;
  return (
    <section data-health-checks={resources.level}>
      <h3 className="mb-1.5 text-[11px] uppercase tracking-wide font-semibold text-canvas-muted">
        Health checks
      </h3>
      <div className="rounded-lg border border-canvas-border bg-canvas-bg/60 px-3">
        {resources.checks.map((check) => (
          <div key={check.id} data-health-check={check.id} data-level={check.level} className="flex items-start gap-2 py-2 border-b border-canvas-border/60 last:border-b-0">
            <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${CHECK_DOT[check.level]}`} aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-xs text-canvas-text">
                <span className="font-medium">{check.label}</span>
                <span className="text-canvas-muted"> · {check.summary}</span>
              </div>
              {check.level !== 'ok' && check.advice && (
                <div className={`text-[10px] ${check.level === 'critical' ? 'text-red-300' : 'text-amber-300'}`}>{check.advice}</div>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-[11px] text-canvas-muted">
          {old.count > 0
            ? `${old.count} session${old.count === 1 ? '' : 's'} not used for ${old.olderThanDays}+ days.`
            : 'No old sessions.'}
        </span>
        <button
          type="button"
          data-open-cleanup
          onClick={onCleanup}
          className="ml-auto flex items-center gap-1 rounded-md border border-canvas-border px-2 py-1 text-[11px] text-canvas-text hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-canvas-accent"
        >
          <Trash2 size={12} aria-hidden="true" /> Clean up…
        </button>
      </div>
    </section>
  );
}

function SizeRow({ label, entry }: { label: string; entry: SizeResult }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 border-b border-canvas-border/60 last:border-b-0">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium text-canvas-text">{label}</span>
          {entry.calculating && <Loader2 size={11} className="text-canvas-muted animate-spin" />}
          {entry.truncated && <AlertTriangle size={11} className="text-yellow-400" />}
        </div>
        <div className="text-[10px] text-canvas-muted truncate" title={entry.path}>
          {entry.exists ? displayPath(entry.path) : 'Not present'}
        </div>
        {entry.exists && (
          <div className="text-[10px] text-canvas-muted">
            {entry.fileCount.toLocaleString()} files · {entry.directoryCount.toLocaleString()} dirs
            {entry.cached ? ' · cached' : ''}
            {entry.scanMs ? ` · ${entry.scanMs}ms` : ''}
          </div>
        )}
      </div>
      <div className="shrink-0 text-sm font-semibold text-canvas-text">
        {formatBytes(entry.bytes)}
      </div>
    </div>
  );
}

export default function SystemDashboard() {
  const open = useStore((state) => state.systemDashboardOpen);
  const setOpen = useStore((state) => state.setSystemDashboardOpen);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);

  const load = async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await fetch('/api/stats', { signal });
      if (!response.ok) throw new Error(`Stats request failed (${response.status})`);
      setStats(await response.json());
      setError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    const id = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [open]);

  const mainCounts = useMemo(() => {
    const counts = stats?.app.counts ?? {};
    return [
      ['Sessions', counts.sessions ?? 0, `${counts.runningSessions ?? 0} running · ${counts.waitingSessions ?? 0} waiting`],
      ['Containers', counts.containers ?? 0, `${counts.contextLinks ?? 0} links`],
      ['Agents', counts.agents ?? 0, `${counts.runningSessionAgents ?? 0} running assignments`],
      ['Flows', counts.flows ?? 0, `${counts.runningFlows ?? 0} running`],
    ] as const;
  }, [stats]);

  if (!open) return null;

  return (
    <>
    {cleanupOpen && <CleanupDialog onClose={() => setCleanupOpen(false)} onDone={() => void load()} />}
    <aside aria-label="System dashboard" className="fixed top-14 left-4 z-50 w-[420px] max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-4.5rem)] max-sm:inset-x-2 max-sm:top-12 max-sm:w-auto max-sm:max-w-none max-sm:max-h-[calc(100dvh-3.5rem)] overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl flex flex-col">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-canvas-border">
        <Activity size={16} className="text-green-400" />
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-canvas-text">System dashboard</h2>
          <p className="text-[11px] text-canvas-muted">
            Refreshes every {REFRESH_MS / 1000}s
            {stats ? ` · ${stats.responseMs}ms response` : ''}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <IconButton
            onClick={() => void load()}
            className="p-1 rounded hover:bg-canvas-border text-canvas-muted hover:text-canvas-text"
            tooltip="Refresh stats"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </IconButton>
          <IconButton
            onClick={() => setOpen(false)}
            className="p-1 rounded hover:bg-canvas-border text-canvas-muted hover:text-canvas-text"
            tooltip="Close dashboard"
          >
            <X size={16} />
          </IconButton>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {error && (
          <div className="rounded-md border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-200">
            {error}
          </div>
        )}

        {!stats && !error && (
          <div className="flex items-center gap-2 text-sm text-canvas-muted">
            <Loader2 size={15} className="animate-spin" />
            Loading system stats…
          </div>
        )}

        {stats && (
          <>
            {stats.resources && <HealthChecks resources={stats.resources} onCleanup={() => setCleanupOpen(true)} />}

            <div className="grid grid-cols-2 gap-2">
              <StatCard
                label="RSS memory"
                value={formatBytes(stats.process.memory.rss)}
                sub={`Heap ${formatBytes(stats.process.memory.heapUsed)} / ${formatBytes(stats.process.memory.heapTotal)}`}
                icon={<MemoryStick size={13} />}
              />
              <StatCard
                label="Uptime"
                value={formatDuration(stats.process.uptimeSeconds)}
                sub={`PID ${stats.process.pid} · ${stats.process.platform}`}
                icon={<Server size={13} />}
              />
              <StatCard
                label="Project disk"
                value={formatBytes(stats.disk.paths.project.bytes)}
                sub={stats.disk.paths.project.calculating ? 'scan still running' : stats.disk.projectRoot}
                icon={<HardDrive size={13} />}
              />
              <StatCard
                label="SQLite"
                value={formatBytes(stats.disk.database.bytes)}
                sub={stats.disk.database.files.filter((item) => item.exists).length + ' files'}
                icon={<Database size={13} />}
              />
            </div>

            <section>
              <h3 className="mb-1.5 text-[11px] uppercase tracking-wide font-semibold text-canvas-muted">
                Disk hot spots
              </h3>
              <div className="rounded-lg border border-canvas-border bg-canvas-bg/60 px-3">
                <SizeRow label="Project root" entry={stats.disk.paths.project} />
                <SizeRow label="node_modules" entry={stats.disk.paths.nodeModules} />
                <SizeRow label="client/dist" entry={stats.disk.paths.clientDist} />
                <SizeRow label="server/dist" entry={stats.disk.paths.serverDist} />
                <SizeRow label="session workspaces" entry={stats.disk.paths.workspaces} />
                <SizeRow label="flow artifacts" entry={stats.disk.paths.flows} />
              </div>
            </section>

            <section>
              <h3 className="mb-1.5 text-[11px] uppercase tracking-wide font-semibold text-canvas-muted">
                App counts
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {mainCounts.map(([label, value, sub]) => (
                  <div key={label} className="rounded-lg border border-canvas-border bg-canvas-bg/60 p-2">
                    <div className="text-lg font-semibold text-canvas-text">{value.toLocaleString()}</div>
                    <div className="text-[11px] text-canvas-muted">{label}</div>
                    <div className="text-[10px] text-canvas-muted">{sub}</div>
                  </div>
                ))}
              </div>
            </section>

            <section>
              <h3 className="mb-1.5 text-[11px] uppercase tracking-wide font-semibold text-canvas-muted">
                Child processes
              </h3>
              <div className="rounded-lg border border-canvas-border bg-canvas-bg/60 p-3 text-xs text-canvas-text">
                {stats.app.childProcesses.liveTerminalProcesses} live of{' '}
                {stats.app.childProcesses.trackedTerminalProcesses} tracked terminal processes
                {stats.app.childProcesses.live.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {stats.app.childProcesses.live.map((item) => (
                      <div key={item.sessionId} className="flex justify-between gap-2 text-[11px]">
                        <span className="truncate text-canvas-muted">{item.sessionName}</span>
                        <span className="text-canvas-text">PID {item.pid}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <div className="text-[10px] text-canvas-muted">
              Last generated {new Date(stats.generatedAt).toLocaleTimeString()} · size cache TTL{' '}
              {Math.round(stats.disk.cacheTtlMs / 1000)}s
            </div>
          </>
        )}
      </div>
    </aside>
    </>
  );
}
