import React, { useCallback, useEffect, useState } from 'react';
import { Check, Cloud, Copy, Loader2, Monitor, Pencil, RefreshCw, Server, Trash2 } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  addCodespace, addMachine, cancelRemoteAccessSignIn, fetchCodespaces, fetchMachines, removeMachine, renameMachine, repairMachine,
  setRemoteAccessEnabled, startRemoteAccessSignIn,
} from '../../lib/api/api';
import type { CodespaceSummary, Machine, MachinePairing, RemoteAccessStatus } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import CodespaceControls from '../sessions/CodespaceControls';
import RemoteDatabasesSection from '../spaces/RemoteDatabasesSection';

const button = 'rounded border border-canvas-border px-2 py-1 text-[11px] text-canvas-text hover:border-canvas-accent disabled:opacity-40';
const primary = 'rounded bg-canvas-accent px-2 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40';

export function platformLabel(platform?: string | null): string {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'macOS';
  if (platform === 'linux') return 'Linux';
  return platform || 'Not connected yet';
}

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

function CopyBox({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-canvas-muted">{label}</span>
        <button
          type="button"
          className="flex items-center gap-1 text-[10px] text-canvas-accent hover:underline"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <Check size={10} /> : <Copy size={10} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded border border-canvas-border bg-canvas-bg p-1.5 font-mono text-[10px] text-canvas-text">{text}</pre>
    </div>
  );
}

export function PairingSteps({ name, pairing, onDone }: { name: string; pairing: MachinePairing; onDone: () => void }) {
  const [shell, setShell] = useState<'windows' | 'unix'>('windows');
  return (
    <div className="space-y-2 rounded-md border border-canvas-accent/40 bg-canvas-accent/5 p-2.5 text-[11px]">
      <p className="font-semibold text-canvas-text">Connect “{name}”</p>
      <ol className="list-decimal space-y-1 pl-4 text-canvas-muted">
        <li>On that machine, install Node.js 18+ and the GitHub Copilot CLI, and sign in to Copilot.</li>
        <li>Run the command below there and keep it running.</li>
        <li>Back here, set a session’s <strong>Runs on</strong> to this machine.</li>
      </ol>
      <div className="flex gap-1">
        {(['windows', 'unix'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={shell === value}
            onClick={() => setShell(value)}
            className={`rounded px-2 py-0.5 text-[10px] ${shell === value ? 'bg-canvas-accent/20 text-canvas-accent' : 'text-canvas-muted hover:text-canvas-text'}`}
          >
            {value === 'windows' ? 'Windows (PowerShell)' : 'Mac / Linux'}
          </button>
        ))}
      </div>
      <CopyBox label="Command" text={pairing.commands[shell]} />
      <p className="text-[10px] text-amber-200">This command contains the machine’s key. Treat it like a password.</p>
      {pairing.local && (
        <p className="text-[10px] text-amber-200">Remote access is off, so this command only works on this computer. Turn remote access on to connect another machine.</p>
      )}
      <button type="button" className={button} onClick={onDone}>Done</button>
    </div>
  );
}

