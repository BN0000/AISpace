export interface PromptTemplate {
  id: string;
  name: string;
  body: string;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Blanks AI Space fills on its own. The user can still change them. */
export const AUTO_BLANKS: Record<string, (now: Date) => string> = {
  date: (now) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
};

const BLANK = /\{\{\s*([A-Za-z][\w .-]{0,39}?)\s*\}\}/g;

/** The blanks in a template, like {{repo}}, in the order they first appear. */
export function templateBlanks(body: string): string[] {
  const seen = new Set<string>();
  for (const match of body.matchAll(BLANK)) seen.add(match[1]);
  return [...seen];
}

/** Starting values for the blanks: automatic ones filled, the rest empty. */
export function initialBlankValues(blanks: string[], now = new Date()): Record<string, string> {
  return Object.fromEntries(blanks.map((name) => [name, AUTO_BLANKS[name.toLowerCase()]?.(now) ?? '']));
}

/** Put the values into the template. Blanks left empty stay as {{name}}. */
export function fillTemplate(body: string, values: Record<string, string>): string {
  return body.replace(BLANK, (whole, name: string) => (values[name]?.trim() ? values[name] : whole));
}

export type InsertMode = 'replace' | 'append';

/** The prompt box text after using a template. */
export function insertTemplate(current: string, text: string, mode: InsertMode): string {
  if (mode === 'replace' || !current.trim()) return text;
  return `${current.replace(/\s+$/, '')}\n\n${text}`;
}

export function matchesTemplate(template: PromptTemplate, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || template.name.toLowerCase().includes(q) || template.body.toLowerCase().includes(q);
}
