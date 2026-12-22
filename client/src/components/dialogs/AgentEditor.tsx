import React, { useState } from 'react';
import { createAgent, updateAgent } from '../../lib/api/api';
import { X, Check } from 'lucide-react';
import type { Agent } from '../../types';
import IconButton from '../common/IconButton';

const SWATCHES = ['#6366f1', '#06b6d4', '#f59e0b', '#ef4444', '#10b981', '#8b5cf6', '#ec4899', '#64748b'];
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

interface Props {
  /** Omit to create a new agent. */
  agent?: Agent;
  onClose: () => void;
}

/**
 * Create or edit a roster agent.
 *
 * Built-in agents are editable — tuning the shipped Coder persona is a
 * legitimate thing to want — only deleting them is reserved.
 */
export default function AgentEditor({ agent, onClose }: Props) {
  const editing = !!agent;
  const [name, setName] = useState(agent?.name ?? '');
  const [description, setDescription] = useState(agent?.description ?? '');
  const [color, setColor] = useState(agent?.color ?? SWATCHES[0]);
  const [persona, setPersona] = useState(agent?.persona ?? '');
  const [focus, setFocus] = useState(agent?.focus ?? '');
  const [style, setStyle] = useState(agent?.style ?? '');
  const [error, setError] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const validName = !!name.trim();
  const validColor = COLOR_PATTERN.test(color);
  const showNameError = nameTouched && !validName;
  const sourceIds = parseSourceIds(agent?.source_agent_ids);

  const save = async () => {
    setNameTouched(true);
    if (!validName) {
      setError('Agent name is required.');
      return;
    }
    if (!validColor) {
      setError('Color must be a hex value like #6366f1.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const fields = { name: name.trim(), description, color, persona, focus, style };
      if (editing) await updateAgent(agent!.id, fields);
      else await createAgent(fields);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save agent');
    } finally {
      setSaving(false);
    }
  };

  const field = 'w-full px-2 py-1.5 text-xs rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent';

  return (
    <div className="px-4 py-3 border-t border-canvas-border space-y-2 bg-canvas-bg/40">
      <div className="flex items-center">
        <h3 className="text-xs font-semibold text-canvas-text">
          {editing ? `Edit ${agent!.name}` : 'New agent'}
        </h3>
        {editing && agent!.is_builtin === 1 && (
          <span className="ml-2 text-[9px] px-1 rounded bg-canvas-border text-canvas-muted">
            built-in
          </span>
        )}
        {editing && agent!.is_merged === 1 && (
          <span className="ml-2 text-[9px] px-1 rounded bg-canvas-accent/20 text-canvas-accent">
            merged
          </span>
        )}
        <div className="flex-1" />
        <IconButton
          onClick={onClose}
          className="p-0.5 text-canvas-muted hover:text-canvas-text"
          tooltip="Close agent editor"
        >
          <X size={14} />
        </IconButton>
      </div>

      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => setNameTouched(true)}
        placeholder="Name"
        className={field}
      />
      {showNameError && (
        <p className="text-[10px] text-red-400">Name is required.</p>
      )}
      <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short description" className={field} />

      <div className="flex items-center gap-1.5">
        {SWATCHES.map((swatch) => (
          <button
            key={swatch}
            onClick={() => setColor(swatch)}
            className={`w-5 h-5 rounded-full border-2 transition-transform ${color === swatch ? 'scale-110' : 'border-transparent'}`}
            style={{ backgroundColor: swatch, borderColor: color === swatch ? '#e6edf3' : 'transparent' }}
            title={swatch}
          />
        ))}
        <input
          type="color"
          value={validColor ? color : SWATCHES[0]}
          onChange={(e) => setColor(e.target.value)}
          className="ml-auto h-6 w-8 rounded border border-canvas-border bg-canvas-bg"
          title="Pick a custom color"
        />
        <input
          value={color}
          onChange={(e) => setColor(e.target.value)}
          className="w-20 px-1.5 py-1 text-[10px] rounded-md bg-canvas-bg border border-canvas-border text-canvas-text focus:outline-none focus:border-canvas-accent"
          aria-label="Agent color"
        />
      </div>
      {!validColor && (
        <p className="text-[10px] text-red-400">Use a 6-digit hex color such as #6366f1.</p>
      )}

      {editing && agent!.is_merged === 1 && (
        <div className="rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 space-y-1">
          <p className="text-[10px] text-canvas-muted">
            Merged agent sources are preserved; editing these fields only changes the composite persona.
          </p>
          {agent!.sources.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {agent!.sources.map((source) => (
                <span
                  key={source.id}
                  className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border border-canvas-border text-canvas-text"
                >
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: source.color }} />
                  {source.name}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-[10px] text-canvas-muted italic">
              Source ids retained: {sourceIds.length > 0 ? sourceIds.join(', ') : 'none recorded'}
            </p>
          )}
        </div>
      )}

      <textarea value={persona} onChange={(e) => setPersona(e.target.value)} rows={2}
        placeholder="Persona — e.g. You are a hands-on coding agent." className={`${field} resize-none`} />
      <textarea value={focus} onChange={(e) => setFocus(e.target.value)} rows={2}
        placeholder="Focus — what it should concentrate on" className={`${field} resize-none`} />
      <textarea value={style} onChange={(e) => setStyle(e.target.value)} rows={2}
        placeholder="Working style — how it should behave" className={`${field} resize-none`} />

      <IconButton
        onClick={save}
        disabled={!validName || !validColor || saving}
        className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-canvas-accent text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90 transition-opacity"
        tooltip={editing ? 'Save changes to this agent' : 'Create this agent'}
      >
        <Check size={12} />
        {saving ? 'Saving…' : editing ? 'Save changes' : 'Create agent'}
      </IconButton>

      {error && <p className="text-[10px] text-red-400">{error}</p>}
      {editing && (
        <p className="text-[10px] text-canvas-muted">
          Renaming also changes the slug used to launch this agent. Sessions using
          it are updated automatically.
        </p>
      )}
      {editing && agent!.is_builtin === 1 && (
        <p className="text-[10px] text-canvas-muted">
          Built-in agents can be renamed and tuned, but cannot be deleted.
        </p>
      )}
    </div>
  );
}

function parseSourceIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
