import { execFile, spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDb } from '../db/db';
import {
  MachineError, buildPairing, createMachine, getMachine, isMachineOnline, markMachineOffline, resetMachineSecret,
} from './machines';
import { dataRoot } from '../db/data-root';

/**
 * GitHub Codespaces as AI Space machines. A codespace is a normal remote
 * machine, but AI Space connects it by itself: it opens `gh codespace ssh`
 * with a reverse port forward to the local gateway and runs the AI Space
 * runner inside the codespace. No Dev Tunnel and no copy-paste command.
 *
 * The link starts when work arrives (or the user clicks Connect) and closes
 * after a quiet spell, so GitHub's idle timeout can stop the codespace.
 */

export type CodespaceLinkState = 'off' | 'connecting' | 'online' | 'error';

export interface CodespaceView {
  name: string;
  displayName: string | null;
  repository: string | null;
  /** Where the repository is checked out inside the codespace. */
  repoPath: string;
  /** GitHub's state for the codespace (Available, Shutdown, Starting...), when known. */
  state: string | null;
  branch: string | null;
  /** Opens the codespace in VS Code for the web. */
  webUrl: string;
  link: CodespaceLinkState;
  error: string | null;
}

export interface CodespaceSummary {
  name: string;
  displayName: string | null;
  repository: string | null;
  state: string | null;
  branch: string | null;
  machineType: string | null;
  lastUsedAt: string | null;
  webUrl: string;
  /** The AI Space machine already using this codespace. */
  machineId: string | null;
}

interface CodespaceRow {
  machine_id: string;
  codespace_name: string;
  display_name: string | null;
  repository: string | null;
  repo_path: string;
  created_at: string;
}

interface Link {
  machineId: string;
  child: ChildProcess | null;
  state: CodespaceLinkState;
  error: string | null;
  /** The user or waiting work wants it connected; a drop reconnects. */
  wanted: boolean;
  failures: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  output: string;
  quietSince: number;
  /** A connect is getting ready (between the start of openLink and spawning gh). */
  opening: boolean;
}

