import React, { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { matchesMedia, TOUCH_QUERY } from '../../lib/state/responsive';

interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tooltip: string;
}

interface TooltipPosition {
  left: number;
  top: number;
  above: boolean;
}

export default function IconButton({
  tooltip,
  children,
  onBlur,
  onFocus,
  onMouseEnter,
  onMouseLeave,
  'aria-label': ariaLabel,
  ...props
}: IconButtonProps) {
  const tooltipId = useId();
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  const showTooltip = (element: HTMLButtonElement) => {
    // A tap would leave the tooltip stuck over the screen; touch users get the accessible name instead.
    if (matchesMedia(TOUCH_QUERY)) return;
    const rect = element.getBoundingClientRect();
    const tooltipHalfWidth = 120;
    setPosition({
      left: Math.min(
        window.innerWidth - tooltipHalfWidth - 8,
        Math.max(tooltipHalfWidth + 8, rect.left + rect.width / 2)
      ),
      top: rect.top > 48 ? rect.top - 6 : rect.bottom + 6,
      above: rect.top > 48,
    });
  };

  return (
    <>
      <button
        {...props}
        aria-label={ariaLabel ?? tooltip}
        aria-describedby={position ? tooltipId : undefined}
        onMouseEnter={(event) => {
          showTooltip(event.currentTarget);
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          setPosition(null);
          onMouseLeave?.(event);
        }}
        onFocus={(event) => {
          showTooltip(event.currentTarget);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setPosition(null);
          onBlur?.(event);
        }}
      >
        {children}
      </button>
      {position && createPortal(
        <span
          id={tooltipId}
          role="tooltip"
          className="pointer-events-none fixed z-[100] max-w-60 rounded-md border border-canvas-border bg-canvas-bg px-2 py-1 text-center text-[10px] leading-tight text-canvas-text shadow-lg"
          style={{
            left: position.left,
            top: position.top,
            transform: position.above ? 'translate(-50%, -100%)' : 'translateX(-50%)',
          }}
        >
          {tooltip}
        </span>,
        document.body
      )}
    </>
  );
}
