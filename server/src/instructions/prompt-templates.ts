import { randomUUID } from 'crypto';
import { Router } from 'express';
import { getDb } from '../db/db';

/**
 * Prompt templates: saved prompts the user can drop into any prompt box.
 * A template may hold blanks like {{repo}}; the UI asks for them on use.
 */

export const MAX_TEMPLATE_NAME = 80;
export const MAX_TEMPLATE_BODY = 20_000;

export interface PromptTemplate {
  id: string;
  name: string;
  body: string;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface PromptTemplateRow {
  id: string;
  name: string;
  body: string;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export class PromptTemplateError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function toTemplate(row: PromptTemplateRow): PromptTemplate {
  return {
    id: row.id,
    name: row.name,
    body: row.body,
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') throw new PromptTemplateError('Give the template a name.');
  const name = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw new PromptTemplateError('Give the template a name.');
  if (name.length > MAX_TEMPLATE_NAME) throw new PromptTemplateError(`Keep the name under ${MAX_TEMPLATE_NAME} characters.`);
  return name;
}

function cleanBody(value: unknown): string {
  if (typeof value !== 'string') throw new PromptTemplateError('The template needs some text.');
  // Keep tabs and new lines; drop other control characters so they never reach a terminal.
  const body = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  if (!body.trim()) throw new PromptTemplateError('The template needs some text.');
  if (body.length > MAX_TEMPLATE_BODY) throw new PromptTemplateError(`Keep the template under ${MAX_TEMPLATE_BODY} characters.`);
  return body;
}

function requireRow(id: string): PromptTemplateRow {
  const row = getDb().prepare('SELECT * FROM prompt_templates WHERE id = ?').get(id) as PromptTemplateRow | undefined;
  if (!row) throw new PromptTemplateError('Template not found.', 404);
  return row;
}

function assertNameFree(name: string, exceptId?: string): void {
  const clash = getDb().prepare('SELECT id FROM prompt_templates WHERE name = ? COLLATE NOCASE AND id != ?')
    .get(name, exceptId ?? '') as { id: string } | undefined;
  if (clash) throw new PromptTemplateError(`A template named "${name}" already exists.`, 409);
}

/** Most used first, then most recently used, then by name. */
export function listPromptTemplates(): PromptTemplate[] {
  return (getDb().prepare(`
    SELECT * FROM prompt_templates
    ORDER BY use_count DESC, last_used_at IS NULL, last_used_at DESC, name COLLATE NOCASE
  `).all() as PromptTemplateRow[]).map(toTemplate);
}

export function createPromptTemplate(input: { name?: unknown; body?: unknown }): PromptTemplate {
  const name = cleanName(input?.name);
  const body = cleanBody(input?.body);
  assertNameFree(name);
  const now = new Date().toISOString();
  const id = randomUUID();
  getDb().prepare(`
    INSERT INTO prompt_templates (id, name, body, use_count, last_used_at, created_at, updated_at)
    VALUES (?, ?, ?, 0, NULL, ?, ?)
  `).run(id, name, body, now, now);
  return toTemplate(requireRow(id));
}

export function updatePromptTemplate(id: string, input: { name?: unknown; body?: unknown }): PromptTemplate {
  const row = requireRow(id);
  const name = input?.name === undefined ? row.name : cleanName(input.name);
  const body = input?.body === undefined ? row.body : cleanBody(input.body);
  if (name !== row.name) assertNameFree(name, id);
  getDb().prepare('UPDATE prompt_templates SET name = ?, body = ?, updated_at = ? WHERE id = ?')
    .run(name, body, new Date().toISOString(), id);
  return toTemplate(requireRow(id));
}

export function deletePromptTemplate(id: string): void {
  requireRow(id);
  getDb().prepare('DELETE FROM prompt_templates WHERE id = ?').run(id);
}

/** Count a use so the templates the user reaches for most come first. */
export function markPromptTemplateUsed(id: string): PromptTemplate {
  requireRow(id);
  getDb().prepare('UPDATE prompt_templates SET use_count = use_count + 1, last_used_at = ? WHERE id = ?')
    .run(new Date().toISOString(), id);
  return toTemplate(requireRow(id));
}

function handler(fn: (req: any, res: any) => void) {
  return (req: any, res: any, next: any) => {
    try { fn(req, res); }
    catch (error) {
      if (error instanceof PromptTemplateError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

export function promptTemplatesRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.get('/', handler((_req, res) => res.json({ templates: listPromptTemplates() })));
  router.post('/', handler((req, res) => res.status(201).json(createPromptTemplate(req.body ?? {}))));
  router.patch('/:id', handler((req, res) => res.json(updatePromptTemplate(String(req.params.id), req.body ?? {}))));
  router.delete('/:id', handler((req, res) => { deletePromptTemplate(String(req.params.id)); res.status(204).end(); }));
  router.post('/:id/use', handler((req, res) => res.json(markPromptTemplateUsed(String(req.params.id)))));
  return router;
}
