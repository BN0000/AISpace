import { getDb } from '../db/db';
import { getSkillsForSession, skillSlug } from './skills';
import { getSkillsForContainerSession } from '../relationships/containers';
import { getPluginLibrary, getSessionPlugins } from './plugins';
import { BUILT_IN_SKILLS, type WorkspaceTeam } from '../nodes/sessions/session-workspace';

/**
 * Which skills one session gets, and the user's per-session on/off switches.
 *
 * Built-in AI Space skills and project skills can be turned off per session.
 * Plugin skills come with their plugin, so they go away by detaching it.
 */

export type SessionSkillSource = 'built-in' | 'project' | 'container' | 'plugin';

export interface SessionSkill {
  name: string;
  description: string | null;
  source: SessionSkillSource;
  enabled: boolean;
  /** Plugin skills can't be switched one by one. */
  switchable: boolean;
  plugin?: string;
}

export function getDisabledSkills(sessionId: string): string[] {
  return (getDb()
    .prepare('SELECT skill_name FROM session_disabled_skills WHERE session_id = ? ORDER BY skill_name')
    .all(sessionId) as { skill_name: string }[]).map((row) => row.skill_name);
}

export function setSessionSkillEnabled(sessionId: string, name: string, enabled: boolean): void {
  const db = getDb();
  if (enabled) {
    db.prepare('DELETE FROM session_disabled_skills WHERE session_id = ? AND skill_name = ?').run(sessionId, name);
  } else {
    db.prepare('INSERT OR IGNORE INTO session_disabled_skills (session_id, skill_name) VALUES (?, ?)').run(sessionId, name);
  }
}

/** Open agent teams this session is on, with its own role, for the team skill. */
export function teamsForWorkspace(sessionId: string): WorkspaceTeam[] {
  const rows = getDb().prepare(`
    SELECT h.id, h.name, h.goal, h.lead_session_id, h.require_plan, h.check_command,
           m.role, m.instructions, lead.name AS lead_name
    FROM hub_members m
    JOIN message_hubs h ON h.id = m.hub_id
    LEFT JOIN sessions lead ON lead.id = h.lead_session_id
    WHERE m.session_id = ? AND h.is_team = 1 AND h.status != 'closed' AND m.state != 'stopped'
    ORDER BY h.created_at
  `).all(sessionId) as Array<{
    id: string; name: string; goal: string; lead_session_id: string | null; require_plan: number;
    check_command: string | null; role: string; instructions: string; lead_name: string | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    goal: row.goal,
    isLead: row.lead_session_id === sessionId,
    leadName: row.lead_name,
    role: row.role,
    instructions: row.instructions,
    requirePlan: row.require_plan === 1,
    checkCommand: row.check_command,
  }));
}

/** Every session's team setup in one pass, so a change can be spotted cheaply. */
export function teamSignatures(): Map<string, string> {
  const rows = getDb().prepare(`
    SELECT m.session_id, h.id, h.name, h.goal, h.lead_session_id, h.require_plan, h.check_command, m.role, m.instructions
    FROM hub_members m JOIN message_hubs h ON h.id = m.hub_id
    WHERE h.is_team = 1 AND h.status != 'closed' AND m.state != 'stopped'
    ORDER BY m.session_id, h.created_at
  `).all() as Array<Record<string, unknown> & { session_id: string }>;
  const signatures = new Map<string, string>();
  for (const row of rows) {
    signatures.set(row.session_id, (signatures.get(row.session_id) ?? '') + JSON.stringify(row));
  }
  return signatures;
}

/** Built-in skills that apply to this session, before its on/off switches. */
export function applicableBuiltInSkills(sessionId: string) {
  const onTeam = teamsForWorkspace(sessionId).length > 0;
  const captain = Boolean(getDb().prepare('SELECT 1 FROM tab_captains WHERE session_id = ?').get(sessionId));
  return BUILT_IN_SKILLS
    .filter((skill) => !('teamOnly' in skill && skill.teamOnly) || onTeam)
    .filter((skill) => !('captainOnly' in skill && skill.captainOnly) || captain);
}

/** Built-in skills this session actually gets. */
export function activeBuiltInSkills(sessionId: string) {
  const disabled = new Set(getDisabledSkills(sessionId));
  return applicableBuiltInSkills(sessionId).filter((skill) => !disabled.has(skill.name));
}

/** What the session panel lists: every skill this session gets, and whether it is on. */
export function listSessionSkills(sessionId: string): SessionSkill[] {
  const disabled = new Set(getDisabledSkills(sessionId));
  const builtInNames = new Set<string>(BUILT_IN_SKILLS.map((skill) => skill.name));
  const result: SessionSkill[] = applicableBuiltInSkills(sessionId).map((skill) => ({
    name: skill.name,
    description: skill.description,
    source: 'built-in',
    enabled: !disabled.has(skill.name),
    switchable: true,
  }));

  const seen = new Set<string>();
  const project = [
    ...getSkillsForSession(sessionId).map((skill) => ({ skill, source: 'project' as const })),
    ...getSkillsForContainerSession(sessionId).map((skill) => ({ skill, source: 'container' as const })),
  ];
  for (const { skill, source } of project) {
    const slug = skillSlug(skill.name);
    if (builtInNames.has(slug) || seen.has(slug)) continue;
    seen.add(slug);
    result.push({ name: slug, description: skill.description, source, enabled: !disabled.has(slug), switchable: true });
  }

  const attached = getSessionPlugins(sessionId);
  if (attached.length > 0) {
    const plugins = new Map(getPluginLibrary().flatMap((source) => source.plugins).map((plugin) => [plugin.key, plugin]));
    for (const ref of attached) {
      for (const name of plugins.get(ref.key)?.skills ?? []) {
        result.push({ name, description: null, source: 'plugin', enabled: true, switchable: false, plugin: ref.name });
      }
    }
  }
  return result;
}
