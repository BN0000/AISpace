import React from 'react';
import { AlertTriangle, Loader2, MoveRight, Trash2, X } from 'lucide-react';
import type { TabCloseAction } from '../../types';

interface CloseProjectDialogProps {
  projectName: string;
  sessionCount: number;
  liveSessionCount: number;
  flowCount: number;
  activeFlowCount: number;
  busyAction: TabCloseAction | null;
  error: string | null;
  onChoose: (action: TabCloseAction) => void;
  onCancel: () => void;
  /** Wording: "close" (default) or "delete" from the space explorer. */
  verb?: 'close' | 'delete';
}

export function requiresProjectCloseChoice(
  sessionCount: number,
  activeFlowCount = 0
): boolean {
  return sessionCount > 0 || activeFlowCount > 0;
}

export default function CloseProjectDialog({
  projectName,
  sessionCount,
  liveSessionCount,
  flowCount,
  activeFlowCount,
  busyAction,
  error,
  onChoose,
  onCancel,
  verb = 'close',
}: CloseProjectDialogProps) {
  const Verb = verb === 'delete' ? 'Delete' : 'Close';
  const busy = busyAction !== null;
  const plural = sessionCount === 1 ? 'session' : 'sessions';
  const flowPlural = flowCount === 1 ? 'flow' : 'flows';

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-project-title"
        aria-describedby="close-project-description"
        aria-busy={busy}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape' && !busy) onCancel();
        }}
        className="w-full max-w-lg rounded-xl border border-canvas-border bg-canvas-surface text-canvas-text shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-canvas-border px-5 py-4">
          <AlertTriangle size={18} className="shrink-0 text-amber-400" />
          <h2 id="close-project-title" className="min-w-0 flex-1 truncate font-semibold">
            {Verb} “{projectName}”?
          </h2>
          <button
            type="button"
            data-action="cancel"
            aria-label="Cancel closing project"
            disabled={busy}
            onClick={onCancel}
            className="text-canvas-muted hover:text-white disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <p id="close-project-description" className="text-sm text-canvas-muted">
            This project contains {sessionCount} {plural}
            {flowCount > 0 ? ` and ${flowCount} ${flowPlural}` : ''}. Choose whether to preserve
            its project work in General or remove it.
          </p>

          <button
            type="button"
            data-action="move"
            autoFocus
            disabled={busy}
            onClick={() => onChoose('move')}
            className="flex w-full items-start gap-3 rounded-lg border border-canvas-border p-3 text-left hover:border-canvas-accent hover:bg-canvas-accent/10 disabled:opacity-50"
          >
            {busyAction === 'move'
              ? <Loader2 size={18} className="mt-0.5 shrink-0 animate-spin" />
              : <MoveRight size={18} className="mt-0.5 shrink-0 text-canvas-accent" />}
            <span>
              <span className="block text-sm font-semibold">Move to General and {verb}</span>
              <span className="mt-1 block text-xs leading-relaxed text-canvas-muted">
                Keep every session, its terminal, and its current status. Containers move with
                their sessions, and project flows move with their complete run history.
                {liveSessionCount > 0
                  ? ` ${liveSessionCount} live ${liveSessionCount === 1 ? 'session stays' : 'sessions stay'} live.`
                  : ''}
                {activeFlowCount > 0
                  ? ` ${activeFlowCount} active ${activeFlowCount === 1 ? 'flow keeps its' : 'flows keep their'} current state.`
                  : ''}
              </span>
            </span>
          </button>

          <button
            type="button"
            data-action="terminate"
            disabled={busy}
            onClick={() => onChoose('terminate')}
            className="flex w-full items-start gap-3 rounded-lg border border-red-500/40 p-3 text-left hover:border-red-400 hover:bg-red-500/10 disabled:opacity-50"
          >
            {busyAction === 'terminate'
              ? <Loader2 size={18} className="mt-0.5 shrink-0 animate-spin" />
              : <Trash2 size={18} className="mt-0.5 shrink-0 text-red-400" />}
            <span>
              <span className="block text-sm font-semibold text-red-300">
                {sessionCount > 0 ? `Terminate sessions and ${verb}` : `Terminate flows and ${verb}`}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-canvas-muted">
                Cancel and await active flow processes, stop managed terminals, and remove project
                sessions, containers, flow topology, managed artifacts, and local session
                workspaces. Immutable flow run logs and metadata remain available.
              </span>
            </span>
          </button>

          {error && (
            <p role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              data-action="cancel"
              disabled={busy}
              onClick={onCancel}
              className="rounded-lg border border-canvas-border px-3 py-2 text-sm disabled:opacity-40"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
