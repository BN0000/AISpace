import { execFile, spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDb } from '../db/db';
import { dataRoot } from '../db/data-root';

/**
 * Remote access keeps one private Microsoft Dev Tunnel that forwards only the
 * gateway port. The tunnel is private to the signed-in account; runners also
 * need a short-lived connect token, which AI Space renews and hands out.
 */

const TOKEN_REFRESH_MS = 6 * 60 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 60_000;
const RESTART_DELAY_MS = 5_000;

export interface RemoteAccessStatus {
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  user: string | null;
  signIn: { message: string; url: string | null; code: string | null } | null;
  enabled: boolean;
  tunnelId: string | null;
  url: string | null;
  hosting: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
  gatewayPort: number | null;
}

let gatewayPort: number | null = null;
let onChange: () => void = () => {};
let host: ChildProcess | null = null;
let hosting: RemoteAccessStatus['hosting'] = 'off';
let lastError: string | null = null;
let connectToken: string | null = null;
let tokenTimer: ReturnType<typeof setInterval> | null = null;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let signInProcess: ChildProcess | null = null;
let signInState: RemoteAccessStatus['signIn'] = null;
let account: { checkedAt: number; signedIn: boolean; user: string | null; installed: boolean; version: string | null } | null = null;

function binary(): string {
  return process.env.CLI_MANAGER_DEVTUNNEL || 'devtunnel';
}

function pidFile(): string {
  const dir = dataRoot();
  return path.join(dir, `devtunnel-host-${gatewayPort ?? 'none'}.pid`);
}

function setting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM machine_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function saveSetting(key: string, value: string | null): void {
  if (value === null) getDb().prepare('DELETE FROM machine_settings WHERE key = ?').run(key);
  else getDb().prepare('INSERT INTO machine_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary(), args, { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = (stderr || stdout || '').toString().trim().split('\n').slice(-3).join(' ');
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing
          ? 'The Dev Tunnels CLI (devtunnel) is not installed. Install it with: brew install --cask devtunnel (macOS) or winget install Microsoft.devtunnel (Windows).'
          : detail || error.message));
        return;
      }
      resolve(stdout.toString());
    });
  });
}

/** devtunnel prints a banner before JSON on some commands. */
function json(output: string): any {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error(`Unexpected devtunnel output: ${output.trim().slice(0, 200)}`);
  return JSON.parse(output.slice(start, end + 1));
}

