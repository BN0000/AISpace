import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { getDb } from '../../db/db';
import { MarkdownFileError } from './markdown-files';
import { runOsascript } from '../../system/mac-gui';

/**
 * Markdown documents can follow a file in a local repository.
 *
 * "working" mode mirrors the file on disk (whatever is checked out, including
 * unsaved-to-git edits). "remote" mode periodically fetches the upstream branch
 * and reads the file from it with `git show`, so the user's checkout is never
 * modified. AI Space never writes to the followed file.
 */
export type DocumentSourceMode = 'working' | 'remote';

const MAX_BYTES = 64 * 1024;
const WATCH_INTERVAL_MS = 2000;
export const REMOTE_POLL_MS = 5 * 60 * 1000;
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';

interface SourceRow {
  session_id: string;
  content: string;
  source_path: string | null;
  source_mode: DocumentSourceMode | null;
  source_repo: string | null;
  source_branch: string | null;
  source_hash: string | null;
  source_error: string | null;
}

type Watch = { stop: () => void };
const watches = new Map<string, Watch>();
const inFlight = new Map<string, Promise<boolean>>();
let changeListener: (documentId: string) => void = () => {};

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const { CLI_MANAGER_CAPABILITY_TOKEN: _capability, ...base } = process.env;
    execFile(command, args, {
      cwd, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
      env: { ...base, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env },
    }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || error.message).trim().split('\n').slice(-3).join(' ').slice(0, 400)));
      else resolve(stdout);
    });
  });
}

const git = (args: string[], cwd: string, env?: NodeJS.ProcessEnv, timeout?: number) => run('git', args, cwd, env, timeout);

function validateText(buffer: Buffer): string {
  if (buffer.length > MAX_BYTES) throw new MarkdownFileError(413, 'The followed file is larger than 64 KB.');
  if (buffer.includes(0)) throw new MarkdownFileError(415, 'The followed file contains binary data.');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw new MarkdownFileError(415, 'The followed file is not valid UTF-8 text.'); }
}

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export function validateSourcePath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0')) {
    throw new MarkdownFileError(400, 'Enter the full path of a Markdown file.');
  }
  const expanded = value.trim().replace(/^~(?=$|[\\/])/, process.env.HOME ?? '~');
  if (!path.isAbsolute(expanded)) throw new MarkdownFileError(400, 'Use a full (absolute) path to the Markdown file.');
  if (!/\.(md|markdown)$/i.test(expanded)) throw new MarkdownFileError(400, 'Choose a .md or .markdown file.');
  let real: string;
  try { real = fs.realpathSync(expanded); }
  catch { throw new MarkdownFileError(404, 'That file does not exist.'); }
  if (!fs.statSync(real).isFile()) throw new MarkdownFileError(400, 'That path is not a regular file.');
  return real;
}

interface RepoInfo { root: string; relative: string; branch: string | null; upstream: string | null }

async function repoInfo(file: string): Promise<RepoInfo | null> {
  let root: string;
  try { root = fs.realpathSync((await git(['rev-parse', '--show-toplevel'], path.dirname(file), undefined, 10_000)).trim()); }
  catch { return null; }
  const relative = path.relative(root, file).split(path.sep).join('/');
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], root).catch(() => '')).trim();
  const upstream = (await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], root).catch(() => '')).trim();
  return { root, relative, branch: branch && branch !== 'HEAD' ? branch : null, upstream: upstream || null };
}

