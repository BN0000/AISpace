import { v4 as uuid } from 'uuid';
import { getDb } from '../db/db';

export const CUSTOM_COLOR = '#ffffff';
export const CUSTOM_NAME_LIMIT = 80;
export const CUSTOM_DEFINITION_LIMIT = 4000;
export type CustomDefinitionKind = 'relationship' | 'container';

export interface CustomDefinition {
  name: string;
  definition: string;
}

export interface CustomDefinitionTemplate extends CustomDefinition {
  id: string;
  kind: CustomDefinitionKind;
  created_at: string;
}

export class CustomDefinitionError extends Error {
  constructor(message: string, public readonly status: 400 | 409 = 400) {
    super(message);
    this.name = 'CustomDefinitionError';
  }
}

export function validateCustomDefinition(value: unknown): CustomDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CustomDefinitionError('A custom name and definition are required.');
  }
  const input = value as Record<string, unknown>;
  if (typeof input.name !== 'string' || !input.name.trim() ||
      input.name.trim().length > CUSTOM_NAME_LIMIT || /[\r\n]/.test(input.name)) {
    throw new CustomDefinitionError(`Name must be a single line of 1-${CUSTOM_NAME_LIMIT} characters.`);
  }
  if (typeof input.definition !== 'string' || !input.definition.trim() ||
      input.definition.trim().length > CUSTOM_DEFINITION_LIMIT) {
    throw new CustomDefinitionError(`Definition must contain 1-${CUSTOM_DEFINITION_LIMIT} characters.`);
  }
  return { name: input.name.trim(), definition: input.definition.trim() };
}

export function getCustomDefinitionTemplates(): CustomDefinitionTemplate[] {
  return getDb().prepare(
    'SELECT * FROM custom_definitions ORDER BY name COLLATE NOCASE, kind, id'
  ).all() as CustomDefinitionTemplate[];
}

export function saveCustomDefinitionTemplate(kind: unknown, value: unknown) {
  if (kind !== 'relationship' && kind !== 'container') {
    throw new CustomDefinitionError("kind must be 'relationship' or 'container'.");
  }
  const definition = validateCustomDefinition(value);
  const db = getDb();
  const existing = db.prepare(
    'SELECT * FROM custom_definitions WHERE kind = ? AND name = ? COLLATE NOCASE'
  ).get(kind, definition.name) as CustomDefinitionTemplate | undefined;
  if (existing) {
    if (existing.definition !== definition.definition) {
      throw new CustomDefinitionError('A saved template already uses this name. Choose another name to save a different definition.', 409);
    }
    return { template: existing, created: false };
  }
  const id = uuid();
  db.prepare(
    'INSERT INTO custom_definitions (id, kind, name, definition) VALUES (?, ?, ?, ?)'
  ).run(id, kind, definition.name, definition.definition);
  return {
    template: db.prepare('SELECT * FROM custom_definitions WHERE id = ?').get(id) as CustomDefinitionTemplate,
    created: true,
  };
}

export function deleteCustomDefinitionTemplate(id: string): boolean {
  return getDb().prepare('DELETE FROM custom_definitions WHERE id = ?').run(id).changes > 0;
}
