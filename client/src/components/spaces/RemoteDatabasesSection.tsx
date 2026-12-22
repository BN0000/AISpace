import React, { useState } from 'react';
import { Database, Loader2, MapPin, Pencil, Plug, Trash2 } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { checkRemoteDatabase, createRemoteDatabase, deleteRemoteDatabase, updateRemoteDatabase, type RemoteDatabaseInput } from '../../lib/api/api';
import type { RemoteAuth, RemoteDatabase, RemoteEngine, RemoteTls } from '../../types';

const button = 'rounded border border-canvas-border px-2 py-1 text-[11px] text-canvas-text hover:border-canvas-accent disabled:opacity-40';
const primary = 'rounded bg-canvas-accent px-2 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40';
const field = 'w-full min-w-0 rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-[11px] text-canvas-text focus:border-canvas-accent focus:outline-none';
const label = 'block space-y-0.5 text-[10px] text-canvas-muted';

export const ADD_REMOTE_DATABASE_EVENT = 'ai-space:add-remote-database';
export const DEFAULT_PORTS: Record<RemoteEngine, number> = { postgres: 5432, mysql: 3306, sqlserver: 1433 };
const ENGINES: { id: RemoteEngine; label: string }[] = [
  { id: 'postgres', label: 'PostgreSQL' },
  { id: 'mysql', label: 'MySQL / MariaDB' },
  { id: 'sqlserver', label: 'SQL Server / Azure SQL' },
];

/** Where a remote database lives, in one short line. */
export function remoteWhere(remote: { host: string; port: number | null; database_name: string }): string {
  return `${remote.host}${remote.port ? `:${remote.port}` : ''}${remote.database_name ? ` / ${remote.database_name}` : ''}`;
}

type Draft = {
  name: string; engine: RemoteEngine; host: string; port: string; database: string; username: string;
  auth: RemoteAuth; password: string; envVar: string; tls: RemoteTls; readOnly: boolean;
};

const emptyDraft: Draft = {
  name: '', engine: 'postgres', host: '', port: '', database: '', username: '', auth: 'password', password: '', envVar: '', tls: 'verify', readOnly: true,
};

function draftOf(remote: RemoteDatabase): Draft {
  return {
    name: remote.name, engine: remote.engine, host: remote.host, port: remote.port ? String(remote.port) : '', database: remote.database_name,
    username: remote.username, auth: remote.auth, password: '', envVar: remote.env_var ?? '', tls: remote.tls, readOnly: remote.read_only,
  };
}

