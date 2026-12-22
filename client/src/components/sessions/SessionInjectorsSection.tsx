import { useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { sendSessionInjectors, setSessionInjectors } from '../../lib/api/api';
import { effectiveInjectors, injectorChoices } from '../../lib/projects/injectors';
import { hasManagedTerminalRuntime } from '../../lib/sessions/sessionPermissions';
import { useStore } from '../../lib/state/store';
import type { Session } from '../../types';
import InjectorListEditor from './InjectorListEditor';

/** Instructions injected into one session: its own list, what its space adds, and "Send now". */
export default function SessionInjectorsSection({ session }: { session: Session }) {
  const updateSession = useStore((state) => state.updateSession);
  const spaceInjectors = useStore((state) => state.tabs.find((tab) => tab.id === session.tab_id)?.injectors);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const own = session.injectors ?? [];
  const effective = effectiveInjectors(own, spaceInjectors);
  const running = hasManagedTerminalRuntime(session) || session.status !== 'idle';

  const send = async () => {
    setSending(true);
    setNote(null);
    try {
      const result = await sendSessionInjectors(session.id);
      setNote({ text: `Sent. ${result.detail}` });
    } catch (reason) {
      setNote({ text: reason instanceof Error ? reason.message : 'Could not send', error: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-2">
      <InjectorListEditor
        value={own}
        inherited={spaceInjectors}
        emptyText="No injectors on this session."
        onChange={async (next) => {
          updateSession(await setSessionInjectors(session.id, injectorChoices(next)));
          setNote(null);
        }}
      />
      {effective.length > 0 && (
        <div className="space-y-1 text-[10px] leading-snug">
          <p className="text-canvas-muted">
            Saved into the session's instructions. It reads them the next time it starts or wakes.
            {running ? ' To give them to it now, send them as a message.' : ''}
          </p>
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending}
            title="Send the switched-on injectors to the session as a message now"
            className="inline-flex items-center gap-1 rounded-md border border-canvas-border px-2 py-1 text-[11px] text-canvas-text hover:border-canvas-accent disabled:opacity-50"
          >
            {sending ? <Loader2 size={11} className="animate-spin" /> : <Send size={11} />} Send now
          </button>
          {note && (
            <p className={note.error ? 'text-red-400' : 'text-canvas-muted'} role={note.error ? 'alert' : 'status'}>{note.text}</p>
          )}
        </div>
      )}
    </div>
  );
}
