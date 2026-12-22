import { getDb } from '../db/db';

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  color: string;
  persona: string | null;
  focus: string | null;
  style: string | null;
  is_merged: number;
  is_builtin: number;
  source_agent_ids: string | null;
}

export interface AgentFields {
  name: string;
  description?: string | null;
  color?: string | null;
  persona?: string | null;
  focus?: string | null;
  style?: string | null;
}

export interface AgentWithSources extends Agent {
  sources: { id: string; name: string; color: string }[];
}

export function getAllAgents(): AgentWithSources[] {
  const db = getDb();
  const agents = db
    .prepare('SELECT * FROM agents ORDER BY is_builtin DESC, is_merged, name')
    .all() as Agent[];
  return agents.map(withSources);
}

export function getAgent(id: string): AgentWithSources | null {
  const db = getDb();
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Agent | undefined;
  return agent ? withSources(agent) : null;
}

function withSources(agent: Agent): AgentWithSources {
  const db = getDb();
  let ids: string[] = [];
  if (agent.source_agent_ids) {
    try {
      ids = JSON.parse(agent.source_agent_ids);
    } catch {
      ids = [];
    }
  }

  const sources = ids
    .map(
      (id) =>
        db.prepare('SELECT id, name, color FROM agents WHERE id = ?').get(id) as
          | { id: string; name: string; color: string }
          | undefined
    )
    .filter((s): s is { id: string; name: string; color: string } => !!s);

  return { ...agent, sources };
}

/** Create a custom agent. Its persona defaults to a stub built from the name. */
export function createAgent(fields: AgentFields): AgentWithSources {
  const db = getDb();
  const id = uniqueAgentId(fields.name);

  db.prepare(
    `INSERT INTO agents (id, name, description, color, persona, focus, style)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    fields.name.trim(),
    fields.description ?? null,
    fields.color || '#6366f1',
    fields.persona || `You are a ${fields.name.trim()} agent.`,
    fields.focus ?? null,
    fields.style ?? null
  );

  return getAgent(id)!;
}

/**
 * Edit an agent's identity or instructions.
 *
 * Built-ins are editable — tuning the shipped Coder persona is legitimate — but
 * they cannot be deleted, so the roster always keeps a baseline. Renaming
 * changes the slug used for both the .agent.md filename and the --agent flag;
 * those derive from the same helper, so they stay in step.
 */
export function updateAgent(
  id: string,
  updates: Partial<AgentFields>
): AgentWithSources | null {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM agents WHERE id = ?').get(id)) return null;

  const columns: string[] = [];
  const values: unknown[] = [];

  for (const key of ['name', 'description', 'color', 'persona', 'focus', 'style'] as const) {
    const value = updates[key];
    if (value === undefined) continue;
    columns.push(`${key} = ?`);
    values.push(typeof value === 'string' ? value.trim() || null : value);
  }

  if (columns.length === 0) return getAgent(id);

  values.push(id);
  db.prepare(`UPDATE agents SET ${columns.join(', ')} WHERE id = ?`).run(...values);
  return getAgent(id);
}

/** Sessions currently assigned this agent, so their instructions can be rewritten. */
export function getSessionIdsUsingAgent(agentId: string): string[] {
  const db = getDb();
  return (
    db
      .prepare('SELECT session_id FROM session_agents WHERE agent_id = ?')
      .all(agentId) as { session_id: string }[]
  ).map((r) => r.session_id);
}

/** Built-in agents are permanent; custom and merged ones can be removed. */
export function deleteAgent(id: string): 'deleted' | 'not_found' | 'builtin' {
  const db = getDb();
  const agent = db.prepare('SELECT is_builtin FROM agents WHERE id = ?').get(id) as
    | { is_builtin: number }
    | undefined;
  if (!agent) return 'not_found';
  if (agent.is_builtin) return 'builtin';
  db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  return 'deleted';
}

// --- Merging ---

export type MergeError =
  | { error: 'too_few'; detail: string }
  | { error: 'unknown_agent'; detail: string };

export function isMergeError(value: unknown): value is MergeError {
  return typeof value === 'object' && value !== null && 'error' in value;
}

/** The slug Copilot's --agent flag expects. */
export function agentSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'agent'
  );
}

function uniqueAgentId(name: string): string {
  const db = getDb();
  const base = `agent-${agentSlug(name)}`;
  let candidate = base;
  let n = 2;
  while (db.prepare('SELECT 1 FROM agents WHERE id = ?').get(candidate)) {
    candidate = `${base}-${n++}`;
  }
  return candidate;
}

/** Average the source colours so a merged agent reads as a blend of its parts. */
export function blendColors(colors: string[]): string {
  const parsed = colors
    .map((c) => /^#?([0-9a-f]{6})$/i.exec(c.trim())?.[1])
    .filter((c): c is string => !!c)
    .map((c) => [
      parseInt(c.slice(0, 2), 16),
      parseInt(c.slice(2, 4), 16),
      parseInt(c.slice(4, 6), 16),
    ]);

  if (parsed.length === 0) return '#6366f1';

  const avg = [0, 1, 2].map((i) =>
    Math.round(parsed.reduce((sum, rgb) => sum + rgb[i], 0) / parsed.length)
  );
  return '#' + avg.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Fall back to the description, then a stub, when a source has no persona. */
function personaOf(agent: Agent): string {
  return agent.persona || agent.description || `You are a ${agent.name} agent.`;
}

/**
 * Merge two or more agents into a single composite agent.
 *
 * The result is an ordinary roster entry: it can be assigned to a session and
 * launched with `copilot --agent <slug>` exactly like a built-in. Source text is
 * copied rather than referenced, so merging an already-merged agent flattens
 * naturally and deleting a source later never guts the composite.
 */
export function mergeAgents(agentIds: string[], name?: string): AgentWithSources | MergeError {
  const db = getDb();

  const unique = [...new Set(agentIds.map((id) => String(id).trim()).filter(Boolean))];
  if (unique.length < 2) {
    return { error: 'too_few', detail: 'Merging requires at least two distinct agents.' };
  }

  const sources: Agent[] = [];
  for (const id of unique) {
    const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Agent | undefined;
    if (!agent) return { error: 'unknown_agent', detail: `No agent with id ${id}` };
    sources.push(agent);
  }

  const mergedName = (name?.trim() || sources.map((s) => s.name).join(' + ')).slice(0, 80);

  const persona =
    `You are a combined ${sources.map((s) => s.name).join(' and ')} agent. ` +
    'You hold all of these roles at once and apply whichever the task calls for.';

  const focus = sources.map((s) => `- **${s.name}**: ${s.focus || personaOf(s)}`).join('\n');

  const style = sources
    .map((s) => `- **${s.name}**: ${s.style || 'No specific working style.'}`)
    .join('\n');

  const id = uniqueAgentId(mergedName);

  db.prepare(
    `INSERT INTO agents (id, name, description, color, persona, focus, style, is_merged, source_agent_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    id,
    mergedName,
    `Merged from ${sources.map((s) => s.name).join(', ')}`,
    blendColors(sources.map((s) => s.color)),
    persona,
    focus,
    style,
    JSON.stringify(unique)
  );

  return getAgent(id)!;
}
