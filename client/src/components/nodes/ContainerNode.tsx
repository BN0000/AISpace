import React, { memo, useState } from 'react';
import { NodeResizer, type NodeProps } from '@xyflow/react';
import { Boxes, Users, Trash2, Brain, ShieldOff, Sparkles, PencilRuler, History } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { updateContainer, deleteContainer, setContainerSkills } from '../../lib/api/api';
import { containerSupportsSharedMemory, type Container } from '../../types';
import IconButton from '../common/IconButton';
import { agentsForTab } from '../../lib/projects/agentPool';

/**
 * A container renders behind the session boxes as a labelled, resizable region.
 * Context containers group sessions that share memory; agent pool containers
 * group the agent roster.
 */
function ContainerNode({ data, id, selected }: NodeProps) {
  const container = data.container as Container;
  const { agents: roster, memory, setActiveContainer, activeContainerId, tabs, skills, setShowTabSettings, setCustomEditor } = useStore();
  const isPool = container.kind === 'agent_pool';
  const isBoundary = container.kind === 'boundary';
  const isSkills = container.kind === 'skills';
  const isHistory = container.kind === 'history';
  const isCustom = container.kind === 'custom';
  const supportsMemory = containerSupportsSharedMemory(container);
  const entries = memory[container.id] ?? [];
  const isActive = activeContainerId === container.id;

  // An agent pool shows the roster its own tab offers
  const tab = tabs.find((t) => t.id === container.tab_id);
  const agents = agentsForTab(tab, roster);

  // A skills container owns its own selected skill list, independent of the tab.
  const containerSkills = skills.filter((s) => container.skill_ids.includes(s.id));

  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(container.name);
  const [actionError, setActionError] = useState<string | null>(null);

  const commitName = () => {
    setEditing(false);
    const next = draftName.trim();
    if (!next || next === container.name) {
      setDraftName(container.name);
      return;
    }
    setActionError(null);
    updateContainer(id, { name: next }).catch((error) => {
      setDraftName(container.name);
      setActionError(error instanceof Error ? error.message : 'Could not rename the container.');
    });
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    deleteContainer(id);
  };

  const handleOpenMemory = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (supportsMemory) setActiveContainer(container.id);
  };

  const toggleContainerSkill = async (skillId: string) => {
    const next = container.skill_ids.includes(skillId)
      ? container.skill_ids.filter((id) => id !== skillId)
      : [...container.skill_ids, skillId];
    try {
      setActionError(null);
      await setContainerSkills(container.id, next);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not update container skills.');
    }
  };

  return (
    <>
      {/* Resizing writes straight through to the server on release */}
      <NodeResizer
        isVisible={selected}
        minWidth={260}
        minHeight={160}
        color={container.color}
        handleClassName="!w-2.5 !h-2.5 !rounded-sm"
        lineClassName="!border-transparent"
        onResizeEnd={(_, params) =>
          updateContainer(id, {
            position_x: params.x,
            position_y: params.y,
            width: params.width,
            height: params.height,
          }).catch((error) => setActionError(error instanceof Error ? error.message : 'Could not resize the container.'))
        }
      />

      <div
        data-screenshot-target="container"
        data-container-kind={container.kind}
        data-container-name={container.name}
        className={`w-full h-full rounded-2xl border-2 transition-colors ${isBoundary || isSkills || isHistory ? 'border-solid' : 'border-dashed'}`}
        style={{
          borderColor: isCustom || isActive || selected ? container.color : `${container.color}${isBoundary ? '99' : '66'}`,
          backgroundColor: isSkills ? `${container.color}14` : isHistory ? `${container.color}12` : `${container.color}0d`,
        }}
      >
        <div className="flex items-center gap-2 px-3 py-2">
          {isPool ? (
            <Users size={13} style={{ color: container.color }} />
          ) : isSkills ? (
            <Sparkles size={13} style={{ color: container.color }} />
          ) : isBoundary ? (
            <ShieldOff size={13} style={{ color: container.color }} />
          ) : isHistory ? (
            <History size={13} style={{ color: container.color }} />
          ) : isCustom ? (
            <PencilRuler size={13} className="text-white" />
          ) : (
            <Boxes size={13} style={{ color: container.color }} />
          )}

          {editing ? (
            <input
              autoFocus
              value={draftName}
              maxLength={isCustom ? 80 : undefined}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') { setDraftName(container.name); setEditing(false); }
              }}
              className="nodrag text-xs font-semibold bg-canvas-bg border rounded px-1 py-0.5 focus:outline-none"
              style={{ color: container.color, borderColor: container.color }}
            />
          ) : (
            <span
              onDoubleClick={() => { setDraftName(container.name); setEditing(true); }}
              className="text-xs font-semibold cursor-text truncate min-w-0"
              style={{ color: container.color }}
              title="Double-click to rename"
            >
              {container.name}
            </span>
          )}

          <span className="text-[10px] text-canvas-muted">
            {isPool
              ? `${tab?.agent_pool_mode === 'all' ? 'all ' : ''}${agents.length} agents · ${container.session_ids.length} sessions`
              : isSkills
                ? `${containerSkills.length} skills · ${container.session_ids.length} sessions`
                : `${container.session_ids.length} sessions`}
          </span>
          {isBoundary && (
            <span
              className="text-[9px] px-1 rounded"
              style={{ backgroundColor: `${container.color}33`, color: container.color }}
              title="Sessions inside inherit no history from any other session"
            >
              isolated
            </span>
          )}

          <div className="flex-1" />

          {isCustom && (
            <IconButton
              tooltip="Edit custom container definition"
              className="p-1 rounded text-white hover:bg-canvas-border/60"
              onClick={(event) => {
                event.stopPropagation();
                setCustomEditor({
                  kind: 'container',
                  initial: { name: container.name, definition: container.custom_definition ?? '' },
                  onApply: async (definition) => {
                    await updateContainer(id, {
                      name: definition.name, custom_definition: definition.definition,
                    });
                  },
                });
              }}
            >
              <PencilRuler size={12} />
            </IconButton>
          )}
          {supportsMemory && (
            <IconButton
              onClick={handleOpenMemory}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-canvas-muted hover:text-canvas-text hover:bg-canvas-border/60 transition-colors"
              tooltip="Open this container's shared memory"
            >
              <Brain size={11} />
              {container.memory_count ?? entries.length}
            </IconButton>
          )}
          <IconButton
            onClick={handleDelete}
            className="p-1 rounded text-canvas-muted hover:text-red-400 hover:bg-red-900/20 transition-colors"
            tooltip={`Delete ${container.name}`}
          >
            <Trash2 size={11} />
          </IconButton>
        </div>

        {isCustom && (
          <p className="px-3 pb-2 text-[11px] text-white/70 truncate" title={container.custom_definition}>
            {container.custom_definition}
          </p>
        )}
        {actionError && <p role="alert" className="px-3 pb-2 text-xs text-red-300">{actionError}</p>}

        {/* A skills container owns a local checklist of reusable skills. */}
        {isSkills && (
          <div className="nodrag px-3 pb-2 space-y-1 overflow-y-auto max-h-[calc(100%-2.5rem)]">
            <p className="text-[10px] text-amber-100/80">
              Skills selected here are written to sessions inside this container.
            </p>
            {skills.length === 0 ? (
              <button
                onClick={(e) => { e.stopPropagation(); setShowTabSettings(true); }}
                className="text-[11px] text-canvas-muted italic hover:text-canvas-text"
              >
                No skills exist — open Project settings to create one
              </button>
            ) : (
              skills.map((skill) => {
                const selected = container.skill_ids.includes(skill.id);
                return (
                  <label
                    key={skill.id}
                    className={`flex items-start gap-2 px-2 py-1 rounded-lg border cursor-pointer transition-colors ${
                      selected
                        ? 'border-amber-300/60 bg-amber-400/10'
                        : 'border-canvas-border bg-canvas-surface/80 hover:border-amber-300/40'
                    }`}
                    title={skill.description ?? skill.name}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleContainerSkill(skill.id)}
                      className="mt-0.5 accent-amber-400 cursor-pointer"
                    />
                    <span className="min-w-0">
                      <span className="block text-[11px] text-canvas-text truncate">{skill.name}</span>
                      {skill.description && (
                        <span className="block text-[9px] text-canvas-muted truncate">{skill.description}</span>
                      )}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        )}

        {/* The agent pool lists its roster directly; context containers hold session nodes */}
        {isPool && (
          <div className="px-3 pb-2 flex flex-wrap gap-1.5 overflow-y-auto max-h-[calc(100%-2.5rem)]">
            {agents.length === 0 ? (
              <button
                onClick={(e) => { e.stopPropagation(); setShowTabSettings(true); }}
                className="text-[11px] text-canvas-muted italic hover:text-canvas-text"
              >
                No agents added — open Project settings
              </button>
            ) : agents.map((agent) => (
              <div
                key={agent.id}
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-canvas-border bg-canvas-surface h-fit"
                title={agent.description ?? agent.name}
              >
                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: agent.color }} />
                <span className="text-[11px] text-canvas-text">{agent.name}</span>
                {agent.is_merged === 1 && (
                  <span className="text-[9px] px-1 rounded bg-canvas-accent/20 text-canvas-accent">
                    merged
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

export default memo(ContainerNode);
