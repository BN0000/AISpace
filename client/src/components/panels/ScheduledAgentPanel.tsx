import React, { useState } from 'react';
import { AlarmClock, ExternalLink, Loader2, LogOut, Pause, Play, Square } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { runScheduledAgent, setScheduledAgentEnabled, setScheduledAgentSpace, stopScheduledAgent } from '../../lib/api/api';
import { dateTimeLabel, scheduleLabel } from '../../lib/projects/scheduledAgents';
import RightPanelFrame from './RightPanelFrame';
import AgentAvatar from '../common/AgentAvatar';
import { MarkdownContent } from '../documents/MarkdownView';
import { agentLastText, agentNextText } from '../nodes/ScheduledAgentNode';

const button = 'flex items-center gap-1.5 rounded-lg border border-canvas-border px-2.5 py-1.5 text-xs text-canvas-text hover:border-yellow-400 disabled:opacity-50';
const label = 'text-[10px] font-semibold uppercase tracking-wide text-canvas-muted';

/** The side panel for a scheduled agent card on a space map. */
export default function ScheduledAgentPanel() {
  const agentId = useStore((state) => state.scheduledAgentId);
  const agent = useStore((state) => state.scheduledAgents.find((candidate) => candidate.id === agentId));
  const close = useStore((state) => state.closeScheduledAgentPanel);
  const upsert = useStore((state) => state.upsertScheduledAgent);
  const openScheduledAgent = useStore((state) => state.openScheduledAgent);
  const bumpScheduled = useStore((state) => state.bumpScheduled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); bumpScheduled(); } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  };

  if (!agent) {
    return (
      <RightPanelFrame panel="scheduled-agent" title="Scheduled agent" icon={<AlarmClock size={15} className="text-yellow-300" />} onClose={close}>
        <p className="p-4 text-xs text-canvas-muted">This agent is gone or no longer in this space.</p>
      </RightPanelFrame>
    );
  }

  return (
    <RightPanelFrame panel="scheduled-agent" title={agent.name} subtitle="Scheduled agent in this space" icon={<AlarmClock size={15} className="text-yellow-300" />} resizable onClose={close}>
      <div className="space-y-4 p-4 text-xs" data-scheduled-agent-panel={agent.id}>
        <div className="flex items-start gap-3">
          <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={40} className={agent.enabled ? '' : 'opacity-60'} />
          <div className="min-w-0 flex-1">
            {agent.description && <p className="text-canvas-text">{agent.description}</p>}
            <p className="mt-1 text-canvas-muted">{scheduleLabel(agent.schedule)}</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-canvas-border p-2">
            <div className={label}>Next</div>
            <div className="mt-0.5 text-canvas-text">{agentNextText(agent)}</div>
            {agent.nextRunAt && !agent.running && agent.enabled && <div className="text-[10px] text-canvas-muted">{dateTimeLabel(agent.nextRunAt)}</div>}
          </div>
          <div className="rounded-lg border border-canvas-border p-2">
            <div className={label}>Last run</div>
            <div className={`mt-0.5 ${agent.lastRun?.status === 'failed' ? 'text-rose-300' : 'text-canvas-text'}`}>{agentLastText(agent).replace(/^Last: /, '')}</div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {agent.running ? (
            <button className={button} disabled={busy} onClick={() => void act(async () => { await stopScheduledAgent(agent.id); })}>
              <Square size={12} /> Stop
            </button>
          ) : (
            <button className={button} disabled={busy} onClick={() => void act(async () => { await runScheduledAgent(agent.id); })}>
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} Run now
            </button>
          )}
          {agent.schedule.kind !== 'manual' && (
            <button className={button} disabled={busy} onClick={() => void act(async () => { upsert(await setScheduledAgentEnabled(agent.id, !agent.enabled)); })}>
              {agent.enabled ? <><Pause size={12} /> Pause</> : <><Play size={12} /> Resume</>}
            </button>
          )}
          <button className={button} onClick={() => openScheduledAgent(agent.id)}>
            <ExternalLink size={12} /> Open in Scheduled
          </button>
          <button className={button} disabled={busy} title="Take it off this space. It stays in Scheduled as a general agent."
            onClick={() => void act(async () => { upsert(await setScheduledAgentSpace(agent.id, null)); close(); })}>
            <LogOut size={12} /> Move to general
          </button>
        </div>
        {error && <p role="alert" className="rounded border border-rose-500/40 bg-rose-500/10 p-2 text-rose-200">{error}</p>}

        {agent.lastRun?.notify_message && (
          <div>
            <div className={label}>Last report</div>
            <div className="mt-1 max-h-80 overflow-y-auto rounded-lg border border-canvas-border bg-canvas-bg/60 p-2">
              <MarkdownContent content={agent.lastRun.notify_message} compact />
            </div>
          </div>
        )}
        <p className="text-[11px] leading-5 text-canvas-muted">
          Each run is told about this space: its name and its sessions. The Captain sees this agent and its last report.
        </p>
      </div>
    </RightPanelFrame>
  );
}
