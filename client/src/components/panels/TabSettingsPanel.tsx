import React, { useEffect, useState } from 'react';
import {
  Check, Copy, Download, LayoutTemplate, Upload, Users, FileText, Settings2, Syringe, UserPlus, UserMinus,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  copyProject, saveProjectTemplate, setTabContext, setTabAgents, setTabInjectors, setTabSkills, setTabRepos,
} from '../../lib/api/api';
import SkillsSection from '../sessions/SkillsSection';
import ReposSection from '../spaces/ReposSection';
import IconButton from '../common/IconButton';
import RightPanelFrame from './RightPanelFrame';
import { agentsForTab } from '../../lib/projects/agentPool';
import InjectorListEditor from '../sessions/InjectorListEditor';
import { injectorChoices, sameInjectors } from '../../lib/projects/injectors';
import type { InjectorRef } from '../../types';

/**
 * Project settings for the active tab.
 *
 * Two things live here: a brief every session on the page inherits, and the
 * subset of the roster the page offers. Both are per tab, so one canvas can
 * hold several projects without their instructions or teams bleeding together.
 */
export default function TabSettingsPanel() {
  const {
    tabs, activeTabId, agents, sessions,
    showTabSettings, setShowTabSettings,
    setActiveTab, setSpaceTransfer,
  } = useStore();

  const tab = tabs.find((t) => t.id === activeTabId);

  const [draft, setDraft] = useState('');
  const [pool, setPool] = useState<string[]>([]);
  const [skillPick, setSkillPick] = useState<string[]>([]);
  const [repoPick, setRepoPick] = useState<string[]>([]);
  const [injectorPick, setInjectorPick] = useState<InjectorRef[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [actionBusy, setActionBusy] = useState<'template' | 'copy' | null>(null);
  const tabSettingsKey = tab
    ? JSON.stringify([
        tab.context,
        tab.agent_pool_mode,
        tab.agent_ids,
        tab.skill_ids,
        tab.repo_ids,
        tab.injectors ?? [],
        agents.map((agent) => agent.id),
      ])
    : '';

  // Reload the form whenever the panel opens or the tab changes
  useEffect(() => {
    if (!tab) return;
    setDraft(tab.context ?? '');
    setPool(agentsForTab(tab, agents).map((agent) => agent.id));
    setSkillPick(tab.skill_ids);
    setRepoPick(tab.repo_ids);
    setInjectorPick(tab.injectors ?? []);
    setError(null);
    setSaved(false);
  }, [tab?.id, showTabSettings, tabSettingsKey]);

  if (!showTabSettings || !tab) return null;

  const onTab = sessions.filter((s) => s.tab_id === tab.id);
  const same = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
  const savedPool = agentsForTab(tab, agents).map((agent) => agent.id);
  const dirty = draft !== (tab.context ?? '') ||
    !same(pool, savedPool) || !same(skillPick, tab.skill_ids) ||
    !same(repoPick, tab.repo_ids) || !sameInjectors(injectorPick, tab.injectors);

  const saveSettings = async () => {
    if (draft !== (tab.context ?? '')) await setTabContext(tab.id, draft);
    if (!same(pool, savedPool)) await setTabAgents(tab.id, pool);
    if (!same(skillPick, tab.skill_ids)) await setTabSkills(tab.id, skillPick);
    if (!same(repoPick, tab.repo_ids)) await setTabRepos(tab.id, repoPick);
    if (!sameInjectors(injectorPick, tab.injectors)) await setTabInjectors(tab.id, injectorChoices(injectorPick));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await saveSettings();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const saveAsTemplate = async () => {
    const name = window.prompt('Template name', `${tab.name} template`)?.trim();
    if (!name) return;
    setActionBusy('template');
    setError(null);
    try {
      await saveSettings();
      await saveProjectTemplate(tab.id, name);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save template');
    } finally {
      setActionBusy(null);
    }
  };

  const copyCurrentProject = async () => {
    const name = window.prompt('Name for the copied project', `${tab.name} Copy`)?.trim();
    if (!name) return;
    setActionBusy('copy');
    setError(null);
    try {
      await saveSettings();
      const created = await copyProject(tab.id, name);
      setActiveTab(created.id);
      setShowTabSettings(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to copy project');
    } finally {
      setActionBusy(null);
    }
  };

  const toggleAgent = (id: string) =>
    setPool((current) =>
      current.includes(id) ? current.filter((a) => a !== id) : [...current, id]
    );
  const selectedAgents = agents.filter((agent) => pool.includes(agent.id));
  const availableAgents = agents.filter((agent) => !pool.includes(agent.id));

  const footer = (
    <div className="px-4 py-3 border-t border-canvas-border">
      <div className="grid grid-cols-2 gap-2 mb-2">
        <IconButton
          onClick={saveAsTemplate}
          disabled={saving || actionBusy !== null}
          className="flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] rounded-lg border border-canvas-border text-canvas-text hover:border-canvas-accent disabled:opacity-40"
          tooltip="Save this project's reusable configuration and structure"
        >
          <LayoutTemplate size={12} />
          {actionBusy === 'template' ? 'Saving…' : 'Save template'}
        </IconButton>
        <IconButton
          onClick={copyCurrentProject}
          disabled={saving || actionBusy !== null}
          className="flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] rounded-lg border border-canvas-border text-canvas-text hover:border-canvas-accent disabled:opacity-40"
          tooltip="Copy this project with fresh session identities"
        >
          <Copy size={12} />
          {actionBusy === 'copy' ? 'Copying…' : 'Copy project'}
        </IconButton>
        <IconButton
          onClick={() => setSpaceTransfer({ mode: 'export', tabId: tab.id })}
          disabled={saving || actionBusy !== null}
          className="flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] rounded-lg border border-canvas-border text-canvas-text hover:border-canvas-accent disabled:opacity-40"
          tooltip="Save this space as a file another computer can import"
        >
          <Download size={12} />
          Export to file
        </IconButton>
        <IconButton
          onClick={() => setSpaceTransfer({ mode: 'import', folderId: tab.folder_id ?? null })}
          disabled={saving || actionBusy !== null}
          className="flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] rounded-lg border border-canvas-border text-canvas-text hover:border-canvas-accent disabled:opacity-40"
          tooltip="Make a new space from a space file"
        >
          <Upload size={12} />
          Import space
        </IconButton>
      </div>
      <IconButton
        onClick={save}
        disabled={!dirty || saving || actionBusy !== null}
        className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-canvas-accent text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90 transition-opacity"
        tooltip="Save the project context, repositories, skills, injectors, and agent pool"
      >
        <Check size={12} />
        {saving ? 'Saving…' : saved ? 'Saved' : 'Save project settings'}
      </IconButton>
      {dirty && !saving && (
        <p className="mt-1.5 text-[10px] text-canvas-muted">
          Saving rewrites the instructions of all {onTab.length} session
          {onTab.length === 1 ? '' : 's'} on this page.
        </p>
      )}
      {error && <p className="mt-1.5 text-[10px] text-red-400">{error}</p>}
    </div>
  );

  return (
    <RightPanelFrame
      panel="project-settings"
      title="Project settings"
      subtitle={`${tab.name} · ${onTab.length} session${onTab.length === 1 ? '' : 's'}`}
      icon={<Settings2 size={15} className="text-canvas-accent" />}
      onClose={() => setShowTabSettings(false)}
      footer={footer}
    >
      <div>
        {/* Global context */}
        <div className="px-4 py-3 border-b border-canvas-border">
          <div className="flex items-center gap-1.5 mb-1.5">
            <FileText size={12} className="text-canvas-accent" />
            <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
              Global context
            </h3>
          </div>
          <p className="text-[11px] text-canvas-muted leading-snug mb-2">
            Written into the instructions of every session on this page. Use it for
            the project brief, conventions, or anything each agent should know
            before starting.
          </p>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={10}
            placeholder={'e.g. This project is the billing service.\nUse pnpm, never npm.\nAll migrations must be reversible.'}
            className="w-full px-2 py-1.5 text-[11px] leading-relaxed rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent resize-y font-mono"
          />
        </div>

        <ReposSection
          selected={repoPick}
          onToggle={(id) =>
            setRepoPick((current) =>
              current.includes(id) ? current.filter((r) => r !== id) : [...current, id]
            )
          }
        />

        <SkillsSection
          selected={skillPick}
          onToggle={(id) =>
            setSkillPick((current) =>
              current.includes(id) ? current.filter((s) => s !== id) : [...current, id]
            )
          }
        />

        <div className="px-4 py-3 border-b border-canvas-border" data-testid="space-injectors">
          <div className="flex items-center gap-1.5 mb-1.5">
            <Syringe size={12} className="text-canvas-accent" />
            <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
              Injectors
            </h3>
            <span className="ml-auto text-[10px] text-canvas-muted">
              {injectorPick.filter((ref) => ref.enabled).length} on
            </span>
          </div>
          <p className="text-[11px] text-canvas-muted leading-snug mb-2">
            Instructions every session on this page gets, before its own injectors.
            A session can switch one off by attaching it and turning it off.
          </p>
          <InjectorListEditor
            value={injectorPick}
            onChange={(next) => setInjectorPick(next)}
            emptyText="No injectors for the whole space."
          />
        </div>

        {/* Agent pool */}
        <div className="px-4 py-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <Users size={12} className="text-canvas-accent" />
            <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
              Agent pool
            </h3>
            <span className="ml-auto text-[10px] text-canvas-muted">
              {pool.length} selected
            </span>
          </div>
          <p className="text-[11px] text-canvas-muted leading-snug mb-2">
            Only agents added here are offered by this project. Removing one keeps
            its definition and existing assignments; it can be added again later.
          </p>

          {tab.agent_pool_mode === 'all' && (
            <p className="mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-snug text-amber-200">
              This existing project still uses the full roster. Removing any agent
              and saving converts it to an explicit pool.
            </p>
          )}

          <div className="mb-3">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">
              In this project
            </div>
            <div className="space-y-1">
              {selectedAgents.length === 0 ? (
                <p className="rounded-lg border border-dashed border-canvas-border px-2 py-2 text-[10px] italic text-canvas-muted">
                  No agents added. Add one from the available definitions below.
                </p>
              ) : selectedAgents.map((agent) => (
                <div
                  key={agent.id}
                  className="flex items-center gap-2 rounded-lg border border-canvas-accent/50 bg-canvas-accent/10 px-2 py-1.5"
                >
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: agent.color }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-canvas-text">{agent.name}</span>
                    {agent.description && (
                      <span className="block truncate text-[9px] text-canvas-muted">{agent.description}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleAgent(agent.id)}
                    className="flex items-center gap-1 rounded px-1.5 py-1 text-[10px] text-canvas-muted hover:bg-red-500/10 hover:text-red-300"
                    aria-label={`Remove ${agent.name} from project`}
                  >
                    <UserMinus size={11} />
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted">
              Available definitions
            </div>
            {availableAgents.length === 0 ? (
              <p className="text-[10px] italic text-canvas-muted">Every agent is already in this project.</p>
            ) : (
              <div className="space-y-1">
                {availableAgents.map((agent) => (
                  <div
                    key={agent.id}
                    className="flex items-center gap-2 rounded-lg border border-canvas-border px-2 py-1.5"
                  >
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: agent.color }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-canvas-text">{agent.name}</span>
                      {agent.description && (
                        <span className="block truncate text-[9px] text-canvas-muted">{agent.description}</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleAgent(agent.id)}
                      className="flex items-center gap-1 rounded px-1.5 py-1 text-[10px] text-canvas-muted hover:bg-canvas-accent/10 hover:text-canvas-accent"
                      aria-label={`Add ${agent.name} to project`}
                    >
                      <UserPlus size={11} />
                      Add
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </RightPanelFrame>
  );
}
