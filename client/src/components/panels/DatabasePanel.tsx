import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Cloud, Database, Download, KeyRound, Play, RefreshCw, Trash2, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  databaseDownloadUrl, deleteDatabase, fetchDatabaseSchema, removeDatabaseLink, runDatabaseQuery, setDatabaseLink, updateDatabase, type DatabasePatch,
} from '../../lib/api/api';
import type { DatabaseLink, DatabaseNode, DatabaseQueryResult, DatabaseSchema, RemoteEngine } from '../../types';
import { remoteWhere } from '../spaces/RemoteDatabasesSection';
import RightPanelFrame from './RightPanelFrame';
import { relativeTime } from '../nodes/TriggerNode';
import { formatBytes } from '../nodes/DatabaseNode';

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-pink-400 focus:outline-none';
const smallButton = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';
const heading = 'text-[10px] font-semibold uppercase tracking-wide text-canvas-muted';

const quoteName = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** SELECT the first rows of a table, in the database's own SQL. Remote names may be schema.table. */
function previewSql(table: string, engine: RemoteEngine | null): string {
  const parts = engine ? table.split('.') : [table];
  if (engine === 'mysql') return `SELECT * FROM ${parts.map((part) => `\`${part.replace(/`/g, '``')}\``).join('.')} LIMIT 50;`;
  if (engine === 'sqlserver') return `SELECT TOP 50 * FROM ${parts.map((part) => `[${part.replace(/]/g, ']]')}]`).join('.')};`;
  return `SELECT * FROM ${parts.map(quoteName).join('.')} LIMIT 50;`;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') {
    const blob = value as { blob_bytes?: number; blob_base64?: string };
    if (blob.blob_bytes !== undefined) return `<blob ${formatBytes(blob.blob_bytes)}>`;
    if (blob.blob_base64 !== undefined) return `<blob ${formatBytes(Math.floor(blob.blob_base64.length * 3 / 4))}>`;
    return JSON.stringify(value);
  }
  return String(value);
}

function Results({ result }: { result: DatabaseQueryResult }) {
  if (result.kind !== 'rows') {
    return (
      <p className="text-[11px] text-emerald-300" data-query-result="run">
        Done · {result.changes} change{result.changes === 1 ? '' : 's'}
        {result.kind === 'run' && result.last_insert_rowid !== null && ` · new row id ${result.last_insert_rowid}`}
        {` · ${result.ms} ms`}
      </p>
    );
  }
  return (
    <div data-query-result="rows">
      <p className="mb-1 text-[10px] text-canvas-muted">
        {result.rows.length} row{result.rows.length === 1 ? '' : 's'}{result.truncated ? ' (more not shown)' : ''} · {result.ms} ms
      </p>
      {result.columns.length > 0 && (
        <div className="max-h-[300px] overflow-auto rounded border border-canvas-border">
          <table className="w-full border-collapse font-mono text-[10px]">
            <thead className="sticky top-0 bg-canvas-surface">
              <tr>{result.columns.map((column, index) => <th key={`${column}-${index}`} className="border-b border-canvas-border px-1.5 py-1 text-left font-semibold text-pink-200">{column}</th>)}</tr>
            </thead>
            <tbody>
              {result.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="odd:bg-canvas-bg/40">
                  {result.columns.map((column, index) => {
                    const value = row[column];
                    return (
                      <td key={`${column}-${index}`} title={cell(value)}
                        className={`max-w-[180px] truncate border-b border-canvas-border/50 px-1.5 py-0.5 ${value === null ? 'italic text-canvas-muted' : 'text-canvas-text'}`}>
                        {cell(value)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function DatabasePanel() {
  const databaseId = useStore((state) => state.databaseId);
  const messaging = useStore((state) => state.messaging);
  const sessions = useStore((state) => state.sessions);
  const closeDatabase = useStore((state) => state.closeDatabase);
  const upsertDatabase = useStore((state) => state.upsertDatabase);
  const openMachines = useStore((state) => state.openMachines);
  const database: DatabaseNode | undefined = messaging?.databases?.find((candidate) => candidate.id === databaseId);
  const remoteDatabases = messaging?.remoteDatabases ?? [];
  const isRemote = database?.kind === 'remote';
  const unconnected = isRemote && !database?.remote_id;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(database?.name ?? '');
  const [description, setDescription] = useState(database?.description ?? '');
  const [adding, setAdding] = useState<{ access: DatabaseLink['access']; sessionId: string }>({ access: 'write', sessionId: '' });
  const [schema, setSchema] = useState<DatabaseSchema | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [sql, setSql] = useState('');
  const [result, setResult] = useState<DatabaseQueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [showLog, setShowLog] = useState(false);
  useEffect(() => { setName(database?.name ?? ''); setDescription(database?.description ?? ''); }, [database?.id, database?.name, database?.description]);
  useEffect(() => { setResult(null); setQueryError(null); setSchema(null); setOpen(null); setSql(''); }, [database?.id]);

  const loadSchema = useCallback(async () => {
    if (!databaseId || unconnected) { setSchema(null); return; }
    try { setSchema(await fetchDatabaseSchema(databaseId)); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }, [databaseId, unconnected]);
  // Reload the table details when the card's stats change (someone wrote to it).
  const stamp = database ? `${database.table_count}:${database.row_count}:${database.size_bytes}:${JSON.stringify(database.tables)}:${database.remote_id ?? ''}` : '';
  useEffect(() => { void loadSchema(); }, [loadSchema, stamp]);

  const candidates = useMemo(() => {
    if (!database) return [];
    return sessions.filter((session) => session.tab_id === database.tab_id && session.kind !== 'document'
      && !database.links.some((link) => link.session_id === session.id && link.access === adding.access));
  }, [database, sessions, adding.access]);

  if (!database) {
    return (
      <RightPanelFrame panel="database" title="Database" icon={<Database size={16} className="text-pink-300" />} widthClass="w-[390px]" resizable onClose={closeDatabase}>
        <p className="p-4 text-xs text-canvas-muted">This database no longer exists.</p>
      </RightPanelFrame>
    );
  }

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next && typeof next === 'object' && 'links' in next && 'tables' in next) upsertDatabase(next as DatabaseNode);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const patch = (value: DatabasePatch) => run(() => updateDatabase(database.id, value));
  const execute = async (text = sql) => {
    if (!text.trim() || running) return;
    setRunning(true);
    setQueryError(null);
    try {
      setResult(await runDatabaseQuery(database.id, text));
    } catch (err) {
      setResult(null);
      setQueryError(err instanceof Error ? err.message : String(err));
    } finally { setRunning(false); }
  };
  const preview = (table: string) => {
    const text = previewSql(table, isRemote ? database.remote?.engine ?? null : null);
    setSql(text);
    void execute(text);
  };
  const writers = database.links.filter((link) => link.access === 'write');
  const readers = database.links.filter((link) => link.access === 'read');

  const LinkList = ({ title, links, hint }: { title: string; links: DatabaseLink[]; hint: string }) => (
    <div>
      <p className={heading}>{title}</p>
      {links.length === 0 && <p className="text-[11px] text-canvas-muted/80">{hint}</p>}
      <ul className="space-y-0.5">
        {links.map((link) => (
          <li key={link.session_id} className="flex items-center gap-1.5 text-xs text-canvas-text" data-link-access={link.access}>
            <span className="truncate">{link.session_name}</span>
            <button type="button" className="ml-auto text-canvas-muted hover:text-rose-300" aria-label={`Unlink ${link.session_name}`} title="Unlink" disabled={busy}
              onClick={() => run(() => removeDatabaseLink(database.id, link.session_id))}><X size={12} /></button>
          </li>
        ))}
      </ul>
    </div>
  );

  const tables = schema?.tables ?? [];
  const remote = database.remote ?? null;
  const subtitle = isRemote
    ? (remote ? `${remote.engine_label} · ${remoteWhere(remote)}` : 'Remote · not connected')
    : `SQLite · ${database.table_count} table${database.table_count === 1 ? '' : 's'} · ${database.row_count.toLocaleString()} rows · ${formatBytes(database.size_bytes)}`;
  const readOnly = isRemote && (remote?.read_only ?? true);
  return (
    <RightPanelFrame
      panel="database"
      title={database.name}
      subtitle={subtitle}
      icon={isRemote ? <Cloud size={16} className="text-sky-300" /> : <Database size={16} className="text-pink-300" />}
      widthClass="w-[390px]"
      resizable
      onClose={closeDatabase}
    >
      <div className="space-y-3 p-3" data-database-panel={database.id}>
        {error && <p className="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-200">{error}</p>}
        <div className="space-y-1.5">
          <input className={input} aria-label="Database name" value={name} onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name !== database.name) void patch({ name }); }} />
          <textarea className={`${input} min-h-[44px]`} aria-label="Database description" placeholder="What this database holds (linked sessions see it)"
            value={description} onChange={(e) => setDescription(e.target.value)}
            onBlur={() => { if (description !== database.description) void patch({ description }); }} />
        </div>

        {isRemote && (
          <div className="space-y-1 rounded border border-sky-400/30 bg-sky-500/5 p-2" data-remote-connection>
            <div className="flex items-center gap-1">
              <p className={heading}>Connection</p>
              <button type="button" className="ml-auto text-[10px] text-sky-300 hover:underline" onClick={openMachines}>Manage in Machines</button>
            </div>
            <select className={input} aria-label="Remote connection" value={database.remote_id ?? ''} disabled={busy}
              onChange={(e) => void patch({ remoteId: e.target.value || null })}>
              <option value="">Choose a remote database…</option>
              {remoteDatabases.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.engine_label})</option>)}
            </select>
            {unconnected && <p className="text-[11px] text-amber-200">This node has no connection yet. Choose one above, or add one in Machines.</p>}
            {remote && (
              <p className="text-[10px] text-canvas-muted">
                {readOnly
                  ? 'Read only: everyone, writers too, can only read. For extra safety, use a login that can only read.'
                  : 'Writers and you can change data on this server. Use a login that can only do what sessions need.'}
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <LinkList title="Writers (read + write)" links={writers} hint="Draw a line from a session to the database." />
          <LinkList title="Readers (read only)" links={readers} hint="Draw a line from the database to a session." />
        </div>
        <div className="flex items-center gap-1">
          <select className={`${input} !w-24`} aria-label="Link access" value={adding.access} onChange={(e) => setAdding({ access: e.target.value as DatabaseLink['access'], sessionId: '' })}>
            <option value="write">Writer</option>
            <option value="read">Reader</option>
          </select>
          <select className={input} aria-label="Session to link" value={adding.sessionId} onChange={(e) => setAdding({ ...adding, sessionId: e.target.value })}>
            <option value="">Add a session…</option>
            {candidates.map((session) => <option key={session.id} value={session.id}>{session.name}</option>)}
          </select>
          <button type="button" className={smallButton} disabled={busy || !adding.sessionId}
            onClick={() => run(() => setDatabaseLink(database.id, adding.sessionId, adding.access)).then(() => setAdding({ ...adding, sessionId: '' }))}>Add</button>
        </div>

        <div>
          <div className="mb-1 flex items-center gap-1">
            <p className={heading}>Tables</p>
            <button type="button" className="ml-auto text-canvas-muted hover:text-canvas-text" aria-label="Refresh tables" title="Refresh" onClick={() => void loadSchema()}><RefreshCw size={11} /></button>
          </div>
          {tables.length === 0
            ? <p className="text-[11px] text-canvas-muted">{isRemote ? (unconnected ? 'Choose a connection to see its tables.' : 'No tables found.') : 'No tables yet. Create one below, or let a linked session create them.'}</p>
            : (
              <ul className="space-y-1">
                {tables.map((table) => (
                  <li key={table.name} className="rounded border border-canvas-border bg-canvas-bg/50" data-db-table={table.name}>
                    <div className="flex items-center gap-1.5 px-2 py-1">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs text-canvas-text" aria-expanded={open === table.name}
                        onClick={() => setOpen(open === table.name ? null : table.name)}>
                        {open === table.name ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span className="truncate font-mono">{table.name}</span>
                        {table.type === 'view' && <span className="text-[9px] uppercase text-canvas-muted">view</span>}
                      </button>
                      {table.rows !== null && <span className="text-[10px] text-canvas-muted">{table.rows.toLocaleString()} rows</span>}
                      <button type="button" className={smallButton} onClick={() => preview(table.name)} aria-label={`Show rows of ${table.name}`}>Rows</button>
                    </div>
                    {open === table.name && (
                      <div className="border-t border-canvas-border px-2 py-1 text-[11px]">
                        <ul className="font-mono">
                          {table.columns.map((column) => (
                            <li key={column.name} className="flex items-center gap-1.5">
                              {column.pk > 0 ? <KeyRound size={10} className="text-amber-300" aria-label="Primary key" /> : <span className="w-[10px]" />}
                              <span className="text-canvas-text">{column.name}</span>
                              <span className="text-canvas-muted">{column.type || 'ANY'}{column.notnull ? ' NOT NULL' : ''}</span>
                            </li>
                          ))}
                        </ul>
                        {table.indexes.length > 0 && (
                          <div className="mt-1">
                            <p className={heading}>Indexes</p>
                            <ul className="font-mono">
                              {table.indexes.map((index) => (
                                <li key={index.name} className="text-canvas-muted" data-db-index={index.name}>
                                  {index.name}{index.unique ? ' (unique)' : ''}: {index.columns.join(', ')}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
        </div>

        <div className="space-y-1">
          <p className={heading}>SQL</p>
          <textarea
            className={`${input} min-h-[80px] font-mono`}
            aria-label="SQL query"
            placeholder={'SELECT * FROM my_table LIMIT 20;\n(Ctrl+Enter to run)'}
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void execute(); } }}
            spellCheck={false}
          />
          <div className="flex items-center gap-2">
            <button type="button" className={`${smallButton} flex items-center gap-1`} disabled={running || !sql.trim()} onClick={() => void execute()}>
              <Play size={11} /> {running ? 'Running…' : 'Run'}
            </button>
            <span className="text-[10px] text-canvas-muted">{readOnly ? 'Read only.' : 'You can write here.'} Queries stop after 30 seconds.</span>
          </div>
          {queryError && <p className="whitespace-pre-wrap rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 font-mono text-[11px] text-rose-200" data-query-error>{queryError}</p>}
          {result && <Results result={result} />}
        </div>

        <div>
          <button type="button" className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-canvas-muted hover:text-canvas-text"
            onClick={() => setShowLog(!showLog)} aria-expanded={showLog}>
            {showLog ? <ChevronDown size={11} /> : <ChevronRight size={11} />} Recent queries ({database.queries.length})
          </button>
          {showLog && (
            <ul className="mt-1 space-y-1">
              {database.queries.map((entry) => (
                <li key={entry.id} className="rounded border border-canvas-border bg-canvas-bg/50 px-2 py-1">
                  <button type="button" className="block w-full truncate text-left font-mono text-[10px] text-canvas-text hover:text-pink-200" title="Put in the SQL box" onClick={() => setSql(entry.sql)}>{entry.sql}</button>
                  <p className={`text-[10px] ${entry.ok ? 'text-canvas-muted' : 'text-rose-300/90'}`}>{entry.by_name} · {relativeTime(entry.created_at)} · {entry.summary}</p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center gap-3">
          {!isRemote && (
            <a className="flex items-center gap-1 text-[11px] text-canvas-muted hover:text-canvas-text" href={databaseDownloadUrl(database.id)} download>
              <Download size={12} /> Download .sqlite
            </a>
          )}
          <button type="button" className="ml-auto flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-300" disabled={busy}
            onClick={() => {
              const question = isRemote
                ? `Remove "${database.name}" from the map? The database on the server is not touched.`
                : `Delete database "${database.name}" and all its data?`;
              if (window.confirm(question)) void run(async () => { await deleteDatabase(database.id); closeDatabase(); });
            }}>
            <Trash2 size={12} /> {isRemote ? 'Remove from map' : 'Delete database'}
          </button>
        </div>
      </div>
    </RightPanelFrame>
  );
}
