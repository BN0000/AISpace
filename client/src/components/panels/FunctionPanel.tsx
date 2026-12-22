import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Play, Save, SquareFunction, Trash2, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { deleteFunction, removeFunctionLink, runFunction, setFunctionLink, updateFunction, type FunctionPatch } from '../../lib/api/api';
import type { FunctionNode, FunctionRunResult } from '../../types';
import RightPanelFrame from './RightPanelFrame';
import { relativeTime } from '../nodes/TriggerNode';

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-lime-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const heading = 'text-[10px] font-semibold uppercase tracking-wide text-canvas-muted';
const DEFAULT_TEST_INPUT = '{"a": 2, "b": 3}';

function pretty(value: unknown): string {
  if (value === undefined) return 'undefined';
  return JSON.stringify(value, null, 2) ?? String(value);
}

/** Tab inserts two spaces instead of leaving the box; Cmd/Ctrl+Enter or +S calls the shortcut. */
function codeKeys(onSubmit: () => void) {
  return (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.key === 'Enter' || e.key === 's') && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSubmit();
      return;
    }
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const box = e.currentTarget;
    const { selectionStart, selectionEnd } = box;
    box.setRangeText('  ', selectionStart, selectionEnd, 'end');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
}

export default function FunctionPanel() {
  const functionId = useStore((state) => state.functionId);
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeFunction = useStore((state) => state.closeFunction);
  const upsertFunction = useStore((state) => state.upsertFunction);
  const fn: FunctionNode | undefined = messaging?.functions?.find((candidate) => candidate.id === functionId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(fn?.name ?? '');
  const [description, setDescription] = useState(fn?.description ?? '');
  const [code, setCode] = useState(fn?.code ?? '');
  const [schema, setSchema] = useState(fn?.input_schema ?? '');
  const [adding, setAdding] = useState('');
  const [testInput, setTestInput] = useState(DEFAULT_TEST_INPUT);
  const [result, setResult] = useState<FunctionRunResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [showLog, setShowLog] = useState(false);
  useEffect(() => { setName(fn?.name ?? ''); setDescription(fn?.description ?? ''); }, [fn?.id, fn?.name, fn?.description]);
  useEffect(() => { setCode(fn?.code ?? ''); setSchema(fn?.input_schema ?? ''); }, [fn?.id, fn?.code, fn?.input_schema]);
  useEffect(() => { setResult(null); setTestError(null); setTestInput(DEFAULT_TEST_INPUT); }, [fn?.id]);

  const candidates = useMemo(() => {
    if (!fn) return [];
    return sessions.filter((session) => session.tab_id === fn.tab_id && session.kind !== 'document'
      && !fn.links.some((link) => link.session_id === session.id));
  }, [fn, sessions]);

  if (!fn) {
    return (
      <RightPanelFrame panel="function" title="Function" icon={<SquareFunction size={16} className="text-lime-300" />} widthClass="w-[390px]" resizable onClose={closeFunction}>
        <p className="p-4 text-xs text-canvas-muted">This function no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const dirty = code !== fn.code || schema !== fn.input_schema;
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next && typeof next === 'object' && 'links' in next && 'calls' in next) upsertFunction(next as FunctionNode);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally { setBusy(false); }
  };
  const patch = (value: FunctionPatch) => run(() => updateFunction(fn.id, value));
  const save = async (): Promise<boolean> => {
    if (!dirty) return true;
    if (schema.trim()) {
      try { JSON.parse(schema); } catch (err) {
        setError(`Input schema is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    }
    const inputSchema = schema.trim() ? schema : '';
    setSchema(inputSchema);
    return patch({ code, input_schema: inputSchema });
  };
  const test = async () => {
    if (running) return;
    let parsed: unknown;
    try { parsed = testInput.trim() ? JSON.parse(testInput) : null; } catch (err) {
      setResult(null);
      setTestError(`Input is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    // Runs use the saved code, so save edits first.
    if (dirty && !(await save())) return;
    setRunning(true);
    setTestError(null);
    try {
      setResult(await runFunction(fn.id, parsed));
    } catch (err) {
      setResult(null);
      setTestError(err instanceof Error ? err.message : String(err));
    } finally { setRunning(false); }
  };

  return (
    <RightPanelFrame
      panel="function"
      title={fn.name}
      subtitle={`Function · v${fn.version}`}
      icon={<SquareFunction size={16} className="text-lime-300" />}
      widthClass="w-[390px]"
      resizable
      onClose={closeFunction}
    >
      <div className="space-y-3 p-3" data-function-panel={fn.id}>
        {error && <p className="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-200">{error}</p>}
        <div className="space-y-1.5">
          <input className={input} aria-label="Function name" value={name} onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name !== fn.name) void patch({ name }); }} />
          <textarea className={`${input} min-h-[44px]`} aria-label="Function description" placeholder="What it does and what input it takes (callers see this)"
            value={description} onChange={(e) => setDescription(e.target.value)}
            onBlur={() => { if (description !== fn.description) void patch({ description }); }} />
          <p className="flex items-center gap-1.5 text-[11px] text-canvas-muted">
            Tool name <code className="rounded bg-canvas-bg px-1 py-0.5 font-mono text-lime-200" data-function-tool-name>{fn.tool_name}</code>
          </p>
        </div>

        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <p className={heading}>Code</p>
            {dirty && <span className="text-[10px] text-amber-300">Not saved</span>}
            <button type="button" className={`${smallButton} ml-auto flex items-center gap-1`} disabled={busy || !dirty} onClick={() => void save()}>
              <Save size={11} /> Save
            </button>
          </div>
          <textarea
            className={`${input} min-h-[200px] font-mono leading-relaxed`}
            aria-label="Function code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={codeKeys(() => void save())}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <p className={heading}>Input schema (optional JSON Schema)</p>
          <textarea
            className={`${input} min-h-[60px] font-mono`}
            aria-label="Input schema"
            placeholder={'{"type": "object", "properties": {"a": {"type": "number"}}}'}
            value={schema}
            onChange={(e) => setSchema(e.target.value)}
            onKeyDown={codeKeys(() => void save())}
            spellCheck={false}
          />
        </div>

        <div className="space-y-1">
          <p className={heading}>Test</p>
          <textarea
            className={`${input} min-h-[48px] font-mono`}
            aria-label="Test input"
            value={testInput}
            onChange={(e) => setTestInput(e.target.value)}
            onKeyDown={codeKeys(() => void test())}
            spellCheck={false}
          />
          <button type="button" className={`${smallButton} flex items-center gap-1`} disabled={running || busy} onClick={() => void test()}>
            <Play size={11} /> {running ? 'Running…' : dirty ? 'Save and run' : 'Run'}
          </button>
          {testError && <p className="whitespace-pre-wrap rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 font-mono text-[11px] text-rose-200" data-function-error>{testError}</p>}
          {result && (
            <div data-function-result={result.ok ? 'ok' : 'error'}>
              <p className="mb-1 text-[10px] text-canvas-muted">{result.ok ? 'Output' : 'Error'} · {result.ms} ms · v{result.version}</p>
              <pre className={`max-h-[240px] overflow-auto whitespace-pre-wrap break-words rounded border px-2 py-1 font-mono text-[11px] ${result.ok
                ? 'border-canvas-border bg-canvas-bg/50 text-emerald-200' : 'border-rose-400/40 bg-rose-500/10 text-rose-200'}`}>
                {result.ok ? pretty(result.output) : result.error}
              </pre>
            </div>
          )}
        </div>

        <div>
          <p className={heading}>Can call it</p>
          {fn.links.length === 0 && <p className="text-[11px] text-canvas-muted/80">Draw a line from a session to the function.</p>}
          <ul className="space-y-0.5">
            {fn.links.map((link) => (
              <li key={link.session_id} className="flex items-center gap-1.5 text-xs text-canvas-text">
                <span className="truncate">{link.session_name}</span>
                <button type="button" className="ml-auto text-canvas-muted hover:text-rose-300" aria-label={`Unlink ${link.session_name}`} title="Unlink" disabled={busy}
                  onClick={() => run(() => removeFunctionLink(fn.id, link.session_id))}><X size={12} /></button>
              </li>
            ))}
          </ul>
          <div className="mt-1 flex items-center gap-1">
            <select className={input} aria-label="Session to link" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">Add a session…</option>
              {candidates.map((session) => <option key={session.id} value={session.id}>{session.name}</option>)}
            </select>
            <button type="button" className={smallButton} disabled={busy || !adding}
              onClick={() => run(() => setFunctionLink(fn.id, adding)).then(() => setAdding(''))}>Add</button>
          </div>
        </div>

        <div>
          <button type="button" className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted hover:text-canvas-text"
            onClick={() => setShowLog(!showLog)} aria-expanded={showLog}>
            {showLog ? <ChevronDown size={11} /> : <ChevronRight size={11} />} Recent calls ({fn.calls.length})
          </button>
          {showLog && (
            <ul className="mt-1 space-y-1">
              {fn.calls.map((call) => (
                <li key={call.id} className="rounded border border-canvas-border bg-canvas-bg/50 px-2 py-1" data-function-call={call.ok ? 'ok' : 'error'}>
                  <p className={`text-[10px] ${call.ok ? 'text-canvas-muted' : 'text-rose-300/90'}`}>
                    {call.by_name} · {relativeTime(call.created_at)} · {call.ok ? 'ok' : 'error'} · {call.ms} ms · v{call.version}
                  </p>
                  <button type="button" className="block w-full truncate text-left font-mono text-[10px] text-canvas-text hover:text-lime-200" title="Put in the test input"
                    onClick={() => setTestInput(call.input)}>in: {call.input}</button>
                  <p className={`truncate font-mono text-[10px] ${call.ok ? 'text-emerald-200/80' : 'text-rose-200/80'}`} title={call.ok ? call.output ?? '' : call.error ?? ''}>
                    {call.ok ? `out: ${call.output ?? ''}` : call.error}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center">
          <button type="button" className="ml-auto flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-300" disabled={busy}
            onClick={() => { if (window.confirm(`Delete function "${fn.name}"?`)) void run(async () => { await deleteFunction(fn.id); closeFunction(); }); }}>
            <Trash2 size={12} /> Delete function
          </button>
        </div>
      </div>
    </RightPanelFrame>
  );
}
