import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { MessagesSquare, Users } from 'lucide-react';
import type { MessageHub } from '../../types';
import { mixColor } from '../../lib/sessions/messagingView';
import { cardLookStyle } from '../../lib/graph/nodeLook';

export const HUB_COLOR = '#c084fc';

const activityStyles: Record<MessageHub['activity'], string> = {
  talking: 'text-sky-300 border-sky-400/40',
  quiet: 'text-canvas-muted border-canvas-border',
  paused: 'text-amber-300 border-amber-400/40',
  closed: 'text-canvas-muted border-canvas-border',
};

const activityLabels: Record<MessageHub['activity'], string> = {
  talking: 'Talking', quiet: 'Quiet', paused: 'Paused', closed: 'Closed',
};

/** A group chat on the canvas. Connect sessions to it to make them members. */
export default function HubNode({ data, selected }: NodeProps) {
  const hub = data.hub as MessageHub;
  const openTasks = hub.tasks.filter((task) => task.status !== 'done').length;
  const lead = hub.members.find((member) => member.session_id === hub.lead_session_id);
  const workingMates = hub.members.filter((m) => m.session_id !== hub.lead_session_id && m.state !== 'stopped').length;
  // A team is framed in its flag color, so its members' tabs and lines match it at a glance.
  const teamColor = hub.is_team ? hub.color : null;
  const handleStyle = teamColor ? { background: teamColor } : undefined;
  return (
    <div
      data-hub-id={hub.id}
      data-card-size={hub.card_size ?? 'medium'}
      data-card-color={hub.card_color ?? 'default'}
      style={{ ...cardLookStyle(hub), ...(teamColor ? { borderColor: selected ? teamColor : mixColor(teamColor, 0.6) } : {}) }}
      className={`w-[230px] rounded-2xl border-2 bg-canvas-surface px-3 py-2.5 shadow-lg transition-colors ${
        teamColor ? '' : selected ? 'border-purple-300' : 'border-purple-400/50'
      } ${hub.status === 'closed' ? 'opacity-60' : ''}`}
    >
      <Handle type="target" position={Position.Left} style={handleStyle} className={`!w-3 !h-3 ${teamColor ? '' : '!bg-purple-400 '}!border-2 !border-canvas-bg`} />
      <Handle type="source" position={Position.Right} style={handleStyle} className={`!w-3 !h-3 ${teamColor ? '' : '!bg-purple-400 '}!border-2 !border-canvas-bg`} />
      <div
        className={`flex items-center gap-2 ${teamColor ? '-mx-3 -mt-2.5 mb-1 rounded-t-[14px] border-b px-3 py-2' : ''}`}
        style={teamColor ? { backgroundColor: mixColor(teamColor, 0.2), borderColor: mixColor(teamColor, 0.45) } : undefined}
      >
        {teamColor
          ? <Users size={15} style={{ color: teamColor }} className="shrink-0" aria-label="Team" data-team-color={teamColor} />
          : hub.is_team ? <Users size={15} className="shrink-0 text-purple-300" /> : <MessagesSquare size={15} className="shrink-0 text-purple-300" />}
        <span className="truncate text-sm font-semibold text-canvas-text" title={hub.name}>{hub.name}</span>
        <span className={`ml-auto shrink-0 rounded-full border px-1.5 text-[9px] font-semibold uppercase ${activityStyles[hub.activity]}`}>
          {activityLabels[hub.activity]}
        </span>
      </div>
      {hub.goal && <p className="mt-1 line-clamp-2 text-[11px] text-canvas-muted" title={hub.goal}>{hub.goal}</p>}
      <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-canvas-muted">
        {hub.is_team
          ? <span className="font-semibold text-purple-300" style={teamColor ? { color: mixColor(teamColor, 0.55, '#ffffff') } : undefined}>Team · {workingMates} working</span>
          : <span>{hub.members.length} member{hub.members.length === 1 ? '' : 's'}</span>}
        <span>Round {hub.round}/{hub.max_rounds}</span>
        {openTasks > 0 && <span>{openTasks} open task{openTasks === 1 ? '' : 's'}</span>}
        {lead && <span className="truncate max-w-[120px]" title={`Lead: ${lead.name}`}>Lead: {lead.name}</span>}
      </div>
      {hub.members.length === 0 && (
        <p className="mt-1.5 text-[10px] text-purple-300/80">Drag a connection from a session to add it.</p>
      )}
    </div>
  );
}
