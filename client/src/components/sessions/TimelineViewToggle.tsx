import React from 'react';
import { Activity, Layers, Radio } from 'lucide-react';
import type { TimelineView } from '../../lib/sessions/sessionActivity';

export default function TimelineViewToggle({
  value,
  onChange,
}: {
  value: TimelineView;
  onChange: (value: TimelineView) => void;
}) {
  return (
    <div role="group" aria-label="Context timeline view" className="flex gap-1 rounded-lg bg-canvas-bg p-1">
      {([
        { value: 'blocks', label: 'Blocks', icon: Layers },
        { value: 'live', label: 'Live', icon: Radio },
        { value: 'activity', label: 'Activity', icon: Activity },
      ] as const).map((view) => (
        <button
          key={view.value}
          type="button"
          aria-pressed={value === view.value}
          aria-controls={`context-timeline-${view.value}`}
          onClick={() => onChange(view.value)}
          className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-canvas-accent ${
            value === view.value
              ? 'bg-canvas-accent/20 text-canvas-accent'
              : 'text-canvas-muted hover:bg-canvas-border hover:text-canvas-text'
          }`}
        >
          <view.icon size={14} aria-hidden="true" />
          {view.label}
        </button>
      ))}
    </div>
  );
}
