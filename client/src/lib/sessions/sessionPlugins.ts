import type { PluginInfo, PluginSource, Session } from '../../types';
import { hasManagedTerminalRuntime } from './sessionPermissions';

/**
 * True when the running terminal was launched with a different plugin set.
 * Attached plugins missing from the library are skipped at launch, so they
 * are ignored here too once the library is known.
 */
export function hasPendingPluginChanges(
  session: Session,
  library: readonly PluginSource[] | null = null
): boolean {
  if (!hasManagedTerminalRuntime(session)) return false;
  const next = session.plugins
    .map((plugin) => plugin.key)
    .filter((key) => library === null || findPlugin(library, key) !== null)
    .sort();
  if (session.active_plugins === null) return next.length > 0;
  const active = [...session.active_plugins].sort();
  return next.length !== active.length || next.some((key, index) => key !== active[index]);
}

export function findPlugin(
  library: readonly PluginSource[] | null,
  key: string
): { source: PluginSource; plugin: PluginInfo } | null {
  for (const source of library ?? []) {
    const plugin = source.plugins.find((candidate) => candidate.key === key);
    if (plugin) return { source, plugin };
  }
  return null;
}