function find(value: any, test: (key: string, value: any) => boolean): any {
  if (!value || typeof value !== 'object') return undefined;
  for (const [key, item] of Object.entries(value)) {
    if (test(key, item)) return item;
    const nested = find(item, test);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

async function refreshAccount(force = false): Promise<NonNullable<typeof account>> {
  if (account && !force && Date.now() - account.checkedAt < 30_000) return account;
  try {
    const version = (await run(['--version'])).match(/version:\s*(\S+)/i)?.[1] ?? null;
    const shown = json(await run(['user', 'show', '--json']));
    const status = String(shown.status ?? '');
    const signedIn = /logged in/i.test(status) && !/not logged in/i.test(status);
    const user = signedIn
      ? String(shown.username ?? shown.userName ?? shown.name ?? find(shown, (key) => /user(name)?|email|login/i.test(key)) ?? status)
      : null;
    account = { checkedAt: Date.now(), signedIn, user, installed: true, version };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const installed = !/not installed/.test(message);
    account = { checkedAt: Date.now(), signedIn: false, user: null, installed, version: null };
    if (installed) lastError = message;
  }
  return account;
}

export function configureRemoteAccess(config: { gatewayPort: number | null; onChange: () => void }): void {
  gatewayPort = config.gatewayPort;
  onChange = config.onChange;
  if (setting('enabled') === '1' && gatewayPort) {
    void startHosting().catch((error) => {
      lastError = error instanceof Error ? error.message : String(error);
      hosting = 'error';
      onChange();
    });
  }
}

export function getConnectToken(): string | null {
  return connectToken;
}

export function getTunnelUrl(): string | null {
  return setting('url');
}

export function getTunnelId(): string | null {
  return setting('tunnel_id');
}

export async function getRemoteAccessStatus(force = false): Promise<RemoteAccessStatus> {
  const current = await refreshAccount(force);
  return {
    installed: current.installed,
    version: current.version,
    signedIn: current.signedIn,
    user: current.user,
    signIn: signInState,
    enabled: setting('enabled') === '1',
    tunnelId: setting('tunnel_id'),
    url: setting('url'),
    hosting,
    error: lastError,
    gatewayPort,
  };
}

/**
 * Signs in to Dev Tunnels. The browser flow usually finishes on its own with
 * the account already signed in on this computer; if the CLI falls back to a
 * device code, the UI shows the code to the user.
 */
export async function startSignIn(provider: 'microsoft' | 'github' = 'microsoft'): Promise<RemoteAccessStatus> {
  if (signInProcess) return getRemoteAccessStatus();
  lastError = null;
  const args = ['user', 'login', ...(provider === 'github' ? ['-g'] : [])];
  const child = spawn(binary(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
  signInProcess = child;
  signInState = { message: 'A browser window opened. Finish signing in there.', url: null, code: null };
  let output = '';
  const read = (chunk: Buffer) => {
    output += chunk.toString();
    const url = output.match(/https:\/\/\S+/)?.[0]?.replace(/[.,]$/, '') ?? null;
    const code = output.match(/code\s+([A-Z0-9-]{6,})/i)?.[1] ?? null;
    if (url || code) {
      signInState = { message: output.trim().split('\n').slice(-1)[0], url, code };
      onChange();
    }
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  child.on('error', (error) => {
    lastError = (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'The Dev Tunnels CLI (devtunnel) is not installed.'
      : error.message;
  });
  child.on('close', async (code) => {
    signInProcess = null;
    signInState = null;
    if (code !== 0 && !lastError) lastError = output.trim().split('\n').slice(-2).join(' ') || `Sign-in ended with code ${code}.`;
    await refreshAccount(true);
    onChange();
  });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  return getRemoteAccessStatus();
}

export function cancelSignIn(): void {
  signInProcess?.kill();
}

async function ensureTunnel(): Promise<{ tunnelId: string }> {
  if (!gatewayPort) throw new Error('The AI Space gateway is not running, so there is nothing to share.');
  let tunnelId = setting('tunnel_id');
  let shown: any = null;
  if (tunnelId) {
    try { shown = json(await run(['show', tunnelId, '--json'])); }
    catch { tunnelId = null; }
  }
  if (!tunnelId) {
    const created = json(await run(['create', '--json', '-e', '30d', '-d', 'AI Space remote machines', '-l', 'ai-space']));
    tunnelId = String(find(created, (key, value) => key === 'tunnelId' && typeof value === 'string') ?? '');
    if (!tunnelId) throw new Error('devtunnel did not return a tunnel id.');
    saveSetting('tunnel_id', tunnelId);
    // The web address is assigned by the service; `devtunnel host` prints it.
    saveSetting('url', null);
    shown = json(await run(['show', tunnelId, '--json']));
  }
  const ports: number[] = [];
  const collect = (value: any) => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.portNumber === 'number') ports.push(value.portNumber);
    for (const item of Object.values(value)) collect(item);
  };
  collect(shown);
  for (const port of ports) {
    if (port !== gatewayPort) await run(['port', 'delete', tunnelId, '-p', String(port)]).catch(() => {});
  }
  if (!ports.includes(gatewayPort)) {
    await run(['port', 'create', tunnelId, '-p', String(gatewayPort), '--protocol', 'http']);
    shown = json(await run(['show', tunnelId, '--json']));
  }
  return { tunnelId };
}

async function refreshToken(tunnelId: string): Promise<void> {
  const output = json(await run(['token', tunnelId, '--scopes', 'connect', '--json']));
  const token = find(output, (key, value) => key === 'token' && typeof value === 'string');
  if (!token) throw new Error('devtunnel did not return a connect token.');
  connectToken = token;
  onChange();
}

function killStaleHost(): void {
  try {
    const pid = Number(fs.readFileSync(pidFile(), 'utf8'));
    if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM');
  } catch {
  }
  try { fs.rmSync(pidFile(), { force: true }); } catch {}
}

/** Bumped whenever hosting stops, so a start still in progress gives up. */
let hostingGeneration = 0;

async function startHosting(): Promise<void> {
  const generation = hostingGeneration;
  const cancelled = () => generation !== hostingGeneration || setting('enabled') !== '1';
  const current = await refreshAccount(true);
  if (cancelled()) return;
  if (!current.installed) throw new Error('The Dev Tunnels CLI (devtunnel) is not installed.');
  if (!current.signedIn) throw new Error('Sign in to Dev Tunnels first.');
  hosting = 'starting';
  lastError = null;
  onChange();
  const { tunnelId } = await ensureTunnel();
  if (cancelled()) return;
  await refreshToken(tunnelId);
  if (cancelled()) {
    connectToken = null;
    return;
  }
  if (tokenTimer) clearInterval(tokenTimer);
  tokenTimer = setInterval(() => {
    refreshToken(tunnelId).catch((error) => { lastError = `Could not renew the tunnel token: ${error.message}`; onChange(); });
  }, TOKEN_REFRESH_MS);
  tokenTimer.unref?.();
  spawnHost(tunnelId);
}

function spawnHost(tunnelId: string): void {
  if (host) return;
  killStaleHost();
  const child = spawn(binary(), ['host', tunnelId], { stdio: ['ignore', 'pipe', 'pipe'] });
  host = child;
  if (child.pid) {
    fs.mkdirSync(path.dirname(pidFile()), { recursive: true });
    fs.writeFileSync(pidFile(), String(child.pid));
  }
  let output = '';
  const read = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-4000);
    const address = output.match(new RegExp(`Connect via browser:\\s*(https://[a-z0-9-]+-${gatewayPort}\\.[a-z0-9.-]+\\.devtunnels\\.ms)`, 'i'))?.[1];
    if (address && address !== setting('url')) saveSetting('url', address);
    if (/ready to accept connections/i.test(output) && setting('url') && hosting !== 'on') {
      hosting = 'on';
      lastError = null;
      onChange();
    }
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  child.on('error', (error) => { lastError = error.message; });
  child.on('close', (code) => {
    if (host === child) host = null;
    try { fs.rmSync(pidFile(), { force: true }); } catch {}
    if (setting('enabled') !== '1') {
      hosting = 'off';
      onChange();
      return;
    }
    hosting = 'error';
    lastError = output.trim().split('\n').slice(-2).join(' ') || `Tunnel host stopped (code ${code}). Restarting…`;
    onChange();
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (setting('enabled') === '1') {
        startHosting().catch((error) => { lastError = error.message; hosting = 'error'; onChange(); });
      }
    }, RESTART_DELAY_MS);
    restartTimer.unref?.();
  });
}

export async function setRemoteAccessEnabled(enabled: boolean): Promise<RemoteAccessStatus> {
  saveSetting('enabled', enabled ? '1' : '0');
  if (enabled) {
    try {
      await startHosting();
    } catch (error) {
      saveSetting('enabled', '0');
      hosting = 'off';
      lastError = error instanceof Error ? error.message : String(error);
      onChange();
    }
  } else {
    stopRemoteAccess();
    lastError = null;
  }
  return getRemoteAccessStatus();
}

/** Stops hosting for this process without changing the saved setting. */
export function stopRemoteAccess(): void {
  hostingGeneration++;
  if (restartTimer) clearTimeout(restartTimer);
  if (tokenTimer) clearInterval(tokenTimer);
  restartTimer = null;
  tokenTimer = null;
  connectToken = null;
  const child = host;
  host = null;
  hosting = 'off';
  if (child) {
    try { child.kill('SIGTERM'); } catch {}
  }
  try { fs.rmSync(pidFile(), { force: true }); } catch {}
  onChange();
}
