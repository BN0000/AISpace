import React, { useState } from 'react';
import { Cloud, ExternalLink, Loader2, Plug, Power, Unplug } from 'lucide-react';
import { codespaceAction } from '../../lib/api/api';
import type { CodespaceView } from '../../types';

export function codespaceStatusText(codespace: CodespaceView): string {
  if (codespace.link === 'online') return 'Connected';
  if (codespace.link === 'connecting') return codespace.error ? `Reconnecting… (${codespace.error})` : 'Starting the codespace… (can take a minute or two)';
  if (codespace.link === 'error') return `Could not connect: ${codespace.error ?? 'unknown error'}`;
  if (codespace.state === 'Shutdown') return 'Stopped · starts when work arrives';
  return 'Not connected · connects when work arrives';
}

export function codespaceTone(codespace: CodespaceView): string {
  if (codespace.link === 'online') return 'text-emerald-300';
  if (codespace.link === 'connecting') return 'text-amber-300';
  if (codespace.link === 'error') return 'text-red-300';
  return 'text-canvas-muted';
}

const small = 'flex items-center gap-1 rounded border border-canvas-border px-1.5 py-0.5 text-[10px] text-canvas-text hover:border-canvas-accent disabled:opacity-40';

/** Status line and buttons for a codespace machine: open it, connect, disconnect or stop it. */
export default function CodespaceControls({ machineId, codespace, compact = false, onError }: {
  machineId: string;
  codespace: CodespaceView;
  compact?: boolean;
  onError: (error: unknown) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (action: 'connect' | 'disconnect' | 'stop') => {
    if (action === 'stop' && !window.confirm('Stop this codespace? Running work there ends. It starts again when work arrives.')) return;
    setBusy(action);
    try { await codespaceAction(machineId, action); } catch (error) { onError(error); } finally { setBusy(null); }
  };
  const linked = codespace.link === 'online' || codespace.link === 'connecting';
  return (
    <div className="space-y-1" data-codespace={codespace.name} data-codespace-link={codespace.link}>
      <p className={`flex items-start gap-1 text-[10px] ${codespaceTone(codespace)}`} role="status">
        {codespace.link === 'connecting' ? <Loader2 size={10} className="mt-px shrink-0 animate-spin" /> : <Cloud size={10} className="mt-px shrink-0" />}
        <span className="min-w-0 break-words">{codespaceStatusText(codespace)}</span>
      </p>
      {!compact && (
        <p className="truncate text-[10px] text-canvas-muted" title={codespace.repoPath}>
          {codespace.repository ?? codespace.name}{codespace.branch ? ` · ${codespace.branch}` : ''} · {codespace.repoPath}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        <a className={small} href={codespace.webUrl} target="_blank" rel="noreferrer" aria-label={`Open codespace ${codespace.name} in the browser`}>
          <ExternalLink size={10} /> Open
        </a>
        {linked ? (
          <button type="button" className={small} disabled={!!busy} onClick={() => void act('disconnect')} aria-label="Disconnect codespace">
            {busy === 'disconnect' ? <Loader2 size={10} className="animate-spin" /> : <Unplug size={10} />} Disconnect
          </button>
        ) : (
          <button type="button" className={small} disabled={!!busy} onClick={() => void act('connect')} aria-label="Connect codespace">
            {busy === 'connect' ? <Loader2 size={10} className="animate-spin" /> : <Plug size={10} />} Connect
          </button>
        )}
        <button type="button" className={small} disabled={!!busy} onClick={() => void act('stop')} aria-label="Stop codespace">
          {busy === 'stop' ? <Loader2 size={10} className="animate-spin" /> : <Power size={10} />} Stop
        </button>
      </div>
    </div>
  );
}
