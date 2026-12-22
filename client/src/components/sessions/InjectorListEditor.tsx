import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Settings2, Syringe, Trash2, X } from 'lucide-react';
import { createInjector, deleteInjector, updateInjector } from '../../lib/api/api';
import { requestInjectorLibraryRefresh } from '../../hooks/useWebSocket';
import {
  INJECTOR_SIZE_WARNING, MAX_ATTACHED_INJECTORS, MAX_INJECTOR_BODY, MAX_INJECTOR_NAME,
  attachInjector, detachInjector, effectiveInjectors, injectedSize, moveInjector, toggleInjector,
} from '../../lib/projects/injectors';
import { useStore } from '../../lib/state/store';
import type { Injector, InjectorRef } from '../../types';

function errorText(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback;
}

interface Props {
  value: InjectorRef[];
  onChange: (next: InjectorRef[]) => void | Promise<void>;
  /** Injectors this list gets from its space; shown read-only above the list. */
  inherited?: InjectorRef[];
  disabled?: boolean;
  emptyText: string;
}

/** An ordered list of injectors to attach, switch on and off, and detach, plus the shared library. */
export default function InjectorListEditor({ value, onChange, inherited, disabled, emptyText }: Props) {
  const library = useStore((state) => state.injectorLibrary);
  const realtimeEpoch = useStore((state) => state.realtimeEpoch);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [editing, setEditing] = useState<Injector | 'new' | null>(null);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');

  useEffect(() => {
    requestInjectorLibraryRefresh();
  }, [realtimeEpoch]);

  const act = async (label: string, action: () => unknown, fallback: string) => {
    setBusy(label);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(errorText(reason, fallback));
    } finally {
      setBusy(null);
    }
  };

  const change = (next: InjectorRef[]) => act('change', () => onChange(next), 'Could not save the injectors');
  const locked = disabled || busy !== null;
  const attachedIds = new Set(value.map((ref) => ref.id));
  const available = (library ?? []).filter((injector) => !attachedIds.has(injector.id));
  const shadowed = new Set(value.map((ref) => ref.id));
  const fromSpace = (inherited ?? []).filter((ref) => ref.enabled);
  const size = injectedSize(effectiveInjectors(value, inherited), library);
  const byId = new Map((library ?? []).map((injector) => [injector.id, injector]));

  const startEdit = (injector: Injector | 'new') => {
    setEditing(injector);
    setName(injector === 'new' ? '' : injector.name);
    setBody(injector === 'new' ? '' : injector.body);
    setError(null);
  };

  const saveEdit = () => act('save', async () => {
    if (editing === 'new') {
      const created = await createInjector({ name, body });
      if (value.length < MAX_ATTACHED_INJECTORS) await onChange(attachInjector(value, created));
    } else if (editing) {
      await updateInjector(editing.id, { name, body });
    }
    setEditing(null);
    requestInjectorLibraryRefresh();
  }, 'Could not save the injector');

  const remove = (injector: Injector) => {
    const uses = injector.session_count + injector.space_count;
    const warning = uses > 0 ? ` It is attached in ${uses} place${uses === 1 ? '' : 's'} and will be removed from all of them.` : '';
    if (!window.confirm(`Delete the injector "${injector.name}"?${warning}`)) return;
    void act(`delete:${injector.id}`, async () => {
      await deleteInjector(injector.id);
      requestInjectorLibraryRefresh();
    }, 'Could not delete the injector');
  };

  return (
    <div className="space-y-2 text-[11px] leading-snug" data-testid="injector-editor">
      {fromSpace.length > 0 && (
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-canvas-muted">From the space</p>
          {fromSpace.map((ref) => (
            <div
              key={ref.id}
              data-testid="space-injector"
              className={`flex items-center gap-2 rounded-lg border border-dashed border-canvas-border px-2.5 py-1 ${shadowed.has(ref.id) ? 'opacity-50' : ''}`}
              title={shadowed.has(ref.id) ? 'This session sets it itself below.' : byId.get(ref.id)?.body}
            >
              <Syringe size={11} className="shrink-0 text-canvas-muted" />
              <span className="min-w-0 flex-1 truncate text-canvas-muted">{ref.name}</span>
              {shadowed.has(ref.id) && <span className="text-[10px] text-canvas-muted">set below</span>}
            </div>
          ))}
        </div>
      )}

      {value.length === 0 ? (
        <p className="text-canvas-muted italic">{emptyText}</p>
      ) : (
        <div className="space-y-1.5">
          {value.map((ref, index) => {
            const injector = byId.get(ref.id);
            return (
              <div
                key={ref.id}
                data-testid="attached-injector"
                className={`flex items-start gap-1.5 rounded-lg border border-canvas-border bg-canvas-bg px-2 py-1.5 ${ref.enabled ? '' : 'opacity-60'}`}
              >
                <input
                  type="checkbox"
                  aria-label={`Switch ${ref.name} ${ref.enabled ? 'off' : 'on'}`}
                  title={ref.enabled ? 'On' : 'Off'}
                  checked={ref.enabled}
                  disabled={locked}
                  onChange={() => void change(toggleInjector(value, ref.id))}
                  className="mt-0.5 shrink-0 accent-canvas-accent"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-canvas-text">
                    <span className="mr-1 text-[10px] text-canvas-muted">{index + 1}.</span>
                    {ref.name}
                  </p>
                  {injector && (
                    <p className="truncate text-[10px] text-canvas-muted" title={injector.body}>{injector.body}</p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={`Move ${ref.name} up`}
                  title="Move up"
                  disabled={locked || index === 0}
                  onClick={() => void change(moveInjector(value, ref.id, -1))}
                  className="shrink-0 rounded p-0.5 text-canvas-muted hover:text-canvas-text disabled:opacity-30"
                >
                  <ArrowUp size={11} />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${ref.name} down`}
                  title="Move down"
                  disabled={locked || index === value.length - 1}
                  onClick={() => void change(moveInjector(value, ref.id, 1))}
                  className="shrink-0 rounded p-0.5 text-canvas-muted hover:text-canvas-text disabled:opacity-30"
                >
                  <ArrowDown size={11} />
                </button>
                <button
                  type="button"
                  aria-label={`Detach ${ref.name}`}
                  title="Detach"
                  disabled={locked}
                  onClick={() => void change(detachInjector(value, ref.id))}
                  className="shrink-0 rounded p-0.5 text-canvas-muted hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex gap-1.5">
        <select
          aria-label="Attach an injector"
          value=""
          disabled={locked || available.length === 0 || value.length >= MAX_ATTACHED_INJECTORS}
          onChange={(event) => {
            const picked = available.find((injector) => injector.id === event.target.value);
            if (picked) void change(attachInjector(value, picked));
          }}
          className="min-w-0 flex-1 rounded-md border border-canvas-border bg-canvas-bg px-2 py-1.5 text-canvas-text focus:border-canvas-accent focus:outline-none disabled:opacity-50"
        >
          <option value="">
            {library === null
              ? 'Loading injectors…'
              : value.length >= MAX_ATTACHED_INJECTORS
                ? `Up to ${MAX_ATTACHED_INJECTORS} injectors`
                : available.length === 0
                  ? (library.length === 0 ? 'No injectors yet. Make one →' : 'All injectors are attached')
                  : 'Attach an injector…'}
          </option>
          {available.map((injector) => (
            <option key={injector.id} value={injector.id}>{injector.name}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => startEdit('new')}
          disabled={locked}
          title="New injector"
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-canvas-border px-2 py-1 text-canvas-text hover:border-canvas-accent disabled:opacity-50"
        >
          <Plus size={11} /> New
        </button>
      </div>

      {size > INJECTOR_SIZE_WARNING && (
        <p className="rounded-md border border-yellow-500/30 bg-yellow-500/10 px-2 py-1.5 text-[10px] text-yellow-100" role="status">
          That is {size.toLocaleString()} characters of injected text. Long instructions crowd out the session's own work. Keep them short.
        </p>
      )}

      {editing && (
        <form
          className="space-y-1.5 rounded-md border border-canvas-accent/40 bg-canvas-bg/60 p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && body.trim()) void saveEdit();
          }}
        >
          <p className="text-[10px] font-semibold text-canvas-muted">
            {editing === 'new' ? 'New injector' : `Edit "${editing.name}"`}
          </p>
          <input
            aria-label="Injector name"
            value={name}
            maxLength={MAX_INJECTOR_NAME}
            onChange={(event) => setName(event.target.value)}
            placeholder="Name, e.g. Answer short"
            className="w-full rounded-md border border-canvas-border bg-canvas-bg px-2 py-1 text-canvas-text focus:border-canvas-accent focus:outline-none"
          />
          <textarea
            aria-label="Injector instructions"
            value={body}
            maxLength={MAX_INJECTOR_BODY}
            onChange={(event) => setBody(event.target.value)}
            rows={5}
            placeholder={'The instructions to inject, e.g.\nAnswer in short, plain words.'}
            className="w-full resize-y rounded-md border border-canvas-border bg-canvas-bg px-2 py-1 font-mono text-canvas-text focus:border-canvas-accent focus:outline-none"
          />
          {editing !== 'new' && editing.session_count + editing.space_count > 1 && (
            <p className="text-[10px] text-canvas-muted">
              Changes apply everywhere it is attached ({editing.session_count} session{editing.session_count === 1 ? '' : 's'}, {editing.space_count} space{editing.space_count === 1 ? '' : 's'}).
            </p>
          )}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="rounded-md px-2 py-1 text-canvas-muted hover:text-canvas-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy !== null || !name.trim() || !body.trim()}
              className="inline-flex items-center gap-1 rounded-md bg-canvas-accent px-2 py-1 text-white disabled:opacity-50"
            >
              {busy === 'save' && <Loader2 size={11} className="animate-spin" />}
              {editing === 'new' ? 'Create and attach' : 'Save'}
            </button>
          </div>
        </form>
      )}

      <button
        type="button"
        onClick={() => setManaging((current) => !current)}
        className="inline-flex items-center gap-1 text-[10px] text-canvas-muted hover:text-canvas-text"
      >
        <Settings2 size={11} /> {managing ? 'Hide injector library' : 'Manage injector library'}
      </button>

      {managing && (
        <div className="space-y-1 rounded-md border border-canvas-border bg-canvas-bg/60 p-2" data-testid="injector-library">
          {(library ?? []).length === 0 && <p className="text-[10px] italic text-canvas-muted">No injectors yet.</p>}
          {(library ?? []).map((injector) => (
            <div key={injector.id} className="flex items-center gap-1 rounded border border-canvas-border px-2 py-1">
              <span className="min-w-0 flex-1 truncate text-canvas-text" title={injector.body}>{injector.name}</span>
              <span className="text-[10px] text-canvas-muted" title="Sessions and spaces using it">
                {injector.session_count + injector.space_count} in use
              </span>
              <button
                type="button"
                aria-label={`Edit ${injector.name}`}
                title="Edit"
                disabled={busy !== null}
                onClick={() => startEdit(injector)}
                className="rounded p-0.5 text-canvas-muted hover:text-canvas-text disabled:opacity-50"
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                aria-label={`Delete ${injector.name}`}
                title="Delete"
                disabled={busy !== null}
                onClick={() => remove(injector)}
                className="rounded p-0.5 text-canvas-muted hover:text-red-300 disabled:opacity-50"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {busy && busy !== 'save' && (
        <p className="flex items-center gap-1.5 text-[10px] text-canvas-muted">
          <Loader2 size={10} className="animate-spin" /> Working…
        </p>
      )}
      {error && <p className="text-[10px] text-red-400" role="alert">{error}</p>}
    </div>
  );
}
