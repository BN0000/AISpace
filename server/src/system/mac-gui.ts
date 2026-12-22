import { execFile, type ExecFileOptions } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

/**
 * Runs AppleScript on macOS, surviving a lost login session.
 *
 * When macOS restarts the login session (WindowServer restart, log out/in),
 * a server that keeps running stays attached to the old, dead session. From
 * there nothing reaches the desktop: osascript cannot find Terminal (-2741,
 * -1728), and LaunchServices and `launchctl` refuse the old session.
 *
 * So AI Space installs a small per-user LaunchAgent, the GUI helper. macOS
 * starts it in every new login session; it runs osascript for the server over
 * a private Unix socket. AppleScript runs directly first, and goes through
 * the helper once a direct run fails because the login session was lost.
 */

export type OsascriptCallback = (error: Error | null, stdout: string, stderr: string) => void;

export const GUI_HELPER_LABEL = 'com.aispace.gui-helper';

// Only errors where the script never reached the app, so a retry cannot run it twice.
const LOST_SESSION = /\((?:-2741|-600|-609|-10810)\)|Connection is invalid|Can[’']t get application/;

export function isLostLoginSessionError(error: unknown, stderr = ''): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return LOST_SESSION.test(`${message}\n${stderr}`);
}

// The account's real home, not $HOME: tests and tools that point HOME at a
// temporary folder must not move the one shared helper there.
// A server in a lost login session cannot look up the account either, so
// the first answer is kept and $HOME is the last resort.
let cachedAccountHome: string | null = null;
function accountHome(): string {
  if (cachedAccountHome) return cachedAccountHome;
  try {
    cachedAccountHome = os.userInfo().homedir;
    return cachedAccountHome;
  } catch {
    return os.homedir();
  }
}

export function guiHelperDir(): string {
  return process.env.CLI_MANAGER_GUI_HELPER_DIR || path.join(accountHome(), 'Library', 'Application Support', 'AI Space');
}

export function guiHelperSocketPath(): string {
  return path.join(guiHelperDir(), 'gui-helper.sock');
}

type Runner = (args: string[], options: ExecFileOptions, callback: OsascriptCallback) => void;

const directRunner: Runner = (args, options, callback) => {
  execFile('osascript', args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) =>
    callback(error, String(stdout ?? ''), String(stderr ?? '')));
};

const MAX_REPLY = 8 * 1024 * 1024;

/** Sends one osascript request to the GUI helper over its socket. */
const helperRunner: Runner = (args, options, callback) => {
  let reply = '';
  let done = false;
  const finish = (error: Error | null, stdout = '', stderr = '') => {
    if (done) return;
    done = true;
    socket.destroy();
    callback(error, stdout, stderr);
  };
  const socket = net.connect(guiHelperSocketPath());
  socket.setEncoding('utf8');
  socket.setTimeout((options.timeout || 60_000) + 5_000, () =>
    finish(new Error('The AI Space GUI helper did not answer in time.')));
  socket.on('connect', () => {
    socket.write(`${JSON.stringify({ args, timeout: options.timeout || 0 })}\n`);
  });
  socket.on('data', (chunk: string) => {
    reply += chunk;
    if (reply.length > MAX_REPLY) finish(new Error('The AI Space GUI helper reply is too large.'));
  });
  socket.on('end', () => {
    try {
      const { code, stdout, stderr } = JSON.parse(reply) as { code: number; stdout: string; stderr: string };
      if (code === 0) return finish(null, stdout, stderr);
      finish(new Error(`Command failed: osascript ${args.join(' ')}\n${stderr}`), stdout, stderr);
    } catch {
      finish(new Error('The AI Space GUI helper sent an unreadable reply.'));
    }
  });
  socket.on('error', (error: NodeJS.ErrnoException) =>
    finish(new Error(`The AI Space GUI helper is not reachable (${error.code || error.message}).`)));
};

let runDirect: Runner = directRunner;
let runHelper: Runner = helperRunner;
let useHelper = false;

/** Test hook: replaces both runners and resets the remembered route. */
export function setOsascriptRunnersForTests(next: { direct: Runner; helper: Runner } | null): void {
  runDirect = next?.direct ?? directRunner;
  runHelper = next?.helper ?? helperRunner;
  useHelper = false;
}

export function execOsascript(args: string[], callback: OsascriptCallback): void;
export function execOsascript(args: string[], options: ExecFileOptions, callback: OsascriptCallback): void;
export function execOsascript(
  args: string[],
  optionsOrCallback: ExecFileOptions | OsascriptCallback,
  maybeCallback?: OsascriptCallback
): void {
  const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
  const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;

  if (useHelper) {
    runHelper(args, options, (error, stdout, stderr) => {
      if (!error || stderr) return callback(error, stdout, stderr);
      // The helper itself is unreachable; go back to running directly.
      useHelper = false;
      runDirect(args, options, callback);
    });
    return;
  }

  runDirect(args, options, (error, stdout, stderr) => {
    if (!error || process.platform !== 'darwin' || !isLostLoginSessionError(error, stderr)) {
      return callback(error, stdout, stderr);
    }
    runHelper(args, options, (retryError, retryStdout, retryStderr) => {
      if (retryError && !retryStderr) {
        console.warn(`[osascript] Lost the macOS login session and the GUI helper failed: ${retryError.message}`);
        return callback(error, stdout, stderr);
      }
      useHelper = true;
      console.warn('[osascript] This server lost its macOS login session; running AppleScript through the GUI helper.');
      callback(retryError, retryStdout, retryStderr);
    });
  });
}

