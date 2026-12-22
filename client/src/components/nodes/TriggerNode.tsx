import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { FileSearch, GitPullRequest, Terminal, Webhook, Zap } from 'lucide-react';
import type { Trigger, TriggerKind } from '../../types';
import { cardLookStyle } from '../../lib/graph/nodeLook';

export const TRIGGER_COLOR = '#fb923c';

export const TRIGGER_KIND_LABEL: Record<TriggerKind, string> = {
  webhook: 'Webhook', file: 'File change', github_pr: 'New GitHub PR', command: 'Command output',
};

export function TriggerKindIcon({ kind, size = 15, className = '' }: { kind: TriggerKind; size?: number; className?: string }) {
  const Icon = kind === 'webhook' ? Webhook : kind === 'file' ? FileSearch : kind === 'github_pr' ? GitPullRequest : Terminal;
  return <Icon size={size} className={className} />;
}

export function relativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

/** What the trigger watches, in a few words. */
export function triggerWatchText(trigger: Trigger): string {
  const config = trigger.config;
  if (trigger.kind === 'file') return config.path ? `${config.path}${config.extensions?.length ? ` (${config.extensions.join(', ')})` : ''}` : 'Set a path to watch';
  if (trigger.kind === 'github_pr') return config.repo || 'Set a repository';
  if (trigger.kind === 'command') return config.command || 'Set a command';
  return 'Call its URL to fire it';
}

/** A trigger on the canvas. Connect it to sessions to wake them, or to a queue to add items. */
export default function TriggerNode({ data, selected }: NodeProps) {
  const trigger = data.trigger as Trigger;
  const off = !trigger.enabled;
  const state = off ? 'Off' : trigger.last_error ? 'Error' : 'On';
  const stateStyle = off ? 'text-canvas-muted border-canvas-border' : trigger.last_error ? 'text-rose-300 border-rose-400/40' : 'text-orange-300 border-orange-400/40';
  return (
    <div
      data-trigger-id={trigger.id}
      data-card-size={trigger.card_size ?? 'medium'}
      data-card-color={trigger.card_color ?? 'default'}
      style={cardLookStyle(trigger)}
      className={`w-[230px] rounded-2xl border-2 bg-canvas-surface px-3 py-2.5 shadow-lg transition-colors ${selected ? 'border-orange-300' : 'border-orange-400/50'} ${off ? 'opacity-70' : ''}`}
    >
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-orange-400 !border-2 !border-canvas-bg" />
      <div className="flex items-center gap-2">
        <Zap size={15} className="shrink-0 text-orange-300" />
        <span className="truncate text-sm font-semibold text-canvas-text" title={trigger.name}>{trigger.name}</span>
        <span className={`ml-auto shrink-0 rounded-full border px-1.5 text-[9px] font-semibold uppercase ${stateStyle}`} title={trigger.last_error ?? undefined}>{state}</span>
      </div>
      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-canvas-muted">
        <TriggerKindIcon kind={trigger.kind} size={12} className="shrink-0 text-orange-300/80" />
        <span className="shrink-0">{TRIGGER_KIND_LABEL[trigger.kind]}</span>
      </div>
      <p className="mt-0.5 truncate font-mono text-[10px] text-canvas-muted" title={triggerWatchText(trigger)}>{triggerWatchText(trigger)}</p>
      <div className="mt-1.5 flex gap-2 text-[10px] text-canvas-muted">
        <span>Fired {trigger.fire_count}×</span>
        <span>Last {relativeTime(trigger.last_fired_at)}</span>
      </div>
      {trigger.targets.length === 0 && (
        <p className="mt-1 text-[10px] text-orange-300/80">Connect it to a session or a queue.</p>
      )}
    </div>
  );
}
