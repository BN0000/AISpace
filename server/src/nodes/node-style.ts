/** Card size and background color a user picks for a node on the map. Null means the default. */
export const CARD_SIZES = ['small', 'medium', 'large'] as const;
export const CARD_COLORS = ['blue', 'green', 'amber', 'rose'] as const;

export type CardSize = typeof CARD_SIZES[number];
export type CardColor = typeof CARD_COLORS[number];

/** The stored value for a card size or color, or an error message. Medium is the default, so it is stored as null. */
export function cardStyleValue(field: 'card_size' | 'card_color', value: unknown): { value: string | null } | { error: string } {
  if (value === null || value === '') return { value: null };
  const allowed: readonly string[] = field === 'card_size' ? CARD_SIZES : CARD_COLORS;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    return { error: `${field} must be one of: ${allowed.join(', ')} (or null for the default).` };
  }
  return { value: field === 'card_size' && value === 'medium' ? null : value };
}
