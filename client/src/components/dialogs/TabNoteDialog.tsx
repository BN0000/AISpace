import React, { useState } from 'react';
import { FileText, X } from 'lucide-react';

interface TabNoteDialogProps {
  tabName: string;
  initialNote: string | null;
  saving: boolean;
  error: string | null;
  onSave: (note: string | null) => void;
  onCancel: () => void;
}

export default function TabNoteDialog({
  tabName,
  initialNote,
  saving,
  error,
  onSave,
  onCancel,
}: TabNoteDialogProps) {
  const [draft, setDraft] = useState(initialNote ?? '');

  const save = () => {
    onSave(draft.trim() || null);
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tab-note-title"
        aria-busy={saving}
        className="w-full max-w-md rounded-xl border border-canvas-border bg-canvas-surface text-canvas-text shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-canvas-border px-5 py-4">
          <FileText size={17} className="shrink-0 text-canvas-accent" />
          <h2 id="tab-note-title" className="min-w-0 flex-1 truncate font-semibold">
            Notes for “{tabName}”
          </h2>
          <button
            type="button"
            aria-label="Cancel editing tab note"
            disabled={saving}
            onClick={onCancel}
            className="text-canvas-muted hover:text-white disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4">
          <textarea
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') save();
              if (event.key === 'Escape' && !saving) onCancel();
            }}
            rows={7}
            className="w-full resize-none rounded-lg border border-canvas-border bg-canvas-bg px-3 py-2 text-sm text-canvas-text focus:outline-none focus:border-canvas-accent"
            placeholder="Add a short project note…"
          />

          {error && (
            <p role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className="rounded-lg border border-canvas-border px-3 py-2 text-sm disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={save}
              className="rounded-lg bg-canvas-accent px-3 py-2 text-sm font-medium text-white disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
