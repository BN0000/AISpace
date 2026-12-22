import React, { useState } from 'react';
import { GitBranch, Plus, Trash2, Loader2, Cloud, HardDrive } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { addRepo, deleteRepo } from '../../lib/api/api';
import IconButton from '../common/IconButton';

/**
 * Repositories this project works in.
 *
 * Adding one reads what the repo already documents about itself and imports the
 * agents and skills it ships, so a project starts with real context instead of
 * an empty brief. Repos are kept globally, so one added for an earlier project
 * can simply be ticked here.
 */
export default function ReposSection({
  selected,
  onToggle,
}: {
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const { repos } = useStore();
  const [pathInput, setPathInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const add = async () => {
    if (!pathInput.trim()) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const result = await addRepo(pathInput);
      const { agents, skills, agentsFound, skillsFound } = result.imported;
      const bits: string[] = [];
      if (agentsFound) bits.push(`${agents.length} of ${agentsFound} agents imported`);
      if (skillsFound) bits.push(`${skills.length} of ${skillsFound} skills imported`);
      setNote(
        bits.length > 0
          ? `${result.repo.name}: ${bits.join(', ')}. Existing names were left alone.`
          : `${result.repo.name} added. It ships no agents or skills.`
      );
      // Attach it to this project straight away — that is why it was added
      if (!selected.includes(result.repo.id)) onToggle(result.repo.id);
      setPathInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add repository');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      setError(null);
      await deleteRepo(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="px-4 py-3 border-b border-canvas-border">
      <div className="flex items-center gap-1.5 mb-1.5">
        <GitBranch size={12} className="text-canvas-accent" />
        <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
          Repositories
        </h3>
        <span className="ml-auto text-[10px] text-canvas-muted">
          {selected.length === 0 ? 'none linked' : `${selected.length} linked`}
        </span>
      </div>

      <p className="text-[11px] text-canvas-muted leading-snug mb-2">
        Add a local path or an Azure DevOps / GitHub URL. The repo's
        instructions and README become base context, and any agents and skills it
        ships are imported. Repos stay in the library for any future project.
      </p>

      <div className="flex gap-1.5 mb-2">
        <input
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
          placeholder="~/path/to/repo or https://dev.azure.com/org/project/_git/repo"
          className="flex-1 px-2 py-1.5 text-[11px] rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent font-mono"
        />
        <IconButton
          onClick={add}
          disabled={!pathInput.trim() || busy}
          className="flex items-center gap-1 px-2 py-1.5 text-[11px] rounded-md bg-canvas-accent text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90"
          tooltip="Add this repository to the library and project"
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
          Add
        </IconButton>
      </div>

      {repos.length === 0 ? (
        <p className="text-[11px] text-canvas-muted italic">No repositories yet</p>
      ) : (
        <div className="space-y-1">
          {repos.map((repo) => {
            const on = selected.includes(repo.id);
            return (
              <div
                key={repo.id}
                className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border transition-colors
                  ${on ? 'border-canvas-accent bg-canvas-accent/10' : 'border-canvas-border hover:border-gray-500'}`}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => onToggle(repo.id)}
                  className="accent-indigo-500 cursor-pointer"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1">
                    {repo.source === 'local' ? (
                      <HardDrive size={9} className="text-canvas-muted shrink-0" />
                    ) : (
                      <Cloud size={9} className="text-canvas-accent shrink-0" />
                    )}
                    <span className="text-xs text-canvas-text truncate">{repo.name}</span>
                    {repo.source !== 'local' && (
                      <span className="text-[9px] px-1 rounded bg-canvas-border text-canvas-muted shrink-0">
                        {repo.source === 'ado' ? 'DevOps' : 'GitHub'}
                      </span>
                    )}
                  </div>
                  <p className="text-[9px] text-canvas-muted truncate font-mono">{repo.repo_path}</p>
                </div>
                {repo.base_context && (
                  <span
                    className="text-[9px] px-1 rounded bg-canvas-accent/20 text-canvas-accent shrink-0"
                    title="Base context was read from this repo"
                  >
                    context
                  </span>
                )}
                <IconButton
                  onClick={() => remove(repo.id)}
                  className="p-1 rounded hover:bg-red-900/30 text-canvas-muted hover:text-red-400"
                  tooltip={`Remove ${repo.name} from the library`}
                >
                  <Trash2 size={11} />
                </IconButton>
              </div>
            );
          })}
        </div>
      )}

      {note && <p className="mt-1.5 text-[10px] text-emerald-400 leading-snug">{note}</p>}
      {error && <p className="mt-1.5 text-[10px] text-red-400 leading-snug">{error}</p>}
    </div>
  );
}
