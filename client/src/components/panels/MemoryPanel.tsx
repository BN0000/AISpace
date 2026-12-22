import React, { useEffect, useState } from 'react';
import { useStore } from '../../lib/state/store';
import { setMemoryEntry, deleteMemoryEntry } from '../../lib/api/api';
import { Plus, Trash2, Brain } from 'lucide-react';
import IconButton from '../common/IconButton';
import RightPanelFrame from './RightPanelFrame';
import { requestMemoryRefresh } from '../../hooks/useWebSocket';
import { canWriteContainerMemory, getScopedContainer } from '../../lib/graph/memoryScope';

/**
 * The shared scratchpad for a context container. Unlike linked history, which
 * is read-only, every member session can write here — so this panel shows who
 * last wrote each key.
 */
export default function MemoryPanel() {
  const { activeContainerId, activeTabId, setActiveContainer, containers, sessions, memory,
    realtimeEpoch } =
    useStore();
  const container = getScopedContainer(containers, activeContainerId, activeTabId);

  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');

  useEffect(() => {
    if (!activeContainerId || container) return;
    setActiveContainer(null);
  }, [activeContainerId, container, setActiveContainer]);

  useEffect(() => {
    if (!container) return;
    requestMemoryRefresh(container.id);
  }, [container?.id, realtimeEpoch]);

  if (!container) return null;
  const entries = memory[container.id] ?? [];

  const authorName = (sessionId: string | null) => {
    if (!sessionId) return 'you';
    return sessions.find((s) => s.id === sessionId)?.name ?? 'a session';
  };

  const handleAdd = async () => {
    const key = newKey.trim();
    if (!key) return;
    const state = useStore.getState();
    if (!canWriteContainerMemory(
      state.containers,
      state.activeContainerId,
      state.activeTabId,
      container.id
    )) return;
    await setMemoryEntry(container.id, key, newValue);
    const latest = useStore.getState();
    if (canWriteContainerMemory(
      latest.containers,
      latest.activeContainerId,
      latest.activeTabId,
      container.id
    )) requestMemoryRefresh(container.id);
    setNewKey('');
    setNewValue('');
  };

  const handleDelete = async (key: string) => {
    const state = useStore.getState();
    if (!canWriteContainerMemory(
      state.containers,
      state.activeContainerId,
      state.activeTabId,
      container.id
    )) return;
    await deleteMemoryEntry(container.id, key);
    const latest = useStore.getState();
    if (canWriteContainerMemory(
      latest.containers,
      latest.activeContainerId,
      latest.activeTabId,
      container.id
    )) requestMemoryRefresh(container.id);
  };

  const footer = (
    <div className="px-4 py-3 border-t border-canvas-border space-y-2">
      <input
        value={newKey}
        onChange={(e) => setNewKey(e.target.value)}
        placeholder="key"
        className="w-full px-2 py-1.5 text-xs rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent"
      />
      <textarea
        value={newValue}
        onChange={(e) => setNewValue(e.target.value)}
        placeholder="value"
        rows={3}
        className="w-full px-2 py-1.5 text-xs rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent resize-none"
      />
      <IconButton
        onClick={handleAdd}
        disabled={!newKey.trim()}
        className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-canvas-accent text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90 transition-opacity"
        tooltip="Save this entry to the container's shared memory"
      >
        <Plus size={12} />
        Save entry
      </IconButton>
    </div>
  );

  return (
    <RightPanelFrame
      panel="memory"
      title="Shared Memory"
      subtitle={container.name}
      icon={<Brain size={15} style={{ color: container.color }} />}
      onClose={() => setActiveContainer(null)}
      footer={footer}
    >
      <div className="px-4 py-2 border-b border-canvas-border">
        <p className="text-[11px] text-canvas-muted leading-snug">
          Every session in this container can read and write these entries. Linked
          history is read-only; this is the shared scratchpad.
        </p>
      </div>

      <div className="px-4 py-3 space-y-2">
        {entries.length === 0 ? (
          <p className="text-xs text-canvas-muted italic">Nothing shared yet</p>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-2"
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-canvas-accent truncate">
                  {entry.key}
                </span>
                <div className="flex-1" />
                <IconButton
                  onClick={() => handleDelete(entry.key)}
                  className="p-0.5 rounded text-canvas-muted hover:text-red-400"
                  tooltip={`Delete ${entry.key}`}
                >
                  <Trash2 size={11} />
                </IconButton>
              </div>
              <p className="text-[11px] text-canvas-text mt-1 whitespace-pre-wrap break-words">
                {entry.value}
              </p>
              <p className="text-[10px] text-canvas-muted mt-1">
                by {authorName(entry.author_session_id)} ·{' '}
                {new Date(entry.updated_at.replace(' ', 'T') + 'Z').toLocaleString()}
              </p>
            </div>
          ))
        )}
      </div>
    </RightPanelFrame>
  );
}