export function RemoteAccessCard({ status, onStatus, onError }: {
  status: RemoteAccessStatus | null;
  onStatus: (status: RemoteAccessStatus) => void;
  onError: (error: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<RemoteAccessStatus | void>) => {
    setBusy(true);
    try {
      const next = await action();
      if (next) onStatus(next);
    } catch (error) { onError(error); } finally { setBusy(false); }
  };

  if (!status) {
    return <p className="flex items-center gap-1.5 text-[11px] text-canvas-muted"><Loader2 size={12} className="animate-spin" /> Checking remote access…</p>;
  }
  if (!status.installed) {
    return (
      <div className="space-y-1.5 text-[11px] text-canvas-muted">
        <p>Remote access uses Microsoft Dev Tunnels. Install its command-line tool on this computer, then refresh:</p>
        <CopyBox label="Mac" text="brew install --cask devtunnel" />
        <a className="text-canvas-accent hover:underline" href="https://aka.ms/devtunnels/download" target="_blank" rel="noreferrer">Other ways to install</a>
      </div>
    );
  }
  if (!status.signedIn) {
    return (
      <div className="space-y-1.5 text-[11px]">
        <p className="text-canvas-muted">Sign in to Dev Tunnels so other machines can reach AI Space through a private tunnel that only your account can use.</p>
        {status.signIn ? (
          <div className="space-y-1.5 rounded border border-canvas-border p-2">
            <p className="text-canvas-text">{status.signIn.message}</p>
            {status.signIn.code && <CopyBox label="Code" text={status.signIn.code} />}
            {status.signIn.url && <a className="text-canvas-accent hover:underline" href={status.signIn.url} target="_blank" rel="noreferrer">{status.signIn.url}</a>}
            <button type="button" className={button} disabled={busy} onClick={() => run(cancelRemoteAccessSignIn)}>Cancel</button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={primary} disabled={busy} onClick={() => run(() => startRemoteAccessSignIn('microsoft'))}>Sign in with Microsoft</button>
            <button type="button" className={button} disabled={busy} onClick={() => run(() => startRemoteAccessSignIn('github'))}>Use GitHub</button>
          </div>
        )}
      </div>
    );
  }
  const stateText = {
    off: 'Off. Only runners on this computer can connect.',
    starting: 'Starting the tunnel…',
    on: 'On. Private tunnel, only your account can use it.',
    error: 'Not working right now.',
  }[status.hosting];
  return (
    <div className="space-y-1.5 text-[11px]">
      <p className="text-canvas-muted">Signed in as <span className="text-canvas-text">{status.user}</span></p>
      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          className="accent-indigo-500"
          checked={status.enabled}
          disabled={busy}
          onChange={(event) => run(() => setRemoteAccessEnabled(event.target.checked))}
        />
        <span className="text-canvas-text">Let my other machines connect</span>
      </label>
      <p className={status.hosting === 'on' ? 'text-emerald-300' : status.hosting === 'error' ? 'text-red-300' : 'text-canvas-muted'}>
        {status.hosting === 'starting' && <Loader2 size={10} className="mr-1 inline animate-spin" />}
        {stateText}
      </p>
      {status.error && <p className="text-[10px] text-red-300" role="alert">{status.error}</p>}
    </div>
  );
}

function MachineRow({ machine, onPair, onError }: {
  machine: Machine;
  onPair: (name: string, pairing: MachinePairing) => void;
  onError: (error: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); } catch (error) { onError(error); } finally { setBusy(false); }
  };
  const info = machine.info;
  const codespace = machine.codespace ?? null;
  return (
    <li className="rounded-md border border-canvas-border bg-canvas-bg p-2 text-[11px]" aria-label={`Machine ${machine.name}`}>
      <div className="flex items-center gap-1.5">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${machine.online ? 'bg-emerald-400' : 'bg-canvas-border'}`}
          title={machine.online ? 'Online' : 'Offline'}
        />
        {codespace && <Cloud size={11} className="shrink-0 text-sky-300" aria-label="GitHub codespace" />}
        <span className="min-w-0 flex-1 truncate font-medium text-canvas-text">{machine.name}</span>
        <button type="button" aria-label={`Rename ${machine.name}`} className="p-0.5 text-canvas-muted hover:text-canvas-text" disabled={busy}
          onClick={() => {
            const name = window.prompt('Machine name', machine.name)?.trim();
            if (name && name !== machine.name) void act(async () => { await renameMachine(machine.id, name); });
          }}>
          <Pencil size={11} />
        </button>
        <button type="button" aria-label={`Remove ${machine.name}`} className="p-0.5 text-canvas-muted hover:text-red-300" disabled={busy}
          onClick={() => {
            const note = codespace ? ' The codespace itself is not deleted.' : '';
            if (window.confirm(`Remove "${machine.name}"? Its runner stops working and its sessions go back to running on this computer.${note}`)) {
              void act(async () => { await removeMachine(machine.id); });
            }
          }}>
          <Trash2 size={11} />
        </button>
      </div>
      {codespace ? (
        <div className="mt-1 space-y-1">
          <CodespaceControls machineId={machine.id} codespace={codespace} onError={onError} />
          <p className="text-[10px] text-canvas-muted">
            {machine.sessions} session{machine.sessions === 1 ? '' : 's'}
            {machine.running ? ` · ${machine.running} running` : ''}
            {machine.queued ? ` · ${machine.queued} waiting` : ''}
            {machine.online && !info.copilot ? ' · Copilot CLI not found there' : ''}
          </p>
        </div>
      ) : (<>
      <p className="mt-0.5 text-[10px] text-canvas-muted">
        {machine.online ? 'Online' : `Offline · last seen ${ago(machine.last_seen_at)}`}
        {info.platform ? ` · ${platformLabel(info.platform)}${info.hostname ? ` (${info.hostname})` : ''}` : ''}
      </p>
      <p className="text-[10px] text-canvas-muted">
        {machine.sessions} session{machine.sessions === 1 ? '' : 's'}
        {machine.running ? ` · ${machine.running} running` : ''}
        {machine.queued ? ` · ${machine.queued} waiting` : ''}
        {info.platform && !info.copilot ? ' · Copilot CLI not found there' : ''}
      </p>
      <button type="button" className="mt-1 text-[10px] text-canvas-accent hover:underline" disabled={busy}
        onClick={() => {
          if (!window.confirm(`Make a new connect command for "${machine.name}"? The old one stops working.`)) return;
          void act(async () => {
            const result = await repairMachine(machine.id);
            onPair(result.machine.name, result.pairing);
          });
        }}>
        Connect again
      </button>
      </>)}
    </li>
  );
}

export default function MachinesPanel() {
  const machines = useStore((state) => state.machines);
  const setMachines = useStore((state) => state.setMachines);
  const close = useCallback(() => {
    if (useStore.getState().activeRightPanel === 'machines') useStore.setState({ activeRightPanel: null });
  }, []);
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [pairing, setPairing] = useState<{ name: string; pairing: MachinePairing } | null>(null);
  const report = useCallback((value: unknown) => setError(value instanceof Error ? value.message : String(value)), []);

  const refresh = useCallback(async (force = false) => {
    try {
      const result = await fetchMachines(force);
      setMachines(result.machines);
      setStatus(result.remoteAccess);
    } catch (value) { report(value); }
  }, [report, setMachines]);

  useEffect(() => { void refresh(true); }, [refresh]);
  // Machine and tunnel changes arrive as realtime machine updates; re-read the tunnel state with them.
  const revision = useStore((state) => state.machinesRevision);
  useEffect(() => {
    if (revision === 0) return;
    const timer = setTimeout(() => { void refresh(); }, 300);
    return () => clearTimeout(timer);
  }, [revision, refresh]);
  useEffect(() => {
    if (!status?.signIn && status?.hosting !== 'starting') return;
    const timer = setInterval(() => { void refresh(true); }, 2000);
    return () => clearInterval(timer);
  }, [status?.signIn, status?.hosting, refresh]);

  const add = async () => {
    if (!name.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const result = await addMachine(name.trim());
      setPairing({ name: result.machine.name, pairing: result.pairing });
      setName('');
    } catch (value) { report(value); } finally { setAdding(false); }
  };

  return (
    <RightPanelFrame
      panel="machines"
      title="Machines"
      subtitle="Your other computers, and databases sessions can use"
      icon={<Server size={16} className="text-canvas-accent" />}
      widthClass="w-80"
      onClose={close}
    >
      <div className="space-y-4 p-3">
        {error && (
          <p role="alert" className="rounded border border-red-400/40 bg-red-500/10 p-2 text-[11px] text-red-300">
            {error} <button type="button" className="ml-1 underline" onClick={() => setError(null)}>Dismiss</button>
          </p>
        )}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-canvas-muted">Remote access</h3>
            <button type="button" aria-label="Refresh remote access" className="p-0.5 text-canvas-muted hover:text-canvas-text" onClick={() => void refresh(true)}>
              <RefreshCw size={11} />
            </button>
          </div>
          <RemoteAccessCard status={status} onStatus={setStatus} onError={report} />
        </section>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-canvas-muted">Your machines</h3>
          {pairing && <PairingSteps name={pairing.name} pairing={pairing.pairing} onDone={() => setPairing(null)} />}
          {machines.length === 0 ? (
            <p className="flex items-center gap-1.5 text-[11px] text-canvas-muted"><Monitor size={12} /> No machines yet. Everything runs on this computer.</p>
          ) : (
            <ul className="space-y-1.5">
              {machines.map((machine) => (
                <MachineRow key={machine.id} machine={machine} onError={report}
                  onPair={(machineName, value) => setPairing({ name: machineName, pairing: value })} />
              ))}
            </ul>
          )}
          <form className="flex gap-1.5" onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name, e.g. Windows box"
              aria-label="New machine name"
              maxLength={80}
              className="min-w-0 flex-1 rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-[11px] text-canvas-text focus:border-canvas-accent focus:outline-none"
            />
            <button type="submit" className={primary} disabled={adding || !name.trim()}>
              {adding ? 'Adding…' : 'Add machine'}
            </button>
          </form>
          <p className="text-[10px] text-canvas-muted">
            Pick a machine under Runs on when you create a session. It runs there when a message, a flow or another session gives it work.
          </p>
        </section>

        <CodespacePicker onError={report} />

        <RemoteDatabasesSection onError={report} />
      </div>
    </RightPanelFrame>
  );
}

/** Lists the user's GitHub codespaces (through gh) and adds one as a machine. */
function CodespacePicker({ onError }: { onError: (error: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [list, setList] = useState<CodespaceSummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = async () => {
    setLoading(true);
    try {
      const result = await fetchCodespaces();
      setList(result.codespaces);
      setProblem(result.available ? null : result.error ?? 'gh is not available.');
    } catch (error) { onError(error); } finally { setLoading(false); }
  };
  const add = async (name: string) => {
    setAdding(name);
    try {
      await addCodespace(name);
      await load();
    } catch (error) { onError(error); } finally { setAdding(null); }
  };
  return (
    <section className="space-y-2" aria-label="GitHub Codespaces">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-canvas-muted">GitHub Codespaces</h3>
      <p className="text-[10px] text-canvas-muted">
        Run sessions and agent teams in a codespace. AI Space connects it through the GitHub CLI (gh), starts it when work arrives,
        and lets go after 20 quiet minutes so GitHub can stop it.
      </p>
      {!open ? (
        <button type="button" className={button} onClick={() => { setOpen(true); void load(); }}>Add a codespace</button>
      ) : (
        <div className="space-y-1.5 rounded-md border border-canvas-border p-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-canvas-text">Your codespaces</span>
            <div className="flex items-center gap-1">
              <button type="button" aria-label="Refresh codespaces" className="p-0.5 text-canvas-muted hover:text-canvas-text" onClick={() => void load()}>
                {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
              </button>
              <button type="button" className="text-[10px] text-canvas-muted hover:text-canvas-text" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
          {problem && <p role="alert" className="text-[10px] text-red-300">{problem}</p>}
          {list && list.length === 0 && !problem && (
            <p className="text-[10px] text-canvas-muted">
              No codespaces yet. Make one on <a className="text-canvas-accent hover:underline" href="https://github.com/codespaces" target="_blank" rel="noreferrer">github.com/codespaces</a>, then refresh.
            </p>
          )}
          <ul className="space-y-1">
            {(list ?? []).map((item) => (
              <li key={item.name} className="flex items-center gap-1.5 text-[10px]" aria-label={`Codespace ${item.name}`}>
                <Cloud size={11} className="shrink-0 text-sky-300" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-canvas-text">{item.displayName || item.name}</span>
                  <span className="block truncate text-canvas-muted">{item.repository}{item.branch ? ` · ${item.branch}` : ''} · {item.state ?? 'unknown'}</span>
                </span>
                {item.machineId ? (
                  <span className="shrink-0 text-emerald-300">Added</span>
                ) : (
                  <button type="button" className={primary} disabled={!!adding} onClick={() => void add(item.name)} aria-label={`Use codespace ${item.name}`}>
                    {adding === item.name ? 'Adding…' : 'Use'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
