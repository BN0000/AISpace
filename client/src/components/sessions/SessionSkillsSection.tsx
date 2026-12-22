import { useEffect, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { fetchSessionSkills, setSessionSkillEnabled } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import type { Session, SessionSkill } from '../../types';

const SOURCE_LABEL: Record<SessionSkill['source'], string> = {
  'built-in': 'AI Space',
  project: 'Project',
  container: 'Container',
  plugin: 'Plugin',
};

/** The skills this session gets, with an on/off switch for each one it can drop. */
export default function SessionSkillsSection({ session }: { session: Session }) {
  const version = useStore((state) => state.sessionSkillsVersion[session.id] ?? 0);
  const realtimeEpoch = useStore((state) => state.realtimeEpoch);
  const tabSkills = useStore((state) => state.tabs.find((tab) => tab.id === session.tab_id)?.skill_ids?.join(',') ?? '');
  const pluginKeys = session.plugins.map((plugin) => plugin.key).join(',');
  const [skills, setSkills] = useState<SessionSkill[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSessionSkills(session.id)
      .then((list) => { if (!cancelled) setSkills(list); })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not load skills'); });
    return () => { cancelled = true; };
  }, [session.id, version, realtimeEpoch, tabSkills, pluginKeys, session.container_id]);

  const toggle = async (skill: SessionSkill) => {
    setBusy(skill.name);
    setError(null);
    try {
      setSkills(await setSessionSkillEnabled(session.id, skill.name, !skill.enabled));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not change the skill');
    } finally {
      setBusy(null);
    }
  };

  if (skills === null) {
    return error
      ? <p className="text-[11px] text-red-300">{error}</p>
      : (
        <p className="flex items-center gap-2 text-[11px] text-canvas-muted">
          <Loader2 size={12} className="animate-spin" /> Loading skills…
        </p>
      );
  }

  const switchable = skills.filter((skill) => skill.switchable);
  const fromPlugins = skills.filter((skill) => !skill.switchable);
  const plugins = [...new Set(fromPlugins.map((skill) => skill.plugin ?? 'Plugin'))];

  return (
    <div className="space-y-1.5 text-[11px] leading-snug" data-testid="session-skills">
      {switchable.map((skill) => (
        <div
          key={skill.name}
          data-testid="session-skill"
          className="flex items-start gap-2 rounded-lg border border-canvas-border bg-canvas-bg px-2.5 py-1.5"
          title={skill.description ?? undefined}
        >
          <Sparkles size={12} className={`mt-0.5 shrink-0 ${skill.enabled ? 'text-canvas-accent' : 'text-canvas-muted'}`} />
          <span className="min-w-0 flex-1">
            <span className={`block truncate ${skill.enabled ? 'text-canvas-text' : 'text-canvas-muted line-through'}`}>
              {skill.name}
              <span className="ml-1 text-[10px] text-canvas-muted no-underline">{SOURCE_LABEL[skill.source]}</span>
            </span>
            {skill.description && (
              <span className="block text-[10px] text-canvas-muted truncate">{skill.description}</span>
            )}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={skill.enabled}
            aria-label={`${skill.enabled ? 'Turn off' : 'Turn on'} ${skill.name}`}
            disabled={busy !== null}
            onClick={() => void toggle(skill)}
            className={`relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              skill.enabled ? 'bg-canvas-accent' : 'bg-canvas-border'
            }`}
          >
            <span
              className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${skill.enabled ? 'left-3.5' : 'left-0.5'}`}
            />
          </button>
        </div>
      ))}

      {plugins.map((plugin) => (
        <p key={plugin} className="px-1 text-[10px] text-canvas-muted">
          From plugin {plugin}: {fromPlugins.filter((skill) => (skill.plugin ?? 'Plugin') === plugin).map((skill) => skill.name).join(', ')}.
          {' '}Detach the plugin to remove them.
        </p>
      ))}

      {error && <p className="text-[10px] text-red-300">{error}</p>}
      <p className="px-1 text-[10px] text-canvas-muted">Changes apply the next time this session starts.</p>
    </div>
  );
}
