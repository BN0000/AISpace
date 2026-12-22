import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlarmClock, Loader2 } from 'lucide-react';
import { relativeTime, scheduleLabel, type ScheduledAgent } from '../../lib/projects/scheduledAgents';
import AgentAvatar from '../common/AgentAvatar';

export const SCHEDULED_AGENT_COLOR = '#facc15';

/** One short line about what the agent does next. */
export function agentNextText(agent: ScheduledAgent): string {
  if (agent.running) return 'Running now';
  if (!agent.enabled) return 'Paused';
  if (agent.nextRunAt) return `Next ${relativeTime(agent.nextRunAt)}`;
  return 'Runs when you start it';
}

/** The last run's result, in a word. */
export function agentLastText(agent: ScheduledAgent): string {
  if (!agent.lastRun) return 'Not run yet';
  const word = { running: 'Running', succeeded: 'Done', failed: 'Failed', cancelled: 'Stopped' }[agent.lastRun.status];
  return `Last: ${word} ${relativeTime(agent.lastRun.finished_at ?? agent.lastRun.started_at)}`;
}

/** A scheduled agent that belongs to this space: an orbit with the agent at its centre. */
export default function ScheduledAgentNode({ data, selected }: NodeProps) {
  const agent = data.agent as ScheduledAgent;
  const failed = agent.lastRun?.status === 'failed' && !agent.running;
  return (
    <div
      data-scheduled-agent-id={agent.id}
      className={`relative w-[230px] rounded-2xl border-2 bg-canvas-surface px-3 py-2.5 shadow-lg transition-colors ${selected ? 'border-yellow-200' : 'border-yellow-400/50'} ${agent.enabled ? '' : 'opacity-70'}`}
    >
      <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl">
        <svg className="pointer-events-none absolute -right-6 -top-6 h-24 w-24 text-yellow-300/25" viewBox="0 0 100 100">
          <ellipse cx="50" cy="50" rx="44" ry="20" fill="none" stroke="currentColor" strokeWidth="1.5" transform="rotate(-20 50 50)" />
          <circle cx="50" cy="50" r="12" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <g className={agent.running ? 'animate-spin' : ''} style={{ transformOrigin: '50px 50px', animationDuration: '3s' }}>
            <circle cx="91" cy="35" r="3.5" fill="currentColor" />
          </g>
        </svg>
      </span>
      {/* Lines drawn from or to the card give the agent's runs access to that node. */}
      <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-yellow-400 !border-2 !border-canvas-bg" />
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-yellow-400 !border-2 !border-canvas-bg" />
      <div className="relative flex items-center gap-2">
        <span className="relative shrink-0">
          <AgentAvatar avatar={agent.avatar} seed={agent.id} name={agent.name} size={26} />
          {agent.running && <span className="absolute -inset-1 animate-ping rounded-full border border-yellow-300/70" />}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-canvas-text" title={agent.name}>{agent.name}</span>
        {agent.running
          ? <Loader2 size={13} className="shrink-0 animate-spin text-yellow-300" aria-label="Running" />
          : <AlarmClock size={13} className="shrink-0 text-yellow-300" aria-label="Scheduled agent" />}
      </div>
      <p className="relative mt-1 truncate text-[11px] text-canvas-muted" title={scheduleLabel(agent.schedule)}>{scheduleLabel(agent.schedule)}</p>
      <div className="relative mt-1 flex items-center gap-2 text-[10px]">
        <span className={agent.running ? 'text-yellow-200' : agent.enabled ? 'text-yellow-300/90' : 'text-amber-300/80'}>{agentNextText(agent)}</span>
        <span className={`ml-auto truncate ${failed ? 'text-rose-300' : 'text-canvas-muted'}`}>{agentLastText(agent)}</span>
      </div>
    </div>
  );
}
