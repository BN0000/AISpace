import React, { useEffect, useId, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface ToolbarMenuItem {
  key: string;
  label: string;
  icon: LucideIcon;
  hint?: string;
  badge?: number;
  badgeClass?: string;
  active?: boolean;
  onSelect: () => void;
}

export interface ToolbarMenuGroup {
  title?: string;
  items: ToolbarMenuItem[];
}

interface ToolbarMenuProps {
  label: string;
  button: React.ReactNode;
  buttonClassName: string;
  groups: ToolbarMenuGroup[];
  /** Phones get a full-width sheet under the toolbar; wider screens a dropdown. */
  align?: 'left' | 'right';
}

/** A toolbar button that opens a list of actions; closes on choice, Escape or a click outside. */
export default function ToolbarMenu({ label, button, buttonClassName, groups, align = 'right' }: ToolbarMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((shown) => !shown)}
        className={buttonClassName}
      >
        {button}
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          data-toolbar-menu=""
          className={`absolute top-full z-[60] mt-2 max-h-[calc(100dvh-4rem)] w-64 overflow-y-auto rounded-xl border border-canvas-border bg-canvas-surface p-1.5 shadow-2xl max-sm:fixed max-sm:inset-x-2 max-sm:top-12 max-sm:w-auto ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {groups.map((group, index) => (
            <div key={group.title ?? index} role="group" aria-label={group.title} className={index > 0 ? 'mt-1 border-t border-canvas-border pt-1' : ''}>
              {group.title && (
                <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">{group.title}</div>
              )}
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    title={item.hint}
                    onClick={() => {
                      setOpen(false);
                      item.onSelect();
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors max-sm:py-2.5 max-sm:text-sm ${
                      item.active ? 'bg-canvas-accent/15 text-canvas-text' : 'text-canvas-muted hover:bg-canvas-border/60 hover:text-canvas-text'
                    }`}
                  >
                    <Icon size={15} className="shrink-0" />
                    <span className="flex-1 truncate">{item.label}</span>
                    {!!item.badge && (
                      <span className={`min-w-[18px] rounded-full px-1.5 text-center text-[10px] font-semibold leading-[18px] ${item.badgeClass ?? 'bg-canvas-accent text-white'}`}>
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