function RemoteForm({ initial, editing, onSave, onCancel }: {
  initial: Draft; editing: RemoteDatabase | null; onSave: (input: RemoteDatabaseInput) => Promise<void>; onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const entraAllowed = draft.engine !== 'mysql';
  const submit = async () => {
    setSaving(true);
    try {
      await onSave({
        name: draft.name, engine: draft.engine, host: draft.host, port: draft.port.trim() ? Number(draft.port) : null, database: draft.database,
        username: draft.username, auth: draft.auth, tls: draft.tls, readOnly: draft.readOnly,
        ...(draft.auth === 'password' && draft.password ? { password: draft.password } : {}),
        ...(draft.auth === 'env' ? { envVar: draft.envVar } : {}),
      });
    } finally { setSaving(false); }
  };
  return (
    <form className="space-y-1.5 rounded-md border border-sky-400/30 bg-sky-500/5 p-2" data-remote-db-form
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className={label}>Name
        <input className={field} value={draft.name} onChange={(e) => set('name', e.target.value)} maxLength={80} placeholder="e.g. Orders (prod replica)" aria-label="Remote database name" required />
      </label>
      <label className={label}>Engine
        <select className={field} value={draft.engine} aria-label="Engine"
          onChange={(e) => { const engine = e.target.value as RemoteEngine; setDraft((current) => ({ ...current, engine, auth: engine === 'mysql' && current.auth === 'entra' ? 'password' : current.auth })); }}>
          {ENGINES.map((engine) => <option key={engine.id} value={engine.id}>{engine.label}</option>)}
        </select>
      </label>
      <div className="flex gap-1.5">
        <label className={`${label} flex-1`}>Host
          <input className={field} value={draft.host} onChange={(e) => set('host', e.target.value)} placeholder="db.example.com" aria-label="Host" required />
        </label>
        <label className={`${label} w-16`}>Port
          <input className={field} value={draft.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))} placeholder={String(DEFAULT_PORTS[draft.engine])} aria-label="Port" inputMode="numeric" />
        </label>
      </div>
      <label className={label}>Database
        <input className={field} value={draft.database} onChange={(e) => set('database', e.target.value)} placeholder="Database name" aria-label="Database" />
      </label>
      <label className={label}>Sign in with
        <select className={field} value={draft.auth} onChange={(e) => set('auth', e.target.value as RemoteAuth)} aria-label="Sign in with">
          <option value="password">User and password</option>
          <option value="env">User and a password from an environment variable</option>
          {entraAllowed && <option value="entra">Microsoft Entra (your az login)</option>}
          <option value="none">No password</option>
        </select>
      </label>
      {draft.auth !== 'none' && (draft.auth !== 'entra' || draft.engine === 'postgres') && (
        <label className={label}>User
          <input className={field} value={draft.username} onChange={(e) => set('username', e.target.value)} aria-label="User" autoComplete="off" />
        </label>
      )}
      {draft.auth === 'password' && (
        <label className={label}>Password
          <input className={field} type="password" value={draft.password} onChange={(e) => set('password', e.target.value)} aria-label="Password" autoComplete="new-password"
            placeholder={editing?.has_password ? 'Saved. Type to replace it.' : ''} required={!editing?.has_password} />
        </label>
      )}
      {draft.auth === 'env' && (
        <label className={label}>Environment variable
          <input className={field} value={draft.envVar} onChange={(e) => set('envVar', e.target.value)} placeholder="PG_PASSWORD" aria-label="Environment variable" />
        </label>
      )}
      <label className={label}>Encryption
        <select className={field} value={draft.tls} onChange={(e) => set('tls', e.target.value as RemoteTls)} aria-label="Encryption">
          <option value="verify">Encrypted, check the certificate</option>
          <option value="require">Encrypted, trust any certificate</option>
          <option value="off">Not encrypted (local servers only)</option>
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-[11px] text-canvas-text">
        <input type="checkbox" checked={draft.readOnly} onChange={(e) => set('readOnly', e.target.checked)} aria-label="Read only" />
        Read only (recommended)
      </label>
      {!draft.readOnly && <p className="text-[10px] text-amber-300/90">Sessions linked as writers can change data on this server.</p>}
      <div className="flex justify-end gap-1.5 pt-0.5">
        <button type="button" className={button} onClick={onCancel}>Cancel</button>
        <button type="submit" className={primary} disabled={saving}>{saving ? 'Saving…' : editing ? 'Save' : 'Add'}</button>
      </div>
    </form>
  );
}