/** Promise form of execOsascript; resolves with stdout. */
export function runOsascript(args: string[], options: ExecFileOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execOsascript(args, options, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

// ---------------------------------------------------------------------------
// GUI helper install
// ---------------------------------------------------------------------------

/** The helper program: runs /usr/bin/osascript for one JSON request per connection. */
export const GUI_HELPER_SOURCE = `'use strict';
// AI Space GUI helper. Written by AI Space; changes are overwritten.
const fs = require('fs');
const net = require('net');
const { execFile } = require('child_process');
const socketPath = process.argv[2];
try { fs.unlinkSync(socketPath); } catch {}
const server = net.createServer((conn) => {
  let buffer = '';
  let handled = false;
  const reply = (code, stdout, stderr) => conn.end(JSON.stringify({ code, stdout, stderr }));
  conn.setEncoding('utf8');
  conn.on('error', () => {});
  conn.on('data', (chunk) => {
    if (handled) return;
    buffer += chunk;
    if (buffer.length > 1048576) { handled = true; return reply(2, '', 'Request too large.'); }
    const newline = buffer.indexOf('\\n');
    if (newline < 0) return;
    handled = true;
    let request;
    try { request = JSON.parse(buffer.slice(0, newline)); } catch { return reply(2, '', 'Unreadable request.'); }
    const args = request && request.args;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) return reply(2, '', 'Invalid arguments.');
    const timeout = Number.isFinite(request.timeout) && request.timeout > 0 ? Math.min(request.timeout, 900000) : 120000;
    execFile('/usr/bin/osascript', args, { timeout, maxBuffer: 4194304, encoding: 'utf8', cwd: process.env.HOME || '/' },
      (error, stdout, stderr) => reply(error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout || '', stderr || (error ? error.message : '')));
  });
});
const previousMask = process.umask(0o177);
server.listen(socketPath, () => {
  process.umask(previousMask);
  fs.chmodSync(socketPath, 0o600);
});
`;

function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildGuiHelperPlist(nodePath: string, scriptPath: string, socketPath: string, logPath: string): string {
  const args = [nodePath, scriptPath, socketPath].map((arg) => `    <string>${xml(arg)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${GUI_HELPER_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
</dict>
</plist>
`;
}

function launchctl(args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile('/bin/launchctl', args, { encoding: 'utf8', timeout: 15_000 }, (error, stdout, stderr) =>
      resolve({ ok: !error, output: `${stdout}${stderr}`.trim() }));
  });
}

function guiHelperAnswers(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(guiHelperSocketPath());
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(1_000, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

function writeIfChanged(file: string, content: string, mode: number): boolean {
  try {
    if (fs.readFileSync(file, 'utf8') === content) return false;
  } catch { /* missing */ }
  fs.writeFileSync(file, content, { mode });
  fs.chmodSync(file, mode);
  return true;
}

/**
 * Installs or refreshes the GUI helper LaunchAgent (macOS only). Safe to call
 * on every start: unchanged files are left alone, and a server that already
 * lost its login session still writes the files so the next login loads them.
 */
export async function ensureGuiHelper(): Promise<void> {
  if (process.platform !== 'darwin' || process.env.CLI_MANAGER_GUI_HELPER === '0') return;
  if (process.env.CLI_MANAGER_GUI_HELPER_DIR) return;
  if (typeof process.getuid !== 'function') return;
  try {
    const dir = guiHelperDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const scriptPath = path.join(dir, 'gui-helper.cjs');
    const agentsDir = path.join(accountHome(), 'Library', 'LaunchAgents');
    fs.mkdirSync(agentsDir, { recursive: true });
    const plistPath = path.join(agentsDir, `${GUI_HELPER_LABEL}.plist`);
    const plist = buildGuiHelperPlist(process.execPath, scriptPath, guiHelperSocketPath(), path.join(dir, 'gui-helper.log'));

    const scriptChanged = writeIfChanged(scriptPath, GUI_HELPER_SOURCE, 0o600);
    const plistChanged = writeIfChanged(plistPath, plist, 0o644);

    if (!scriptChanged && !plistChanged && await guiHelperAnswers()) return;

    const domain = `gui/${process.getuid()}`;
    await launchctl(['bootout', `${domain}/${GUI_HELPER_LABEL}`]);
    const booted = await launchctl(['bootstrap', domain, plistPath]);
    if (booted.ok) console.log('[osascript] GUI helper started.');
    else console.warn(`[osascript] GUI helper is installed but could not start from this server (${booted.output}); macOS starts it at the next login.`);
  } catch (error) {
    console.warn(`[osascript] Could not install the GUI helper: ${error instanceof Error ? error.message : String(error)}`);
  }
}
