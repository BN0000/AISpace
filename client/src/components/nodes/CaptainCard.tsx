import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser, Info, Loader2, ShipWheel, Square, X } from 'lucide-react';
import { askCaptain, clearCaptain, ensureCaptain, fetchCaptain, stopCaptain, type CaptainTurn } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import { MarkdownContent } from '../documents/MarkdownView';
import type { Session } from '../../types';

const EXAMPLES = ['Which session knows about the release?', 'Who worked on the login bug?', 'What is every session doing?'];
const POLL_MS = 1500;

/**
 * The captain: one session per project that can read the whole space. It sits
 * in the map's bottom-left corner, off the map itself, and answers right here
 * in a small terminal-style chat. It is made the first time the user asks.
 */
export default function CaptainCard({ tabId, captain }: { tabId: string; captain: Session | null }) {
  const addSession = useStore((s) => s.addSession);
  const setActiveSession = useStore((s) => s.setActiveSession);
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<CaptainTurn[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);

  const answering = turns.some((turn) => turn.status === 'running');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const state = await fetchCaptain(tabId, signal);
      setTurns(state.turns);
      if (state.session) addSession(state.session);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : String(err));
    }
  }, [tabId, addSession]);

  useEffect(() => { setOpen(false); setError(null); setQuestion(''); setTurns([]); }, [tabId]);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [open, refresh]);

  // Follow the captain's steps until it finishes.
  useEffect(() => {
    if (!answering) return;
    const timer = window.setInterval(() => { void refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [answering, refresh]);

  const lastTurn = turns[turns.length - 1];
  const scrollKey = `${turns.length}:${lastTurn?.status}:${lastTurn?.steps.length}`;
  useEffect(() => {
    const box = log.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [scrollKey, open]);

  const run = async (work: () => Promise<void>) => {
    setError(null);
    try { await work(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const ask = () => {
    const text = question.trim();
    if (!text || sending || answering) return;
    setSending(true);
    void run(async () => {
      const result = await askCaptain(tabId, text);
      addSession(result.session);
      setTurns((current) => [...current, result.turn]);
      setQuestion('');
    }).finally(() => setSending(false));
  };

  if (!open) {
    return (
      <button
        type="button"
        aria-label="Captain"
        aria-expanded={false}
        title="Captain: ask about anything in this project"
        onClick={() => setOpen(true)}
        className="pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full border border-amber-300/50 bg-canvas-surface/95 text-amber-300 shadow-lg shadow-amber-500/10 backdrop-blur-sm transition hover:border-amber-300 hover:text-amber-200"
      >
        <ShipWheel size={20} className={answering ? 'animate-spin [animation-duration:3s]' : ''} />
        {captain && <span aria-hidden className={`absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-canvas-surface ${answering ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'}`} />}
      </button>
    );
  }

  return (
    <section
      aria-label="Captain"
      className="pointer-events-auto flex max-h-[min(30rem,calc(100vh-15rem))] w-[26rem] max-w-[calc(100vw-80px)] flex-col overflow-hidden rounded-xl border border-amber-300/40 bg-canvas-surface/95 text-xs shadow-xl backdrop-blur-sm"
    >
      <header className="flex items-center gap-2 border-b border-canvas-border px-3 py-2">
        <ShipWheel size={15} className={`shrink-0 text-amber-300 ${answering ? 'animate-spin [animation-duration:3s]' : ''}`} />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold leading-tight">Captain</h2>
          <p className="text-[10px] text-canvas-muted">
            {answering ? 'Answering…' : captain ? 'Knows every session and node in this project' : 'Comes aboard with your first question'}
          </p>
        </div>
        {turns.length > 0 && (
          <button
            type="button"
            aria-label="Clear chat"
            title="Clear chat"
            disabled={answering}
            onClick={() => void run(async () => { await clearCaptain(tabId); setTurns([]); })}
            className="rounded p-1 text-canvas-muted hover:text-canvas-text disabled:opacity-40"
          >
            <Eraser size={13} />
          </button>
        )}
        <button
          type="button"
          aria-label="Captain details"
          title="Captain session details"
          onClick={() => void run(async () => {
            const session = captain ?? await ensureCaptain(tabId);
            addSession(session);
            setActiveSession(session.id);
          })}
          className="rounded p-1 text-canvas-muted hover:text-canvas-text"
        >
          <Info size={13} />
        </button>
        <button type="button" aria-label="Close captain" onClick={() => setOpen(false)} className="rounded p-1 text-canvas-muted hover:text-canvas-text">
          <X size={14} />
        </button>
      </header>

      <div ref={log} role="log" aria-label="Captain conversation" className="min-h-[6rem] flex-1 space-y-3 overflow-y-auto bg-black/30 px-3 py-2">
        {turns.length === 0 ? (
          <div className="space-y-2 py-1">
            <p className="text-[11px] text-canvas-muted">Ask who knows what. The captain reads every session and node in this project and answers here.</p>
            <div className="flex flex-wrap gap-1">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => { setQuestion(example); input.current?.focus(); }}
                  className="rounded-full border border-canvas-border px-2 py-0.5 text-[10px] text-canvas-muted hover:border-amber-300/50 hover:text-canvas-text"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        ) : turns.map((turn) => <Turn key={turn.id} turn={turn} onStop={() => void run(async () => { await stopCaptain(tabId); await refresh(); })} />)}
      </div>

      <form
        onSubmit={(event) => { event.preventDefault(); ask(); }}
        className="flex items-start gap-1.5 border-t border-canvas-border bg-black/30 px-3 py-2 font-mono"
      >
        <span aria-hidden className="pt-[3px] text-amber-300">❯</span>
        <textarea
          ref={input}
          aria-label="Question for the captain"
          rows={1}
          value={question}
          maxLength={4000}
          placeholder={answering ? 'The captain is answering…' : 'Ask the captain…'}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); ask(); }
            if (event.key === 'Escape') setOpen(false);
          }}
          className="max-h-24 min-h-[1.5rem] flex-1 resize-none bg-transparent py-0.5 text-xs text-canvas-text placeholder:text-canvas-muted focus:outline-none"
        />
        <button
          type="submit"
          aria-label="Ask"
          disabled={sending || answering || !question.trim()}
          className="rounded-md bg-amber-400/90 px-2 py-0.5 font-sans text-[11px] font-semibold text-slate-900 hover:bg-amber-300 disabled:opacity-40"
        >
          Ask
        </button>
      </form>
      {error && <p role="alert" className="border-t border-canvas-border px-3 py-1.5 text-[11px] text-red-300">{error}</p>}
    </section>
  );
}

function Turn({ turn, onStop }: { turn: CaptainTurn; onStop: () => void }) {
  return (
    <div className="space-y-1">
      <p className="whitespace-pre-wrap break-words font-mono text-amber-200"><span aria-hidden className="text-amber-300">❯ </span>{turn.question}</p>
      {turn.steps.length > 0 && (
        <ul className="space-y-0.5 font-mono text-[10px] text-canvas-muted">
          {turn.steps.map((step, index) => {
            const label = step.replace(/^ai-space-/, '');
            return <li key={index} className="truncate" title={label}><span aria-hidden className="text-emerald-400/80">● </span>{label}</li>;
          })}
        </ul>
      )}
      {turn.status === 'running' && (
        <div className="flex items-center gap-2 text-[11px] text-canvas-muted">
          <Loader2 size={12} className="animate-spin text-amber-300" /> Thinking…
          <button type="button" onClick={onStop} className="ml-auto flex items-center gap-1 rounded border border-canvas-border px-1.5 py-0.5 text-[10px] hover:text-canvas-text">
            <Square size={9} /> Stop
          </button>
        </div>
      )}
      {turn.status === 'completed' && turn.answer && <MarkdownContent content={turn.answer} compact className="text-xs leading-5 text-canvas-text" />}
      {turn.status === 'cancelled' && <p className="text-[11px] text-canvas-muted">Stopped.</p>}
      {turn.status === 'failed' && <p role="alert" className="break-words text-[11px] text-red-300">{turn.error ?? 'The captain could not answer.'}</p>}
    </div>
  );
}
