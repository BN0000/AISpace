import { useState } from 'react';
import { ChevronsLeftRight } from 'lucide-react';
import { readUiPreference, writeUiPreference } from '../../lib/state/uiPersistence';

const WIDE_KEY = 'ai-space.markdown.wide';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** Formatted Markdown fills the available width unless the reader picks the narrow reading column. */
export function useMarkdownWide(): [boolean, (wide: boolean) => void] {
  const [wide, setWide] = useState(() => readUiPreference(WIDE_KEY, true, isBoolean));
  return [wide, (value) => { setWide(value); writeUiPreference(WIDE_KEY, value); }];
}

export const markdownWidthClass = (wide: boolean) => (wide ? 'max-w-none' : 'max-w-3xl');

export function MarkdownWidthToggle({ wide, onChange, className = '' }: {
  wide: boolean;
  onChange: (wide: boolean) => void;
  className?: string;
}) {
  return <button type="button" aria-pressed={wide} data-testid="markdown-wide"
    title={wide ? 'Showing the full width. Click for a narrow reading column.' : 'Use the full width of the window'}
    onClick={() => onChange(!wide)}
    className={`inline-flex items-center gap-1.5 rounded-md border border-canvas-border px-2.5 py-1.5 text-xs ${wide ? 'bg-canvas-accent/25 text-canvas-text' : 'text-canvas-muted hover:bg-canvas-border'} ${className}`}>
    <ChevronsLeftRight size={13} /> Wide
  </button>;
}