interface Config {
  gatewayPort: () => number | null;
  onChange: () => void;
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MAX_FAILURES = 4;
const LIST_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 10 * 60_000;
const CHECK_OUTPUT_CHARS = 4000;
/** A codespace may take a few minutes to start, so its runs wait longer to be picked up. */
export const CODESPACE_CLAIM_TIMEOUT_MS = 6 * 60_000;

let config: Config = { gatewayPort: () => null, onChange: () => {} };
const links = new Map<string, Link>();
const known = new Map<string, { state: string | null; branch: string | null }>();
let idleTimer: ReturnType<typeof setInterval> | null = null;
let cachedToken: { value: string; at: number } | null = null;

export class CodespaceError extends MachineError {}

function idleMs(): number {
  const minutes = Number(process.env.AI_SPACE_CODESPACE_IDLE_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 20) * 60_000;
}

function ghPath(): string {
  return process.env.AI_SPACE_GH || 'gh';
}

function dataDir(): string {
  return dataRoot();
}

export function configureCodespaces(next: Partial<Config>): void {
  config = { ...config, ...next };
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = setInterval(closeIdleLinks, Math.max(1_000, Math.min(30_000, idleMs() / 3)));
  idleTimer.unref?.();
}

export function webUrl(name: string): string {
  return `https://${name}.github.dev/`;
}

function defaultRepoPath(repository: string | null): string {
  const repo = repository?.split('/').pop()?.replace(/[^A-Za-z0-9._-]/g, '');
  return repo ? `/workspaces/${repo}` : '/workspaces';
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// ---------------------------------------------------------------------------
// Running gh
// ---------------------------------------------------------------------------

/** gh's token, read once with the user's own settings (it may live in the keychain). */
function ghToken(): Promise<string | null> {
  if (process.env.GH_TOKEN) return Promise.resolve(process.env.GH_TOKEN);
  if (cachedToken && Date.now() - cachedToken.at < 10 * 60_000) return Promise.resolve(cachedToken.value);
  return new Promise((resolve) => {
    execFile(ghPath(), ['auth', 'token'], { timeout: 15_000 }, (error, stdout) => {
      const value = stdout?.toString().trim();
      if (error || !value) return resolve(null);
      cachedToken = { value, at: Date.now() };
      resolve(value);
    });
  });
}

/**
 * gh runs with its own home folder, so it keeps its own codespace SSH key
 * there. Its settings and sign-in still come from the user's gh.
 */
async function ghEnv(): Promise<NodeJS.ProcessEnv> {
  const home = path.join(dataDir(), 'codespaces-home');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const { CLI_MANAGER_CAPABILITY_TOKEN: _capability, ...env } = process.env;
  const token = await ghToken();
  return {
    ...env,
    HOME: home,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR || path.join(os.homedir(), '.config', 'gh'),
    ...(token ? { GH_TOKEN: token } : {}),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    NO_COLOR: '1',
  };
}

function friendlyGhError(text: string): string {
  const clean = text.split('\n').map((line) => line.trim()).filter((line) => line && !/^manpath:/.test(line)).join(' ');
  if (/ENOENT|not found|command not found/i.test(clean) && /\bgh\b/.test(clean)) {
    return 'The GitHub CLI (gh) is not installed on this computer. Install it (brew install gh) and sign in with: gh auth login -s codespace';
  }
  if (/codespace.*scope|scope.*codespace|HTTP 403/i.test(clean)) {
    return 'gh needs the "codespace" permission. Run: gh auth refresh -h github.com -s codespace';
  }
  if (/auth login|HTTP 401|Requires authentication/i.test(clean)) {
    return 'gh is not signed in. Run: gh auth login -s codespace';
  }
  return clean.slice(-500) || 'gh failed.';
}

async function runGh(args: string[], timeout = LIST_TIMEOUT_MS): Promise<string> {
  const env = await ghEnv();
  return new Promise((resolve, reject) => {
    execFile(ghPath(), args, { env, timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gh: command not found' : `${stderr || ''} ${error.message}`;
        reject(new CodespaceError(friendlyGhError(detail), 502));
        return;
      }
      resolve(stdout.toString());
    });
  });
}

// ---------------------------------------------------------------------------
// Listing and adding codespaces
// ---------------------------------------------------------------------------

function rows(): CodespaceRow[] {
  return getDb().prepare('SELECT * FROM machine_codespaces ORDER BY created_at').all() as CodespaceRow[];
}

function rowFor(machineId: string): CodespaceRow | undefined {
  return getDb().prepare('SELECT * FROM machine_codespaces WHERE machine_id = ?').get(machineId) as CodespaceRow | undefined;
}

export async function listCodespaces(): Promise<CodespaceSummary[]> {
  const text = await runGh(['codespace', 'list', '--json', 'name,displayName,repository,state,gitStatus,machineName,lastUsedAt']);
  let parsed: unknown;
  try { parsed = JSON.parse(text || '[]'); } catch { throw new CodespaceError('gh returned something unexpected.', 502); }
  if (!Array.isArray(parsed)) return [];
  const linked = new Map(rows().map((row) => [row.codespace_name, row.machine_id]));
  const result: CodespaceSummary[] = [];
  for (const item of parsed as Array<Record<string, any>>) {
    if (typeof item?.name !== 'string' || !NAME_PATTERN.test(item.name)) continue;
    const branch = typeof item.gitStatus?.ref === 'string' ? item.gitStatus.ref : null;
    const state = typeof item.state === 'string' ? item.state : null;
    known.set(item.name, { state, branch });
    result.push({
      name: item.name,
      displayName: typeof item.displayName === 'string' && item.displayName ? item.displayName : null,
      repository: typeof item.repository === 'string' ? item.repository : null,
      state,
      branch,
      machineType: typeof item.machineName === 'string' ? item.machineName : null,
      lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : null,
      webUrl: webUrl(item.name),
      machineId: linked.get(item.name) ?? null,
    });
  }
  config.onChange();
  return result;
}

/** Makes an AI Space machine for one of the user's codespaces, or returns the one it already has. */
export async function addCodespace(name: unknown): Promise<string> {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw new CodespaceError('Pick a codespace by its name.');
  const existing = getDb().prepare('SELECT machine_id FROM machine_codespaces WHERE codespace_name = ?').get(name) as { machine_id: string } | undefined;
  if (existing) return existing.machine_id;
  const found = (await listCodespaces()).find((item) => item.name === name);
  if (!found) throw new CodespaceError(`No codespace named "${name}" in your GitHub account.`, 404);
  const label = `Codespace ${(found.displayName || found.repository?.split('/').pop() || name)}`.slice(0, 80);
  const { machine } = createMachine(label);
  getDb().prepare(`
    INSERT INTO machine_codespaces (machine_id, codespace_name, display_name, repository, repo_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(machine.id, name, found.displayName, found.repository, defaultRepoPath(found.repository), new Date().toISOString());
  config.onChange();
  return machine.id;
}

export function isCodespaceMachine(machineId: string | null | undefined): boolean {
  return !!machineId && !!rowFor(machineId);
}

export function codespaceView(machineId: string): CodespaceView | null {
  const row = rowFor(machineId);
  if (!row) return null;
  const link = links.get(machineId);
  // Only a link AI Space holds right now counts; a runner from an old link is on its way out.
  const online = !!link?.child && isMachineOnline(machineId);
  const facts = known.get(row.codespace_name);
  return {
    name: row.codespace_name,
    displayName: row.display_name,
    repository: row.repository,
    repoPath: row.repo_path,
    state: online ? 'Available' : facts?.state ?? null,
    branch: facts?.branch ?? null,
    webUrl: webUrl(row.codespace_name),
    link: online ? 'online' : link?.state === 'online' ? 'connecting' : link?.state ?? 'off',
    error: online ? null : link?.error ?? null,
  };
}

// ---------------------------------------------------------------------------
// The link: gh codespace ssh + reverse forward + runner
// ---------------------------------------------------------------------------

function linkFor(machineId: string): Link {
  let link = links.get(machineId);
  if (!link) {
    link = { machineId, child: null, state: 'off', error: null, wanted: false, failures: 0, retryTimer: null, output: '', quietSince: Date.now(), opening: false };
    links.set(machineId, link);
  }
  return link;
}

function randomPort(): number {
  return 40_000 + Math.floor(Math.random() * 9_000) * 2;
}

/** The script that runs inside the codespace: fetch the runner through the forward and start it. */
export function remoteScript(machineId: string, secret: string, remotePort: number, repoPath: string): string {
  const machine = getMachine(machineId);
  const url = `http://127.0.0.1:${remotePort}`;
  const { code } = buildPairing(machine?.name ?? 'Codespace', secret, url, null, true);
  const home = `$HOME/.ai-space-runner/cs-${machineId.slice(0, 8)}`;
  return [
    'set -e',
    `R="$HOME/.ai-space-runner"; H="${home}"; mkdir -p "$H"`,
    // A runner left from an earlier link would hold the ports and the old key.
    'if [ -f "$H/runner.pid" ]; then kill "$(cat "$H/runner.pid")" 2>/dev/null || true; fi',
    'command -v node >/dev/null || { echo "AI_SPACE_ERROR: Node.js is not installed in this codespace." >&2; exit 3; }',
    'command -v copilot >/dev/null || echo "AI_SPACE_WARNING: the GitHub Copilot CLI is not installed in this codespace (npm i -g @github/copilot)." >&2',
    // The key goes through a private file so it never shows in the process list.
    `(umask 077; printf '%s\\n' ${shellQuote(`Authorization: Bearer ${secret}`)} > "$H/auth-header")`,
    `S=0; curl -fsS --retry 5 --retry-connrefused --retry-delay 2 -H @"$H/auth-header" ${shellQuote(`${url}/runner/script`)} -o "$R/ai-space-runner.mjs" || S=$?`,
    'rm -f "$H/auth-header"; [ "$S" = 0 ] || exit "$S"',
    `cd ${shellQuote(repoPath)} 2>/dev/null || cd "$HOME"`,
    'echo $$ > "$H/runner.pid"',
    `exec env AI_SPACE_RUNNER_HOME="$H" node "$R/ai-space-runner.mjs" pair ${code} --api-port ${remotePort + 1}`,
  ].join('\n');
}

function setState(link: Link, state: CodespaceLinkState, error: string | null = null): void {
  if (link.state === state && link.error === error) return;
  link.state = state;
  link.error = error;
  config.onChange();
}

function lastError(output: string): string {
  const marked = /AI_SPACE_ERROR: (.+)/.exec(output)?.[1];
  if (marked) return marked.trim();
  const lines = output.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^manpath:|^Connection to .* closed/.test(line) && !/^\[\d{4}-/.test(line));
  return friendlyGhError(lines.slice(-4).join('\n')) || 'The connection to the codespace closed.';
}

async function openLink(link: Link): Promise<void> {
  const row = rowFor(link.machineId);
  const gateway = config.gatewayPort();
  if (!row) { setState(link, 'error', 'This machine is not a codespace.'); return; }
  if (!gateway) { setState(link, 'error', 'The remote machine gateway is not running on this computer.'); return; }
  if (link.child || link.opening) return;
  link.opening = true;
  setState(link, 'connecting');
  let env: NodeJS.ProcessEnv;
  try { env = await ghEnv(); } catch (error) { link.opening = false; setState(link, 'error', String(error)); return; }
  link.opening = false;
  if (!link.wanted || link.child) return;
  const remotePort = randomPort();
  const { secret } = resetMachineSecret(link.machineId);
  const script = remoteScript(link.machineId, secret, remotePort, row.repo_path);
  // The script (with the machine key) goes over stdin, so it is not in this computer's process list.
  const args = [
    'codespace', 'ssh', '-c', row.codespace_name, '--',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=4',
    '-R', `${remotePort}:127.0.0.1:${gateway}`,
    'bash -l -s',
  ];
  console.log(`[codespaces] Connecting ${row.codespace_name} (machine ${link.machineId.slice(0, 8)})`);
  const child = spawn(ghPath(), args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin?.on('error', () => {});
  child.stdin?.end(`${script}\n`);
  link.child = child;
  link.output = '';
  link.quietSince = Date.now();
  const keep = (chunk: Buffer) => {
    const text = chunk.toString();
    link.output = (link.output + text).slice(-8000);
    if (/Connected to AI Space as/.test(text)) {
      link.failures = 0;
      known.set(row.codespace_name, { ...(known.get(row.codespace_name) ?? { branch: null }), state: 'Available' });
      setState(link, 'online');
    }
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.once('error', (error) => {
    link.output += `\n${(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gh: command not found' : error.message}`;
  });
  child.once('close', (code) => {
    if (link.child !== child) return;
    link.child = null;
    markMachineOffline(link.machineId);
    if (!link.wanted) { setState(link, 'off'); return; }
    link.failures++;
    const error = lastError(link.output);
    console.log(`[codespaces] Link to ${row.codespace_name} closed (exit ${code}): ${error}`);
    if (link.failures >= MAX_FAILURES) {
      link.wanted = false;
      setState(link, 'error', error);
      return;
    }
    setState(link, 'connecting', error);
    const delay = Math.min(60_000, 3_000 * 2 ** (link.failures - 1));
    link.retryTimer = setTimeout(() => { link.retryTimer = null; if (link.wanted) void openLink(link); }, delay);
    link.retryTimer.unref?.();
  });
}

/** Connects the codespace (starting it if it is stopped). Safe to call again. */
export function connectCodespace(machineId: string): CodespaceView {
  if (!rowFor(machineId)) throw new CodespaceError('Codespace machine not found.', 404);
  const link = linkFor(machineId);
  link.quietSince = Date.now();
  if (!link.wanted) link.failures = 0;
  link.wanted = true;
  if (!link.child && !link.retryTimer && !link.opening) void openLink(link);
  return codespaceView(machineId)!;
}

export function disconnectCodespace(machineId: string): void {
  const link = links.get(machineId);
  if (!link) return;
  link.wanted = false;
  if (link.retryTimer) { clearTimeout(link.retryTimer); link.retryTimer = null; }
  const child = link.child;
  if (child) {
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 5_000).unref?.();
  } else {
    setState(link, 'off');
  }
}

/** Closes the link and asks GitHub to stop the codespace, so it stops costing. */
export async function stopCodespace(machineId: string): Promise<CodespaceView> {
  const row = rowFor(machineId);
  if (!row) throw new CodespaceError('Codespace machine not found.', 404);
  disconnectCodespace(machineId);
  await runGh(['codespace', 'stop', '-c', row.codespace_name], STOP_TIMEOUT_MS);
  known.set(row.codespace_name, { ...(known.get(row.codespace_name) ?? { branch: null }), state: 'Shutdown' });
  config.onChange();
  return codespaceView(machineId)!;
}

/** Work arrived for an offline codespace: connect it. True when the work should wait for it. */
export function wakeCodespace(machineId: string): boolean {
  if (!rowFor(machineId)) return false;
  connectCodespace(machineId);
  return true;
}

export function forgetCodespace(machineId: string): void {
  disconnectCodespace(machineId);
  links.delete(machineId);
  getDb().prepare('DELETE FROM machine_codespaces WHERE machine_id = ?').run(machineId);
}

/** No runs for a while: close the link. GitHub's own idle timeout then stops the codespace. */
function closeIdleLinks(): void {
  const now = Date.now();
  for (const link of links.values()) {
    if (!link.wanted || !link.child) continue;
    const machine = getMachine(link.machineId);
    const busy = !!machine && (machine.running > 0 || machine.queued > 0 || machine.terminals.length > 0);
    if (busy) { link.quietSince = now; continue; }
    if (now - link.quietSince > idleMs()) {
      console.log(`[codespaces] Closing the idle link to machine ${link.machineId.slice(0, 8)}`);
      disconnectCodespace(link.machineId);
    }
  }
}

export function stopAllCodespaceLinks(): void {
  for (const link of links.values()) disconnectCodespace(link.machineId);
}

/** Runs a shell command in the codespace's checkout (the team's quality check). */
export async function runInCodespace(machineId: string, command: string, cwd: string | null): Promise<{ ok: boolean; output: string }> {
  const row = rowFor(machineId);
  if (!row) return { ok: false, output: 'This machine is not a codespace.' };
  const env = await ghEnv();
  const dir = cwd || row.repo_path;
  const script = `cd ${shellQuote(dir)} && ${command}`;
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const child = spawn(ghPath(), ['codespace', 'ssh', '-c', row.codespace_name, '--', `bash -lc ${shellQuote(script)}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-CHECK_OUTPUT_CHARS * 4); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const finish = (ok: boolean, note = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const text = output.split('\n').filter((line) => !/^manpath:/.test(line)).join('\n');
      resolve({ ok, output: `${text}${note}`.slice(-CHECK_OUTPUT_CHARS) });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(false, `\n(The check took longer than ${CHECK_TIMEOUT_MS / 60_000} minutes and was stopped.)`);
    }, CHECK_TIMEOUT_MS);
    child.on('error', (error) => finish(false, `\n${error.message}`));
    child.on('close', (code) => finish(code === 0, code === 0 ? '' : `\n(exit code ${code})`));
  });
}

export function resetCodespacesForTests(): void {
  stopAllCodespaceLinks();
  links.clear();
  known.clear();
  cachedToken = null;
}
