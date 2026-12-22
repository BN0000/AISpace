const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const exact = new Intl.NumberFormat('en-US');

/** 176,690,000 → "176.7M"; small numbers stay exact. */
export function compactNumber(value: number): string {
  return value < 10_000 ? exact.format(value) : compact.format(value);
}

export function exactNumber(value: number): string {
  return exact.format(value);
}

/** AI credits with sensible precision: 0.42, 12.3, 9,165. */
export function formatCredits(value: number): string {
  const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(value);
}

/** Share of the total as a whole percent, "<1%" for tiny non-zero parts. */
export function share(part: number, total: number): string {
  if (total <= 0 || part <= 0) return '0%';
  const percent = (part / total) * 100;
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`;
}
