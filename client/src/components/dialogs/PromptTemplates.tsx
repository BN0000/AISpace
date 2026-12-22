import { useEffect, useMemo, useState, type ReactNode, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Copy, FileText, Pencil, Plus, Save, Search, Trash2, X } from 'lucide-react';
import {
  createPromptTemplate, deletePromptTemplate, fetchPromptTemplates, markPromptTemplateUsed, updatePromptTemplate,
} from '../../lib/api/api';
import {
  fillTemplate, initialBlankValues, insertTemplate, matchesTemplate, templateBlanks, type InsertMode, type PromptTemplate,
} from '../../lib/projects/promptTemplates';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';

const field = 'w-full rounded-md border border-canvas-border bg-canvas-bg px-2.5 py-1.5 text-xs text-canvas-text placeholder:text-canvas-muted/70 focus:border-canvas-accent focus:outline-none';
const primary = 'rounded-md bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40';
const secondary = 'rounded-md border border-canvas-border px-3 py-1.5 text-xs text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const iconButton = 'rounded p-1 text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text';

/**
 * "Templates" button for any prompt box. Opens a window to pick, fill in,
 * add, edit or delete saved prompts. Works with any text value.
 */
export function PromptTemplatesButton({ value, onChange, className = '' }: {
  value: string;
  onChange: (next: string) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex items-center gap-1 text-[11px] text-canvas-muted hover:text-canvas-text ${className}`}
        title="Use or save a prompt template"
      >
        <FileText size={11} /> Templates
      </button>
      {open && <PromptTemplatesDialog value={value} onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}

type View =
  | { kind: 'list' }
  | { kind: 'edit'; template: PromptTemplate | null; body: string }
  | { kind: 'fill'; template: PromptTemplate };

// The window is rendered in a portal but React still bubbles its events to
// whatever holds the button (a form, a label, a dialog). Keep them in here.
const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * The templates window. With onChange it fills a prompt box; without it
 * (opened from the toolbar) it is the library and "using" a template copies it.
 */
export function PromptTemplatesDialog({ value = '', onChange, onClose }: {
  value?: string;
  onChange?: (next: string) => void;
  onClose: () => void;
}) {
  const [templates, setTemplates] = useState<PromptTemplate[] | null>(null);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [error, setError] = useState<string | null>(null);

  const reload = () => fetchPromptTemplates().then(setTemplates).catch((reason) => setError(message(reason)));
  useEffect(() => { void reload(); }, []);

  useEffect(() => {
    // Capture first, so Escape closes only this window and not the dialog under it.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const use = (template: PromptTemplate, text: string, mode: InsertMode) => {
    onChange?.(insertTemplate(value, text, mode));
    void markPromptTemplateUsed(template.id);
    onClose();
  };

  const copy = async (template: PromptTemplate, text: string) => {
    await copyText(text);
    void markPromptTemplateUsed(template.id);
  };

  const pick = (template: PromptTemplate) => {
    if (onChange && templateBlanks(template.body).length === 0 && !value.trim()) use(template, template.body, 'replace');
    else setView({ kind: 'fill', template });
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}
      onClick={stop}
      onKeyDown={stop}
      onSubmit={stop}
      onPointerDown={stop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Prompt templates"
        className={`flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl ${PHONE_SHEET_PANEL}`}
      >
        <div className="flex items-center gap-2 border-b border-canvas-border px-4 py-3">
          {view.kind !== 'list' && (
            <button type="button" aria-label="Back to templates" className={iconButton} onClick={() => { setError(null); setView({ kind: 'list' }); }}>
              <ArrowLeft size={14} />
            </button>
          )}
          <FileText size={15} className="text-canvas-accent" />
          <h2 className="flex-1 truncate text-sm font-semibold text-canvas-text">
            {view.kind === 'list' ? 'Prompt templates' : view.kind === 'fill' ? view.template.name : view.template ? 'Edit template' : 'New template'}
          </h2>
          <button type="button" aria-label="Close templates" className={iconButton} onClick={onClose}><X size={14} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {error && <p role="alert" className="mb-3 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-300">{error}</p>}
          {view.kind === 'list' && (
            <TemplateList
              templates={templates}
              hasText={!!value.trim()}
              pickVerb={onChange ? 'Use' : 'Open'}
              onPick={pick}
              onEdit={(template) => { setError(null); setView({ kind: 'edit', template, body: template.body }); }}
              onNew={(body) => { setError(null); setView({ kind: 'edit', template: null, body }); }}
              onDelete={async (template) => {
                if (!window.confirm(`Delete the template "${template.name}"?`)) return;
                try { await deletePromptTemplate(template.id); setError(null); await reload(); }
                catch (reason) { setError(message(reason)); }
              }}
              currentText={value}
            />
          )}
          {view.kind === 'edit' && (
            <TemplateEditor
              template={view.template}
              initialBody={view.body}
              onCancel={() => { setError(null); setView({ kind: 'list' }); }}
              onSave={async (draft) => {
                try {
                  if (view.template) await updatePromptTemplate(view.template.id, draft);
                  else await createPromptTemplate(draft);
                  setError(null);
                  await reload();
                  setView({ kind: 'list' });
                } catch (reason) { setError(message(reason)); }
              }}
            />
          )}
          {view.kind === 'fill' && (
            <TemplateFill
              template={view.template}
              hasText={!!value.trim()}
              onUse={onChange ? (text, mode) => use(view.template, text, mode) : undefined}
              onCopy={(text) => copy(view.template, text)}
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function TemplateList({ templates, hasText, pickVerb, currentText, onPick, onEdit, onNew, onDelete }: {
  templates: PromptTemplate[] | null;
  hasText: boolean;
  pickVerb: string;
  currentText: string;
  onPick: (template: PromptTemplate) => void;
  onEdit: (template: PromptTemplate) => void;
  onNew: (body: string) => void;
  onDelete: (template: PromptTemplate) => void;
}) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => (templates ?? []).filter((template) => matchesTemplate(template, query)), [templates, query]);
  return (
    <div className="space-y-3">
      {templates && templates.length > 0 && (
        <label className="relative block">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-canvas-muted" />
          <input autoFocus aria-label="Search templates" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder="Search templates" className={`${field} pl-7`} />
        </label>
      )}
      {templates === null ? (
        <p className="text-xs text-canvas-muted">Loading…</p>
      ) : templates.length === 0 ? (
        <p className="text-xs text-canvas-muted">
          No templates yet. Save a prompt you use often. Put blanks like <code className="text-canvas-text">{'{{repo}}'}</code> where the text changes, and fill them in each time you use it.
        </p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-canvas-muted">No template matches “{query}”.</p>
      ) : (
        <ul className="space-y-1.5">
          {shown.map((template) => (
            <li key={template.id} className="group rounded-lg border border-canvas-border bg-canvas-bg/40 hover:border-canvas-accent/60">
              <div className="flex items-start gap-2 p-2.5">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onPick(template)} aria-label={`${pickVerb} template ${template.name}`}>
                  <span className="block truncate text-xs font-medium text-canvas-text">{template.name}</span>
                  <span className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[11px] text-canvas-muted">{template.body}</span>
                  <Blanks names={templateBlanks(template.body)} />
                </button>
                <button type="button" aria-label={`Edit template ${template.name}`} className={iconButton} onClick={() => onEdit(template)}><Pencil size={12} /></button>
                <button type="button" aria-label={`Delete template ${template.name}`} className={`${iconButton} hover:!text-red-400`} onClick={() => onDelete(template)}><Trash2 size={12} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2 border-t border-canvas-border pt-3">
        <button type="button" className={`${secondary} inline-flex items-center gap-1`} onClick={() => onNew('')}><Plus size={12} /> New template</button>
        {hasText && (
          <button type="button" className={`${secondary} inline-flex items-center gap-1`} onClick={() => onNew(currentText)}>
            <Save size={12} /> Save this text as a template
          </button>
        )}
      </div>
    </div>
  );
}

function Blanks({ names }: { names: string[] }): ReactNode {
  if (!names.length) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {names.map((name) => (
        <span key={name} className="rounded bg-canvas-accent/15 px-1.5 py-px text-[10px] text-canvas-accent">{name}</span>
      ))}
    </span>
  );
}

function TemplateEditor({ template, initialBody, onCancel, onSave }: {
  template: PromptTemplate | null;
  initialBody: string;
  onCancel: () => void;
  onSave: (draft: { name: string; body: string }) => Promise<void>;
}) {
  const [name, setName] = useState(template?.name ?? '');
  const [body, setBody] = useState(initialBody);
  const [saving, setSaving] = useState(false);
  const blanks = templateBlanks(body);
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        setSaving(true);
        try { await onSave({ name: name.trim(), body }); } finally { setSaving(false); }
      }}
    >
      <label className="block">
        <span className="text-[11px] font-medium text-canvas-text">Name</span>
        <input autoFocus aria-label="Template name" required maxLength={80} value={name} onChange={(event) => setName(event.target.value)}
          placeholder="e.g. Review a pull request" className={`${field} mt-1`} />
      </label>
      <label className="block">
        <span className="text-[11px] font-medium text-canvas-text">Prompt</span>
        <textarea aria-label="Template prompt" required rows={9} value={body} onChange={(event) => setBody(event.target.value)}
          placeholder={'e.g. Review PR {{pr}} in {{repo}}. List real bugs only.'} className={`${field} mt-1 resize-y font-mono leading-5`} />
        <span className="mt-1 block text-[10px] text-canvas-muted">
          Write <code className="text-canvas-text">{'{{name}}'}</code> for a blank you fill in each time. <code className="text-canvas-text">{'{{date}}'}</code> fills in today.
        </span>
        <Blanks names={blanks} />
      </label>
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={onCancel}>Cancel</button>
        <button type="submit" className={primary} disabled={saving || !name.trim() || !body.trim()}>{template ? 'Save' : 'Add template'}</button>
      </div>
    </form>
  );
}

function TemplateFill({ template, hasText, onUse, onCopy }: {
  template: PromptTemplate;
  hasText: boolean;
  /** Missing when there is no prompt box: then the template is copied instead. */
  onUse?: (text: string, mode: InsertMode) => void;
  onCopy: (text: string) => Promise<void>;
}) {
  const blanks = useMemo(() => templateBlanks(template.body), [template.body]);
  const [values, setValues] = useState(() => initialBlankValues(blanks));
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const text = fillTemplate(template.body, values);
  const defaultMode: InsertMode = hasText ? 'append' : 'replace';
  const doCopy = () => onCopy(text).then(() => setCopied('yes'), () => setCopied('failed'));
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (onUse) onUse(text, defaultMode);
        else void doCopy();
      }}
    >
      {blanks.map((name, index) => (
        <label key={name} className="block">
          <span className="text-[11px] font-medium text-canvas-text">{name}</span>
          <input autoFocus={index === 0} aria-label={name} value={values[name] ?? ''}
            onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))} className={`${field} mt-1`} />
        </label>
      ))}
      <div>
        <span className="text-[11px] font-medium text-canvas-text">Preview</span>
        <pre aria-label="Template preview" className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-canvas-border bg-canvas-bg p-2.5 font-mono text-[11px] leading-5 text-canvas-text">{text}</pre>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {copied && (
          <span role="status" className={`mr-auto text-[11px] ${copied === 'yes' ? 'text-green-400' : 'text-red-300'}`}>
            {copied === 'yes' ? 'Copied. Paste it anywhere.' : 'Could not copy. Select the preview and copy it.'}
          </span>
        )}
        {!onUse ? (
          <button type="submit" className={`${primary} inline-flex items-center gap-1`} autoFocus={blanks.length === 0}>
            <Copy size={12} /> Copy
          </button>
        ) : hasText ? (
          <>
            <button type="button" className={secondary} onClick={() => onUse(text, 'replace')}>Replace the text</button>
            <button type="submit" className={primary} autoFocus={blanks.length === 0}>Add to the end</button>
          </>
        ) : (
          <button type="submit" className={primary} autoFocus={blanks.length === 0}>Use template</button>
        )}
      </div>
    </form>
  );
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fall back below */ }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
