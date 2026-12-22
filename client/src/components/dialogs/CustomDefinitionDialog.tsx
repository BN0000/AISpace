import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Trash2, X } from 'lucide-react';
import { deleteCustomDefinition, saveCustomDefinition } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import type { CustomDefinitionEditor } from '../../types';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';

function DefinitionForm({ editor }: { editor: CustomDefinitionEditor }) {
  const { customDefinitions, setCustomEditor } = useStore();
  const [name, setName] = useState(editor.initial?.name ?? '');
  const [definition, setDefinition] = useState(editor.initial?.definition ?? '');
  const [selectedId, setSelectedId] = useState('');
  const [saveTemplate, setSaveTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(document.activeElement);
  const relationship = editor.kind === 'relationship';
  const templates = customDefinitions.filter((item) => item.kind === editor.kind);

  useEffect(() => {
    dialog.current?.querySelector<HTMLInputElement>('#custom-name')?.focus();
    return () => {
      if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected) {
        previousFocus.current.focus();
      }
    };
  }, []);

  const apply = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = { name: name.trim(), definition: definition.trim() };
    if (!value.name || !value.definition) {
      setError('Enter both a name and a definition.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (saveTemplate) {
        await saveCustomDefinition(editor.kind, value);
      }
      await editor.onApply(value);
      setCustomEditor(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not apply the custom definition.');
      setBusy(false);
    }
  };

  const removeTemplate = async () => {
    if (!selectedId || !window.confirm('Delete this saved template? Existing arrows and containers will not change.')) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCustomDefinition(selectedId);
      setSelectedId('');
      setSaveTemplate(false);
      setNotice('Template deleted. The current definition and existing items are unchanged.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete the saved template.');
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape' && !busy) setCustomEditor(null);
    if (event.key !== 'Tab') return;
    const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)'
    ) ?? []);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className={`fixed inset-0 z-[70] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setCustomEditor(null); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="custom-dialog-title"
        aria-describedby="custom-dialog-help" aria-busy={busy} onKeyDown={handleKeyDown}
        className={`w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-white/30 bg-canvas-surface text-canvas-text shadow-2xl ${PHONE_SHEET_PANEL}`}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-canvas-border">
          <h2 id="custom-dialog-title" className="font-semibold">Custom {editor.kind}</h2>
          <button type="button" aria-label="Close custom definition" disabled={busy} onClick={() => setCustomEditor(null)}
            className="text-canvas-muted hover:text-white disabled:opacity-40"><X size={18} /></button>
        </div>
        <form onSubmit={apply} className="px-5 py-4 space-y-4">
          <p id="custom-dialog-help" className="text-xs text-canvas-muted leading-relaxed">
            {relationship
              ? 'Name a white, directed arrow and define how the receiving session should use the source summary.'
              : 'Name a white container and define instructions for its members. Members share context and memory.'}
            {' '}Existing boundary rules still apply.
          </p>
          <fieldset disabled={busy} className="space-y-4 disabled:opacity-60">
            <div>
              <label htmlFor="custom-saved" className="block text-xs font-medium mb-1.5">
                Saved {relationship ? 'relationships' : 'containers'}
              </label>
              <div className="flex gap-2">
                <select id="custom-saved" value={templates.some((item) => item.id === selectedId) ? selectedId : ''}
                  onChange={(event) => {
                    const id = event.target.value;
                    setSelectedId(id);
                    setSaveTemplate(false);
                    setNotice(null);
                    setError(null);
                    const selected = templates.find((item) => item.id === id);
                    if (selected) { setName(selected.name); setDefinition(selected.definition); }
                  }}
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-canvas-bg border border-canvas-border text-sm">
                  <option value="">Define your own or select a saved template</option>
                  {templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <button type="button" aria-label="Delete saved template" title="Delete saved template"
                  disabled={!templates.some((item) => item.id === selectedId)} onClick={removeTemplate}
                  className="px-2 rounded-lg border border-canvas-border text-canvas-muted hover:text-red-400 disabled:opacity-30">
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="custom-name" className="block text-xs font-medium mb-1.5">Name</label>
              <input id="custom-name" autoFocus required maxLength={80} value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={relationship ? 'For example: Review handoff' : 'For example: Research team'}
                className="w-full px-3 py-2 rounded-lg bg-canvas-bg border border-canvas-border text-sm focus:outline-none focus:border-white" />
            </div>
            <div>
              <label htmlFor="custom-definition" className="block text-xs font-medium mb-1.5">Definition</label>
              <textarea id="custom-definition" required maxLength={4000} rows={5} value={definition}
                onChange={(event) => setDefinition(event.target.value)}
                placeholder={relationship
                  ? 'Review the source findings, identify gaps, and report the next steps.'
                  : 'Compare findings, record decisions in shared memory, and avoid duplicate work.'}
                className="w-full px-3 py-2 rounded-lg bg-canvas-bg border border-canvas-border text-sm resize-y focus:outline-none focus:border-white" />
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={saveTemplate} onChange={(event) => setSaveTemplate(event.target.checked)} className="accent-white" />
              Save as a reusable template
            </label>
            <p className="text-[11px] text-canvas-muted">
              Templates are copied when used. To save a different definition, give the new template a different name.
            </p>
          </fieldset>
          {error && <p role="alert" className="text-xs text-red-300 whitespace-pre-wrap">{error}</p>}
          {notice && <p role="status" className="text-xs text-canvas-muted">{notice}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" disabled={busy} onClick={() => setCustomEditor(null)}
              className="px-3 py-2 rounded-lg border border-canvas-border text-sm disabled:opacity-40">Cancel</button>
            <button type="submit" disabled={busy}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white text-gray-950 font-semibold text-sm disabled:opacity-50">
              {busy && <Loader2 size={14} className="animate-spin" />}
              {relationship ? 'Use relationship' : editor.initial ? 'Apply changes' : 'Create container'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function CustomDefinitionDialog() {
  const editor = useStore((state) => state.customEditor);
  return editor ? <DefinitionForm editor={editor} /> : null;
}
