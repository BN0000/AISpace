import React from 'react';
import { ScrollText } from 'lucide-react';
import { useStore } from '../../lib/state/store';

/** Opens the space log; it sits above the captain in the map's corner. */
export default function SpaceLogButton() {
  const open = useStore((s) => s.activeRightPanel === 'space-log');
  const openSpaceLog = useStore((s) => s.openSpaceLog);
  return (
    <button
      type="button"
      aria-label="Space log"
      aria-pressed={open}
      title="Space log: who changed what, what ran and what failed"
      onClick={() => (open ? useStore.setState({ activeRightPanel: null, spaceLogNodeId: null }) : openSpaceLog())}
      className={`pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border bg-canvas-surface/95 shadow-lg backdrop-blur-sm transition ${open
        ? 'border-canvas-accent text-canvas-accent'
        : 'border-canvas-border text-canvas-muted hover:border-canvas-accent hover:text-canvas-text'}`}
    >
      <ScrollText size={18} />
    </button>
  );
}
