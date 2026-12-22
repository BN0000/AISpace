import type { InstructionSource, LinkedContextItem } from '../../types';

export function instructionSourceStatus(source: InstructionSource): {
  label: string;
  detail: string;
  tone: 'complete' | 'truncated' | 'unavailable';
} {
  if (source.truncated) {
    return {
      label: 'Preview truncated',
      detail: source.truncation_reason || 'Only part of this source is shown in Session Context.',
      tone: 'truncated',
    };
  }
  if (!source.can_open) {
    return {
      label: 'Imported preview',
      detail: 'This source is not available as a local file.',
      tone: 'unavailable',
    };
  }
  return {
    label: 'Complete',
    detail: source.total_characters === null
      ? 'AI Space did not truncate this local source.'
      : `AI Space did not truncate this ${source.total_characters.toLocaleString()}-character source.`,
    tone: 'complete',
  };
}

export function linkedContextNotice(item: LinkedContextItem): string | null {
  if (item.truncation_reason) return item.truncation_reason;
  if (item.truncated) return 'Only part of this linked context is included.';
  return null;
}
