import React, { useState } from 'react';
import { PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { type RightPanelKind, useStore } from '../../lib/state/store';
import IconButton from '../common/IconButton';
import { readUiPreference, writeUiPreference } from '../../lib/state/uiPersistence';

const WIDTHS = { 'w-80': 320, 'w-96': 384, 'w-[390px]': 390 } as const;
export const MIN_PANEL_WIDTH = 320;
/** Space the map keeps beside a wide panel. */
const MAP_ROOM = 360;
const KEY_STEP = 24;
/** On phones and small tablets an open panel covers the map below the tabs instead of squeezing it. */
const PHONE_FULL = 'max-md:absolute max-md:inset-0 max-md:z-30 max-md:!w-full max-md:!max-w-none max-md:border-l-0';

/** Keep a dragged width between the minimum and what still leaves room for the map. */
export function clampPanelWidth(width: number, viewport: number): number {
  const max = Math.max(MIN_PANEL_WIDTH, Math.min(960, viewport - MAP_ROOM));
  return Math.round(Math.min(max, Math.max(MIN_PANEL_WIDTH, width)));
}

const widthKey = (panel: RightPanelKind) => `ai-space.panel-width.${panel}`;
const isWidth = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

interface RightPanelFrameProps {
  panel: RightPanelKind;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  widthClass?: keyof typeof WIDTHS;
  /** Let the user drag the left edge to change the width; it is remembered per panel. */
  resizable?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export default function RightPanelFrame({
  panel,
  title,
  subtitle,
  icon,
  widthClass = 'w-96',
  resizable = false,
  onClose,
  children,
  footer,
}: RightPanelFrameProps) {
  const collapsed = useStore((state) => !!state.collapsedRightPanels[panel]);
  const setCollapsed = useStore((state) => state.setRightPanelCollapsed);
  const defaultWidth = WIDTHS[widthClass];
  const [width, setWidth] = useState(() => (resizable ? readUiPreference<number | null>(widthKey(panel), null, isWidth) : null));
  const [dragging, setDragging] = useState(false);

  const commit = (next: number | null) => {
    setWidth(next);
    writeUiPreference(widthKey(panel), next);
  };
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = { x: event.clientX, width: (event.currentTarget.parentElement?.getBoundingClientRect().width ?? defaultWidth) };
    let latest = start.width;
    setDragging(true);
    const move = (moveEvent: PointerEvent) => {
      latest = clampPanelWidth(start.width - (moveEvent.clientX - start.x), window.innerWidth);
      setWidth(latest);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      setDragging(false);
      commit(latest);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };
  const resizeByKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowLeft' ? KEY_STEP : event.key === 'ArrowRight' ? -KEY_STEP : 0;
    if (!step) return;
    event.preventDefault();
    commit(clampPanelWidth((width ?? defaultWidth) + step, window.innerWidth));
  };

  if (collapsed) {
    return (
      <aside
        data-right-panel
        data-panel={panel}
        className="w-11 shrink-0 border-l border-canvas-border bg-canvas-surface shadow-2xl flex flex-col items-center py-3 gap-3"
        aria-label={`${title} (collapsed)`}
      >
        <IconButton
          onClick={() => setCollapsed(panel, false)}
          className="p-1.5 rounded-md text-canvas-muted hover:text-canvas-text hover:bg-canvas-border"
          tooltip={`Expand ${title.toLowerCase()}`}
        >
          <PanelRightOpen size={16} />
        </IconButton>
        {icon && <div className="text-canvas-muted" aria-hidden="true">{icon}</div>}
        <span className="text-[10px] text-canvas-muted [writing-mode:vertical-rl] rotate-180">
          {title}
        </span>
        <IconButton
          onClick={onClose}
          className="mt-auto p-1.5 rounded-md text-canvas-muted hover:text-canvas-text hover:bg-canvas-border"
          tooltip={`Close ${title.toLowerCase()}`}
        >
          <X size={15} />
        </IconButton>
      </aside>
    );
  }

  return (
    <aside
      data-right-panel
      data-panel={panel}
      className={`${width === null ? widthClass : ''} ${PHONE_FULL} relative shrink-0 bg-canvas-surface border-l border-canvas-border shadow-2xl flex flex-col${dragging ? ' select-none' : ''}`}
      style={width === null ? undefined : { width, maxWidth: `max(${MIN_PANEL_WIDTH}px, calc(100vw - ${MAP_ROOM}px))` }}
      aria-label={title}
    >
      {resizable && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${title.toLowerCase()} panel`}
          aria-valuemin={MIN_PANEL_WIDTH}
          aria-valuenow={width ?? defaultWidth}
          tabIndex={0}
          title="Drag to resize · double-click to reset"
          data-panel-resize
          onPointerDown={startResize}
          onDoubleClick={() => commit(null)}
          onKeyDown={resizeByKey}
          className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none outline-none group max-md:hidden"
        >
          <div className={`mx-auto h-full w-0.5 transition-colors ${dragging ? 'bg-canvas-accent' : 'bg-transparent group-hover:bg-canvas-accent/60 group-focus-visible:bg-canvas-accent'}`} />
        </div>
      )}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-canvas-border shrink-0">
        {icon}
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-canvas-text truncate">{title}</h2>
          {subtitle && <p className="text-xs text-canvas-muted mt-0.5 truncate">{subtitle}</p>}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <IconButton
            onClick={() => setCollapsed(panel, true)}
            className="p-1 rounded hover:bg-canvas-border text-canvas-muted hover:text-canvas-text"
            tooltip={`Collapse ${title.toLowerCase()}`}
          >
            <PanelRightClose size={16} />
          </IconButton>
          <IconButton
            onClick={onClose}
            className="p-1 rounded hover:bg-canvas-border text-canvas-muted hover:text-canvas-text"
            tooltip={`Close ${title.toLowerCase()}`}
          >
            <X size={16} />
          </IconButton>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">{children}</div>
      {footer && <div className="shrink-0">{footer}</div>}
    </aside>
  );
}