/** Azure DevOps remotes need a bearer token when Git has no non-interactive credential helper. */
async function adoAuthEnv(root: string, remote: string): Promise<NodeJS.ProcessEnv | null> {
  let origin: string;
  try {
    const url = new URL((await git(['remote', 'get-url', remote], root)).trim());
    const host = url.hostname.toLowerCase();
    const ado = host === 'dev.azure.com' || host.endsWith('.dev.azure.com') || host.endsWith('.visualstudio.com');
    if (url.protocol !== 'https:' || !ado) return null;
    origin = `https://${url.host}/`;
  } catch { return null; }
  const token = (await run('az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '--query', 'accessToken', '-o', 'tsv'], root)
    .catch(() => '')).trim();
  if (!token) return null;
  // Scoped to the Azure DevOps host and passed through the environment, so the token
  // is never sent elsewhere and never appears in the process list.
  return {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `http.${origin}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Bearer ${token}`,
    GIT_CONFIG_KEY_1: `credential.${origin}.helper`, GIT_CONFIG_VALUE_1: '',
  };
}

async function fetchUpstream(root: string, upstream: string): Promise<void> {
  const [remote, ...rest] = upstream.split('/');
  const branch = rest.join('/');
  const args = ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`];
  try {
    await git(args, root, undefined, 60_000);
  } catch (error) {
    const env = await adoAuthEnv(root, remote);
    if (!env) throw error;
    await git(args, root, env, 60_000);
  }
}

async function readSource(row: SourceRow): Promise<{ content: string; commit: string | null; branch: string | null; repo: string | null }> {
  const file = row.source_path!;
  if (row.source_mode === 'remote') {
    const info = await repoInfo(file);
    if (!info) throw new MarkdownFileError(409, 'The followed file is no longer inside a Git repository.');
    const followed = row.source_branch ?? info.upstream;
    if (!followed) throw new MarkdownFileError(409, `Branch ${info.branch ?? '(detached)'} has no upstream to follow. Use "Working copy" mode or name a remote branch.`);
    await fetchUpstream(info.root, followed);
    const raw = await git(['show', `${followed}:${info.relative}`], info.root).catch(() => {
      throw new MarkdownFileError(404, `${info.relative} does not exist on ${followed}.`);
    });
    const commit = (await git(['rev-parse', '--short', followed], info.root)).trim();
    return { content: validateText(Buffer.from(raw, 'utf8')), commit, branch: followed, repo: info.root };
  }
  let buffer: Buffer;
  try { buffer = await fs.promises.readFile(file); }
  catch { throw new MarkdownFileError(404, 'The followed file was moved or deleted. The last synced content is kept.'); }
  const content = validateText(buffer);
  const info = await repoInfo(file);
  const commit = info ? (await git(['log', '-1', '--format=%h', '--', info.relative], info.root).catch(() => '')).trim() || null : null;
  return { content, commit, branch: info?.branch ?? null, repo: info?.root ?? null };
}

function sourceRow(documentId: string): SourceRow | undefined {
  return getDb().prepare(`SELECT session_id, content, source_path, source_mode, source_repo, source_branch, source_hash, source_error
    FROM markdown_documents WHERE session_id = ?`).get(documentId) as SourceRow | undefined;
}

/** Re-read the followed file. Returns true when the document or its sync status changed. */
export function syncDocumentSource(documentId: string): Promise<boolean> {
  const pending = inFlight.get(documentId);
  if (pending) return pending;
  const job = (async () => {
    const row = sourceRow(documentId);
    if (!row?.source_path) { stopDocumentSource(documentId); return false; }
    const now = new Date().toISOString();
    try {
      const next = await readSource(row);
      const current = sourceRow(documentId);
      if (current?.source_path !== row.source_path || current.source_mode !== row.source_mode) return false;
      const contentHash = hash(next.content);
      const changed = contentHash !== current.source_hash || next.content !== current.content;
      getDb().prepare(`UPDATE markdown_documents SET
          content = CASE WHEN ? THEN ? ELSE content END,
          version = CASE WHEN ? THEN version + 1 ELSE version END,
          updated_at = CASE WHEN ? THEN ? ELSE updated_at END,
          source_hash = ?, source_commit = ?, source_branch = ?, source_repo = ?, source_synced_at = ?, source_error = NULL
        WHERE session_id = ?`)
        .run(changed ? 1 : 0, next.content, changed ? 1 : 0, changed ? 1 : 0, now,
          contentHash, next.commit, next.branch, next.repo, now, documentId);
      if (changed || current.source_error) changeListener(documentId);
      return changed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const current = sourceRow(documentId);
      if (!current?.source_path) return false;
      getDb().prepare('UPDATE markdown_documents SET source_error = ?, source_synced_at = ? WHERE session_id = ?')
        .run(message, now, documentId);
      if (current.source_error !== message) {
        console.error(`[documents] Source sync failed for ${documentId}:`, message);
        changeListener(documentId);
      }
      return false;
    }
  })().finally(() => inFlight.delete(documentId));
  inFlight.set(documentId, job);
  return job;
}

function watchDocumentSource(documentId: string): void {
  stopDocumentSource(documentId);
  const row = sourceRow(documentId);
  if (!row?.source_path) return;
  if (row.source_mode === 'remote') {
    const timer = setInterval(() => { void syncDocumentSource(documentId); }, REMOTE_POLL_MS);
    timer.unref();
    watches.set(documentId, { stop: () => clearInterval(timer) });
    return;
  }
  const file = row.source_path;
  // Polling survives editors and `git checkout` replacing the file atomically.
  const listener = () => { void syncDocumentSource(documentId); };
  fs.watchFile(file, { interval: WATCH_INTERVAL_MS, persistent: false }, listener);
  watches.set(documentId, { stop: () => fs.unwatchFile(file, listener) });
}

export function stopDocumentSource(documentId: string): void {
  watches.get(documentId)?.stop();
  watches.delete(documentId);
}

export async function linkDocumentSource(documentId: string, value: unknown): Promise<void> {
  if (!value || typeof value !== 'object') throw new MarkdownFileError(400, 'A file path is required.');
  const input = value as Record<string, unknown>;
  const file = validateSourcePath(input.path);
  const mode: DocumentSourceMode = input.mode === undefined ? 'working' : input.mode === 'working' || input.mode === 'remote'
    ? input.mode : (() => { throw new MarkdownFileError(400, 'mode must be "working" or "remote".'); })();
  if (!sourceRow(documentId)) throw new MarkdownFileError(404, 'Markdown document not found');
  const branch = input.branch === undefined || input.branch === null || input.branch === '' ? null
    : typeof input.branch === 'string' && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._\/-]+$/.test(input.branch) && !input.branch.includes('..')
      ? input.branch : (() => { throw new MarkdownFileError(400, 'Name the remote branch like origin/main.'); })();
  const info = await repoInfo(file);
  if (mode === 'remote' && !info) {
    throw new MarkdownFileError(409, 'Remote mode needs a file inside a Git repository. Use "Working copy" mode for other files.');
  }
  if (mode === 'remote' && !branch && !info?.upstream) {
    throw new MarkdownFileError(409, `Branch ${info?.branch ?? '(detached)'} has no upstream. Name the remote branch to follow, like origin/main.`);
  }
  const next = await readSource({ ...sourceRow(documentId)!, source_path: file, source_mode: mode, source_branch: mode === 'remote' ? branch : null });
  const now = new Date().toISOString();
  getDb().prepare(`UPDATE markdown_documents SET content = ?, version = version + 1, updated_at = ?,
      source_path = ?, source_mode = ?, source_repo = ?, source_branch = ?, source_commit = ?, source_hash = ?,
      source_synced_at = ?, source_error = NULL
    WHERE session_id = ?`)
    .run(next.content, now, file, mode, next.repo, next.branch, next.commit, hash(next.content), now, documentId);
  watchDocumentSource(documentId);
}

export function unlinkDocumentSource(documentId: string): void {
  stopDocumentSource(documentId);
  getDb().prepare(`UPDATE markdown_documents SET source_path = NULL, source_mode = NULL, source_repo = NULL,
      source_branch = NULL, source_commit = NULL, source_hash = NULL, source_synced_at = NULL, source_error = NULL
    WHERE session_id = ?`).run(documentId);
}

/** Resume following every linked file after a restart, and refresh each once. */
export function startDocumentSources(onChange: (documentId: string) => void): void {
  changeListener = onChange;
  const rows = getDb().prepare('SELECT session_id FROM markdown_documents WHERE source_path IS NOT NULL').all() as { session_id: string }[];
  for (const { session_id } of rows) {
    watchDocumentSource(session_id);
    void syncDocumentSource(session_id);
  }
}

export function setDocumentSourceListener(onChange: (documentId: string) => void): void {
  changeListener = onChange;
}

export function stopAllDocumentSources(): void {
  for (const id of [...watches.keys()]) stopDocumentSource(id);
}

/** Native macOS file chooser shown in front of the browser. Returns null when cancelled. */
export async function pickMarkdownFile(): Promise<string | null> {
  if (process.platform !== 'darwin') throw new MarkdownFileError(501, 'The file chooser is available on macOS only. Paste the full path instead.');
  const script = 'tell application (path to frontmost application as text) to POSIX path of (choose file with prompt "Choose a Markdown file to follow")';
  try {
    const { CLI_MANAGER_CAPABILITY_TOKEN: _capability, ...env } = process.env;
    return (await runOsascript(['-e', script], { cwd: process.env.HOME ?? '/', env, timeout: 10 * 60 * 1000 })).trim() || null;
  } catch (error) {
    if (/-128|User canceled/i.test(error instanceof Error ? error.message : '')) return null;
    throw new MarkdownFileError(500, 'The file chooser could not be opened. Paste the full path instead.');
  }
}
