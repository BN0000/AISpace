/**
 * Screen sizes AI Space designs for (Tailwind's defaults):
 * phone < 640 (sm) · small tablet < 768 (md) · tablet < 1024 (lg) · laptop < 1536 (2xl) · wide.
 */
export const PHONE_QUERY = '(max-width: 767px)';
export const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

export function matchesMedia(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/** Large dialogs fill the screen on phones instead of floating with margins. */
export const PHONE_SHEET_BACKDROP = 'max-sm:!p-0 max-sm:!items-stretch';
export const PHONE_SHEET_PANEL =
  'max-sm:!h-[100dvh] max-sm:!max-h-none max-sm:!w-full max-sm:!max-w-none max-sm:!rounded-none max-sm:!border-0';