function RemoteRow({ remote, onEdit, onError }: { remote: RemoteDatabase; onEdit: () => void; onError: (error: unknown) => void }) {
  const [busy, setBusy] = useState<'check' | 'remove' | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const ok = result ? result.ok : remote.last_check_ok;
  const message = result?.message ?? remote.last_check_message;
  const dot = ok === true ? 'bg-emerald-400' : ok === false ? 'bg-rose-400' : 'bg-canvas-muted/60';
  const check = async () => {
    setBusy('check');
    try { setResult((await checkRemoteDatabase(remote.id)).check); } catch (error) { onError(error); } finally { setBusy(null); }
  };
  const remove = async () => {
    const used = remote.node_count > 0 ? ` ${remote.node_count} map node${remote.node_count === 1 ? '' : 's'} use it; they stay on the map until you choose another connection.` : '';
    if (!window.confirm(`Remove "${remote.name}" and its saved password?${used} The database itself is not touched.`)) return;
    setBusy('remove');
    try { await deleteRemoteDatabase(remote.id); } catch (error) { onError(error); setBusy(null); }
  };
  return (
    <li className="space-y-1 rounded-md border border-canvas-border bg-canvas-bg/50 p-2" data-remote-db={remote.name}>
      <div className="flex items-center gap-1.5">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} title={message ?? 'Not tested yet'} data-remote-status={ok === true ? 'ok' : ok === false ? 'failed' : 'unknown'} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-canvas-text">{remote.name}</span>
        {remote.read_only && <span className="rounded bg-sky-500/15 px-1 text-[9px] uppercase text-sky-200">read only</span>}
        <button type="button" className="p-0.5 text-canvas-muted hover:text-canvas-text" aria-label={`Edit ${remote.name}`} title="Edit" onClick={onEdit}><Pencil size={11} /></button>
        <button type="button" className="p-0.5 text-canvas-muted hover:text-rose-300" aria-label={`Remove ${remote.name}`} title="Remove" disabled={busy !== null} onClick={() => void remove()}><Trash2 size={11} /></button>
      </div>
      <p className="truncate text-[10px] text-canvas-muted" title={remoteWhere(remote)}>{remote.engine_label} · {remoteWhere(remote)}</p>
      {message && <p className={`line-clamp-2 text-[10px] ${ok ? 'text-emerald-300/90' : 'text-rose-300/90'}`} data-remote-check>{message}</p>}
      <div className="flex gap-1.5">
        <button type="button" className={`${button} flex items-center gap-1`} disabled={busy !== null} onClick={() => void check()}>
          {busy === 'check' ? <Loader2 size={11} className="animate-spin" /> : <Plug size={11} />} Test
        </button>
        <button type="button" className={`${button} flex items-center gap-1`} title="Put it on the current map, so sessions can link to it"
          onClick={() => window.dispatchEvent(new CustomEvent(ADD_REMOTE_DATABASE_EVENT, { detail: { id: remote.id, name: remote.name } }))}>
          <MapPin size={11} /> Add to map
        </button>
      </div>
    </li>
  );
}

/** Database servers that already exist, defined once and used from any map. */
export default function RemoteDatabasesSection({ onError }: { onError: (error: unknown) => void }) {
  const remotes = useStore((state) => state.messaging?.remoteDatabases) ?? [];
  const [form, setForm] = useState<{ editing: RemoteDatabase | null } | null>(null);
  const store = remotes[0]?.secret_store;
  const save = async (input: RemoteDatabaseInput) => {
    try {
      if (form?.editing) await updateRemoteDatabase(form.editing.id, input);
      else await createRemoteDatabase(input);
      setForm(null);
    } catch (error) { onError(error); }
  };
  return (
    <section className="space-y-2" data-remote-databases>
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-canvas-muted"><Database size={11} /> Remote databases</h3>
        {!form && <button type="button" className={button} onClick={() => setForm({ editing: null })}>Add</button>}
      </div>
      {form && (
        <RemoteForm key={form.editing?.id ?? 'new'} initial={form.editing ? draftOf(form.editing) : emptyDraft} editing={form.editing}
          onSave={save} onCancel={() => setForm(null)} />
      )}
      {remotes.length === 0 && !form ? (
        <p className="text-[11px] text-canvas-muted">None yet. Add a PostgreSQL, MySQL or SQL Server database you already have, then put it on a map.</p>
      ) : (
        <ul className="space-y-1.5">
          {remotes.map((remote) => (
            <RemoteRow key={remote.id} remote={remote} onError={onError} onEdit={() => setForm({ editing: remote })} />
          ))}
        </ul>
      )}
      <p className="text-[10px] text-canvas-muted">
        Passwords stay in {store ?? 'a safe store on this computer'}; sessions and the browser never see them. Sessions use a database through its node on the map.
      </p>
    </section>
  );
}
