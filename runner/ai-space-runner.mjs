#!/usr/bin/env node
// AI Space runner: lets AI Space run sessions on this machine.
// Needs only Node.js 18+ and the GitHub Copilot CLI (signed in).
//
//   node ai-space-runner.mjs pair <code>   save the pairing code from AI Space, then run
//   node ai-space-runner.mjs               run with the saved pairing
//   node ai-space-runner.mjs status        show the saved pairing
//
// Options: --work-dir <dir>  --api-port <port>  --copilot <path to copilot executable or .js>
//
// It updates itself when AI Space has a newer version. Sessions opened "in a
// terminal" show up here as normal Copilot windows you can type in. It sends
// each session's conversation back to AI Space so relationships can share it.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNNER_VERSION = 4;
const WORKSPACE_PLACEHOLDER = '{{AI_SPACE_WORKSPACE}}';
const API_PLACEHOLDER = '{{AI_SPACE_API}}';
const HOME = process.env.AI_SPACE_RUNNER_HOME || path.join(os.homedir(), '.ai-space-runner');
const CONFIG_PATH = path.join(HOME, 'config.json');
const COPILOT_HOME = process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
const FLUSH_MS = 1000;
const HEARTBEAT_MS = 30_000;
const FLUSH_BYTES = 32 * 1024;
const HISTORY_MS = Number(process.env.AI_SPACE_RUNNER_HISTORY_MS) || 20_000;
const HISTORY_TEXT = 20_000;
const HISTORY_BATCH_TURNS = 100;
const HISTORY_BATCH_CHARS = 1_000_000;
const HISTORY_READ_BYTES = 4 * 1024 * 1024;
const isWindows = process.platform === 'win32';

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function parseOptions(argv) {
  const options = { _: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=', 2);
      options[key] = inline ?? argv[++index];
    } else {
      options._.push(arg);
    }
  }
  return options;
}

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return null; }
}

function saveConfig(config) {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch {}
}

function decodePairing(code) {
  try {
    const value = JSON.parse(Buffer.from(code.trim(), 'base64url').toString('utf8'));
    if (!value || value.v !== 1 || !value.url || !value.secret) throw new Error('missing fields');
    return value;
  } catch (error) {
    throw new Error(`That pairing code is not valid (${error.message}). Copy it again from AI Space.`);
  }
}

// --------------------------------------------------------------------------
// Finding Copilot
// --------------------------------------------------------------------------

function onPath(names) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
    }
  }
  return null;
}

/** Returns [command, prefixArgs] so Copilot runs without a shell. */
function resolveCopilot(explicit) {
  const configured = explicit || process.env.AI_SPACE_COPILOT;
  if (configured) {
    return /\.(c|m)?js$/i.test(configured) ? [process.execPath, [configured]] : [configured, []];
  }
  if (!isWindows) return ['copilot', []];
  const exe = onPath(['copilot.exe']);
  if (exe) return [exe, []];
  const shim = onPath(['copilot.cmd', 'copilot.bat']);
  if (shim) {
    const text = fs.readFileSync(shim, 'utf8');
    const match = text.match(/%~?dp0%?\\?([^"\s]+\.(?:c|m)?js)/i);
    if (match) {
      const script = path.join(path.dirname(shim), match[1]);
      if (fs.existsSync(script)) return [process.execPath, [script]];
    }
  }
  return ['copilot.exe', []];
}

function copilotVersion(copilot) {
  try {
    const [command, prefix] = copilot;
    return execFileSync(command, [...prefix, '--version'], { encoding: 'utf8', timeout: 20_000 }).trim().split('\n')[0];
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------
// Talking to AI Space
// --------------------------------------------------------------------------

class Gone extends Error {}
class Unauthorized extends Error {}
class TunnelAccess extends Error {}

/**
 * Tunnel tokens last a day and AI Space renews them while the runner is
 * connected. After a longer break the runner can renew its own token when the
 * Dev Tunnels CLI here is signed in to the same account.
 */
function renewTunnelToken(config) {
  if (!config.tunnelId) return false;
  try {
    const output = execFileSync(isWindows ? 'devtunnel.exe' : 'devtunnel',
      ['token', config.tunnelId, '--scopes', 'connect', '--json'], { encoding: 'utf8', timeout: 30_000 });
    const token = JSON.parse(output.slice(output.indexOf('{'))).token;
    if (typeof token !== 'string' || !token || token === config.tunnelToken) return false;
    config.tunnelToken = token;
    saveConfig(config);
    log('Renewed the tunnel token with the Dev Tunnels CLI on this machine.');
    return true;
  } catch {
    return false;
  }
}

function createClient(config) {
  const headers = () => {
    const result = { Authorization: `Bearer ${config.secret}` };
    if (config.tunnelToken) result['X-Tunnel-Authorization'] = `tunnel ${config.tunnelToken}`;
    return result;
  };
  async function request(method, route, body, timeoutMs = 60_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${config.url}${route}`, {
        method,
        headers: { ...headers(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
        redirect: 'manual',
      });
      const fromAiSpace = response.headers.get('x-ai-space-gateway') === '1';
      if (response.status === 401 && fromAiSpace) throw new Unauthorized('AI Space no longer knows this machine. Pair it again from AI Space > Machines.');
      if (response.status === 410 && fromAiSpace) throw new Gone('gone');
      if (!fromAiSpace && ((response.status >= 300 && response.status < 400) || response.status === 401 || response.status === 403)) {
        throw new TunnelAccess('The tunnel refused this machine because its tunnel token expired. Run this again with a new command from AI Space > Machines > Re-pair, or sign in here with `devtunnel user login` using the same account as AI Space.');
      }
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (!response.ok) throw new Error(data?.error || `${response.status} ${text.slice(0, 200)}`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
  return { request, headers };
}

// --------------------------------------------------------------------------
// Local API proxy so sessions here can reach the AI Space agent API
// --------------------------------------------------------------------------

function startApiProxy(config, client, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      // Only session agent calls may pass. Anything else (such as /runner/*)
      // would act with this machine's key instead of a session's token.
      const host = String(req.headers.host ?? '').toLowerCase();
      const url = String(req.url ?? '');
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host) || !url.startsWith('/api/') ||
        /\.\.|%2e|%2f|%5c|\\|\/\//i.test(url.split('?')[0]) || !req.headers['x-cli-manager-token']) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Only AI Space agent API calls with a session token are allowed here.' }));
        return;
      }
      // A caller that goes away (such as a stopped message listener) cancels
      // its upstream request too, so AI Space sees it leave right away.
      const upstream = new AbortController();
      res.on('close', () => { if (!res.writableFinished) upstream.abort(); });
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const forward = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (['host', 'connection', 'authorization', 'x-tunnel-authorization', 'content-length'].includes(key)) continue;
          if (typeof value === 'string') forward[key] = value;
        }
        const response = await fetch(`${config.url}${req.url}`, {
          method: req.method,
          headers: { ...forward, ...client.headers() },
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
          redirect: 'manual',
          signal: upstream.signal,
        });
        const body = Buffer.from(await response.arrayBuffer());
        const type = response.headers.get('content-type');
        res.writeHead(response.status, type ? { 'Content-Type': type } : {});
        res.end(body);
      } catch (error) {
        if (upstream.signal.aborted) return;
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `AI Space is not reachable from this machine: ${error.message}` }));
      }
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

// --------------------------------------------------------------------------
// Jobs
// --------------------------------------------------------------------------

const running = new Map();

function safeJoin(root, relative) {
  const target = path.resolve(root, ...relative.split('/'));
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Refusing to write outside the session folder: ${relative}`);
  return target;
}

function fill(text, workspace, apiBase) {
  return text.split(WORKSPACE_PLACEHOLDER).join(workspace).split(API_PLACEHOLDER).join(apiBase);
}

function killTree(child, force) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows && child.pid) {
    try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', ...(force ? ['/F'] : [])], { stdio: 'ignore' }); return; } catch {}
  }
  try { child.kill(force ? 'SIGKILL' : 'SIGTERM'); } catch {}
}

/** Quotes one argument the way Windows programs split their command line. */
function quoteWindowsArg(arg) {
  if (arg && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') { slashes++; continue; }
    out += ch === '"' ? '\\'.repeat(slashes * 2 + 1) + '"' : '\\'.repeat(slashes) + ch;
    slashes = 0;
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}

function posixQuote(value) {
  return /^[A-Za-z0-9_./:=@%+,-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Opens Copilot in a window someone at this machine can see and type in.
 * Windows: a new console window that the runner follows until it closes.
 * macOS and Linux: a new terminal window; the runner cannot tell when it closes.
 * AI_SPACE_RUNNER_TERMINAL=background runs it without a window (for tests).
 */
function openTerminal(command, args, workspace, env, title) {
  if (process.env.AI_SPACE_RUNNER_TERMINAL === 'none') {
    throw new Error('[no-desktop] This runner is set to never open windows (AI_SPACE_RUNNER_TERMINAL=none). Use messages instead.');
  }
  if (process.env.AI_SPACE_RUNNER_TERMINAL === 'background') {
    return { child: spawn(command, args, { cwd: workspace, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }), tracked: true };
  }
  if (isWindows) {
    // Start-Process opens a new console window; data travels in environment
    // variables so nothing in the prompt is read as PowerShell code.
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$p = Start-Process -FilePath $env:AI_SPACE_TERMINAL_FILE -ArgumentList $env:AI_SPACE_TERMINAL_ARGS -WorkingDirectory $env:AI_SPACE_TERMINAL_CWD -PassThru',
      '[Console]::Out.WriteLine("pid:" + $p.Id)',
      '$p.WaitForExit()',
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      cwd: workspace,
      env: { ...env, AI_SPACE_TERMINAL_FILE: command, AI_SPACE_TERMINAL_ARGS: args.map(quoteWindowsArg).join(' '), AI_SPACE_TERMINAL_CWD: workspace },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { child, tracked: true };
  }
  const line = [
    `cd ${posixQuote(workspace)}`,
    `export AI_SPACE_API=${posixQuote(env.AI_SPACE_API)}`,
    `printf '\\033]0;%s\\007' ${posixQuote(title)}`,
    [command, ...args].map(posixQuote).join(' '),
  ].join(' && ');
  if (process.platform === 'darwin') {
    const quoted = `"${line.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const child = spawn('osascript', ['-e', `tell application "Terminal" to do script ${quoted}`, '-e', 'tell application "Terminal" to activate'], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return { child, tracked: false };
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('[no-desktop] This machine has no desktop session, so there is nowhere to show a terminal. Use messages instead, or run the runner from a desktop login.');
  }
  const terminal = onPath(['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']);
  if (!terminal) throw new Error('[no-desktop] No terminal app was found on this machine (tried x-terminal-emulator, gnome-terminal, konsole, xterm).');
  const shellArgs = ['bash', '-lc', `${line}; exec bash`];
  const child = spawn(terminal, path.basename(terminal) === 'gnome-terminal' ? ['--', ...shellArgs] : ['-e', ...shellArgs], {
    cwd: workspace, env, stdio: ['ignore', 'ignore', 'pipe'], detached: true,
  });
  child.unref();
  return { child, tracked: false };
}

function settleWithin(promise, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    Promise.resolve(promise).catch(() => {}).finally(() => { clearTimeout(timer); resolve(); });
  });
}

function startJob(job, context) {
  if (running.has(job.id)) return;
  const { client, config, copilot, apiBase } = context;
  const root = path.resolve(config.workDir);
  const terminal = job.kind === 'terminal';
  const state = { seq: 0, stdout: '', stderr: '', sending: Promise.resolve(), cancelled: false, child: null, gone: false, windowPid: null, startedAt: Date.now() };
  running.set(job.id, state);

  const send = (route, body) => {
    state.sending = state.sending.then(async () => {
      if (state.gone) return;
      for (let attempt = 0; ; attempt++) {
        try {
          const answer = await client.request('POST', route, body);
          if (answer?.cancel) cancel(job.id);
          return;
        } catch (error) {
          if (error instanceof Gone || error instanceof Unauthorized) { state.gone = true; cancel(job.id); return; }
          await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5))));
        }
      }
    });
    return state.sending;
  };
  const flush = (force = false, extra = {}) => {
    if (!force && !state.stdout && !state.stderr) return;
    const body = { seq: ++state.seq, stdout: state.stdout, stderr: state.stderr, ...extra };
    state.stdout = '';
    state.stderr = '';
    send(`/runner/jobs/${job.id}/events`, body);
  };
  const timer = setInterval(() => flush(false), FLUSH_MS);
  const heartbeat = setInterval(() => flush(true), HEARTBEAT_MS);
  let finished = false;
  const finish = (code, signal, error) => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    clearInterval(heartbeat);
    const body = { seq: ++state.seq, stdout: state.stdout, stderr: state.stderr, code, signal, error };
    state.stdout = '';
    state.stderr = '';
    // Send the conversation first, so whatever reacts to the finished run can already read it.
    state.sending = state.sending.then(async () => {
      const started = !terminal && workspace ? findRunConversation(job.args, workspace, state.startedAt) : null;
      if (started && !state.gone) {
        try { await client.request('POST', `/runner/jobs/${job.id}/events`, { copilotSessionId: started }); } catch {}
      }
      await settleWithin(context.syncHistory?.(), 15_000);
    });
    send(`/runner/jobs/${job.id}/finish`, body).finally(() => running.delete(job.id));
    if (terminal) log(error ? `Could not open the terminal for session ${job.sessionId.slice(0, 8)}: ${error}` : `Terminal for session ${job.sessionId.slice(0, 8)} closed.`);
    else log(`Run ${job.id.slice(0, 8)} finished (${error ? error : signal ? `signal ${signal}` : `exit ${code}`}).`);
  };

  let workspace;
  let workspaceText;
  try {
    workspace = safeJoin(root, job.sessionId.replace(/[^A-Za-z0-9_-]/g, '') || 'session');
    // Forward slashes keep the path valid inside JSON and Markdown on Windows too.
    workspaceText = isWindows ? workspace.replace(/\\/g, '/') : workspace;
    fs.mkdirSync(workspace, { recursive: true });
    for (const file of job.files) {
      const target = safeJoin(workspace, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (file.content.startsWith('text:')) fs.writeFileSync(target, fill(file.content.slice(5), workspaceText, apiBase));
      else fs.writeFileSync(target, Buffer.from(file.content.replace(/^base64:/, ''), 'base64'));
    }
    if (!fs.existsSync(path.join(workspace, '.git'))) {
      fs.mkdirSync(path.join(workspace, '.git'), { recursive: true });
      fs.writeFileSync(path.join(workspace, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      fs.writeFileSync(path.join(workspace, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
    }
  } catch (error) {
    finish(1, null, `Could not prepare the session folder: ${error.message}`);
    return;
  }

  const args = job.args.map((arg) => fill(arg, workspaceText, apiBase));
  const [command, prefix] = copilot;
  const env = { ...process.env, AI_SPACE_API: apiBase };
  if (terminal) {
    log(`Opening a Copilot terminal for session ${job.sessionId.slice(0, 8)} ("${job.title ?? ''}") in ${workspace}`);
    let opened;
    try {
      opened = openTerminal(command, [...prefix, ...args], workspace, env, `AI Space · ${job.title ?? job.sessionId.slice(0, 8)}`);
    } catch (error) {
      finish(1, null, error.message);
      return;
    }
    const { child, tracked } = opened;
    state.child = child;
    let errorText = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => { errorText = (errorText + chunk).slice(-4000); });
    let announced = false;
    const announce = () => { if (!announced) { announced = true; flush(true, { opened: true }); } };
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        const match = /pid:(\d+)/.exec(chunk);
        if (match) { state.windowPid = Number(match[1]); announce(); }
      });
    } else if (tracked) {
      child.once('spawn', announce);
    } else if (process.platform !== 'darwin') {
      // Some terminal apps stay attached until their window closes.
      child.once('spawn', () => { announce(); finish(0, null); });
    }
    let spawnError = null;
    child.once('error', (error) => { spawnError = error; finish(1, null, `Could not open a terminal: ${error.message}`); });
    child.once('close', (code) => {
      if (spawnError) return;
      if (!announced && (code !== 0 || tracked)) {
        return finish(1, null, `Could not open a terminal${errorText.trim() ? `: ${errorText.trim().split('\n').slice(-3).join(' ')}` : ` (exit ${code}).`}`);
      }
      announce();
      finish(0, null);
    });
    if (state.cancelled) cancel(job.id, true);
    return;
  }

  log(`Run ${job.id.slice(0, 8)} started for session ${job.sessionId.slice(0, 8)} in ${workspace}`);
  let child;
  try {
    child = spawn(command, [...prefix, ...args], {
      cwd: workspace,
      // Tells the session's message listener not to start: this run must end.
      env: { ...env, AI_SPACE_BACKGROUND: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    finish(1, null, `Could not start Copilot: ${error.message}`);
    return;
  }
  state.child = child;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { state.stdout += chunk; if (state.stdout.length > FLUSH_BYTES) flush(); });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; if (state.stderr.length > FLUSH_BYTES) flush(); });
  let spawnError = null;
  child.once('error', (error) => { spawnError = error; });
  child.once('close', (code, signal) => {
    finish(code, signal, spawnError ? `Could not start Copilot on this machine: ${spawnError.message}. Install the Copilot CLI or pass --copilot <path>.` : undefined);
  });
  if (state.cancelled) killTree(child, false);
}

function cancel(jobId, again = false) {
  const state = running.get(jobId);
  if (!state || (state.cancelled && !again)) return;
  state.cancelled = true;
  if (!state.child) return;
  log(`Stopping run ${jobId.slice(0, 8)}.`);
  if (state.windowPid && isWindows) {
    try { execFileSync('taskkill', ['/pid', String(state.windowPid), '/T'], { stdio: 'ignore' }); } catch {}
  }
  killTree(state.child, false);
  setTimeout(() => {
    if (state.windowPid && isWindows) {
      try { execFileSync('taskkill', ['/pid', String(state.windowPid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    if (state.child) killTree(state.child, true);
  }, 5000).unref();
}

// --------------------------------------------------------------------------
// Conversation history: Copilot saves it on this machine, so the runner
// sends it back. That lets AI Space share it through relationships and forks.
// --------------------------------------------------------------------------

const histories = new Map();
const HISTORY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/;
const SUBAGENT_KEYS = ['agentId', 'parentToolCallId', 'parentAgentId', 'parentSessionId', 'subagentId'];

/** Only the main conversation counts; sub-agents write into the same log. */
function mainScope(event) {
  for (const source of [event, event.data ?? {}]) {
    for (const key of SUBAGENT_KEYS) if (source[key] != null && source[key] !== '') return false;
    if (source.isSubagent === true) return false;
  }
  return true;
}

function keepTail(text) {
  return text.length > HISTORY_TEXT ? `…${text.slice(-(HISTORY_TEXT - 1))}` : text;
}

function readEvents(state, file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    while (state.offset < size) {
      const buffer = Buffer.alloc(Math.min(HISTORY_READ_BYTES, size - state.offset));
      const read = fs.readSync(fd, buffer, 0, buffer.length, state.offset);
      if (read <= 0) break;
      state.offset += read;
      const data = state.carry.length ? Buffer.concat([state.carry, buffer.subarray(0, read)]) : buffer.subarray(0, read);
      const end = data.lastIndexOf(0x0a);
      state.carry = end === -1 ? data : data.subarray(end + 1);
      if (state.carry.length > 64 * 1024 * 1024) state.carry = Buffer.alloc(0);
      if (end !== -1) for (const line of data.subarray(0, end).toString('utf8').split('\n')) addEvent(state, line);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function addEvent(state, line) {
  const head = line.slice(0, 300);
  // Most lines are tool and model records; skip them without parsing.
  if (head.includes('"type"') && !head.includes('user.message') && !head.includes('assistant.message')) return;
  let event;
  try { event = JSON.parse(line); } catch { return; }
  const content = event?.data?.content;
  if (typeof content !== 'string' || !mainScope(event)) return;
  if (event.type === 'user.message') {
    // Messages with a source (skills, autopilot, system notes) were not typed by a person.
    if (event.data.source) return;
    state.turns.push({ index: state.turns.length, user: keepTail(content), assistant: '', timestamp: event.timestamp ?? null, dirty: true });
  } else if (event.type === 'assistant.message' && content.trim()) {
    const turn = state.turns[state.turns.length - 1];
    if (!turn) return;
    turn.assistant = keepTail(turn.assistant ? `${turn.assistant}\n\n${content}` : content);
    turn.dirty = true;
  }
}

function readSessionMeta(dir) {
  const meta = { title: null, cwd: null, checkpoint: null, checkpointKey: '' };
  try {
    const yaml = fs.readFileSync(path.join(dir, 'workspace.yaml'), 'utf8');
    const lines = yaml.split(/\r?\n/);
    const value = (key) => {
      const at = lines.findIndex((line) => line.startsWith(`${key}:`));
      if (at < 0) return null;
      const raw = lines[at].slice(key.length + 1).trim();
      const block = /^([|>])[+-]?\d*$/.exec(raw);
      if (block) {
        // Multi-line YAML value (`name: |-` followed by indented lines).
        const body = [];
        for (const line of lines.slice(at + 1)) {
          if (line.trim() && !/^[ \t]/.test(line)) break;
          body.push(line.trim());
        }
        const text = (block[1] === '>' ? body.join(' ') : body.join('\n')).trim();
        return text || null;
      }
      if (/^'.*'$/.test(raw)) return raw.slice(1, -1).replace(/''/g, "'") || null;
      if (/^".*"$/.test(raw)) {
        try { return JSON.parse(raw) || null; } catch { return raw.slice(1, -1) || null; }
      }
      return raw || null;
    };
    meta.title = value('name');
    meta.cwd = value('cwd');
  } catch {}
  try {
    const files = fs.readdirSync(path.join(dir, 'checkpoints'))
      .map((name) => ({ name, number: Number(/^(\d+)-.*\.md$/.exec(name)?.[1]) }))
      .filter((item) => Number.isInteger(item.number))
      .sort((a, b) => b.number - a.number);
    if (files[0]) {
      const file = path.join(dir, 'checkpoints', files[0].name);
      meta.checkpointKey = `${files[0].name}:${fs.statSync(file).mtimeMs}`;
      const text = fs.readFileSync(file, 'utf8');
      const section = (tag) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim().slice(0, HISTORY_TEXT) ?? null;
      meta.checkpoint = {
        number: files[0].number,
        title: files[0].name.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' '),
        overview: section('overview'),
        work_done: section('work_done'),
      };
    }
  } catch {}
  return meta;
}

async function syncOneHistory(client, copilotSessionId) {
  if (!HISTORY_ID.test(copilotSessionId)) return;
  const dir = path.join(COPILOT_HOME, 'session-state', copilotSessionId);
  const file = path.join(dir, 'events.jsonl');
  let stat;
  try { stat = fs.statSync(file); } catch { return; }
  let state = histories.get(copilotSessionId);
  if (!state || stat.size < state.offset) {
    state = { offset: 0, carry: Buffer.alloc(0), turns: [], reset: true, sentTitle: null, sentCwd: null, sentCheckpoint: '' };
    histories.set(copilotSessionId, state);
  }
  if (stat.size > state.offset) readEvents(state, file, stat.size);
  const meta = readSessionMeta(dir);
  const metaChanged = meta.title !== state.sentTitle || meta.cwd !== state.sentCwd || meta.checkpointKey !== state.sentCheckpoint;
  const dirty = state.turns.filter((turn) => turn.dirty);
  if (!dirty.length && !state.reset && !metaChanged) return;
  const batches = [[]];
  let chars = 0;
  for (const turn of dirty) {
    const size = turn.user.length + turn.assistant.length;
    if (batches[batches.length - 1].length >= HISTORY_BATCH_TURNS || (chars + size > HISTORY_BATCH_CHARS && batches[batches.length - 1].length)) {
      batches.push([]);
      chars = 0;
    }
    batches[batches.length - 1].push(turn);
    chars += size;
  }
  for (const [position, batch] of batches.entries()) {
    const sent = batch.map((turn) => ({ turn, user: turn.user, assistant: turn.assistant }));
    await client.request('POST', `/runner/history/${copilotSessionId}`, {
      ...(position === 0 ? { reset: state.reset, title: meta.title, cwd: meta.cwd, checkpoint: meta.checkpoint } : {}),
      turns: sent.map(({ turn, user, assistant }) => ({ index: turn.index, user, assistant, timestamp: turn.timestamp })),
    });
    if (position === 0) {
      state.reset = false;
      state.sentTitle = meta.title;
      state.sentCwd = meta.cwd;
      state.sentCheckpoint = meta.checkpointKey;
    }
    for (const { turn, user, assistant } of sent) if (turn.user === user && turn.assistant === assistant) turn.dirty = false;
  }
}

/**
 * The Copilot conversation a run started, for runs without a fixed id: the
 * newest one saved during the run whose folder is the session folder.
 */
function findRunConversation(args, workspace, startedAt) {
  if (args.some((arg) => /^--(session-id|resume)(=|$)/.test(arg))) return null;
  const real = (value) => {
    let resolved = path.resolve(value);
    try { resolved = fs.realpathSync.native(resolved); } catch {}
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  const target = real(workspace);
  const same = (cwd) => real(cwd) === target;
  const root = path.join(COPILOT_HOME, 'session-state');
  let best = null;
  let names = [];
  try { names = fs.readdirSync(root); } catch { return null; }
  for (const name of names) {
    if (!HISTORY_ID.test(name)) continue;
    try {
      const changed = fs.statSync(path.join(root, name, 'events.jsonl')).mtimeMs;
      if (changed < startedAt - 5000 || (best && changed <= best.changed)) continue;
      const { cwd } = readSessionMeta(path.join(root, name));
      if (cwd && same(cwd)) best = { name, changed };
    } catch {}
  }
  return best?.name ?? null;
}

/** Sends new conversation turns of this machine's sessions. Calls made while one runs wait for one more pass. */
function createHistorySync(client) {
  let current = null;
  let again = false;
  const failed = new Map();
  return () => {
    if (current) { again = true; return current; }
    current = (async () => {
      do {
        again = false;
        const answer = await client.request('GET', '/runner/history');
        for (const id of answer?.sessions ?? []) {
          try {
            await syncOneHistory(client, id);
            failed.delete(id);
          } catch (error) {
            if (failed.get(id) !== error.message) log(`Could not send the conversation of ${String(id).slice(0, 8)} to AI Space (${error.message}). Retrying later.`);
            failed.set(id, error.message);
            if (error instanceof Unauthorized || error instanceof TunnelAccess) throw error;
          }
        }
      } while (again);
    })().catch(() => {}).finally(() => { current = null; });
    return current;
  };
}

// --------------------------------------------------------------------------
// Main loop
// --------------------------------------------------------------------------

async function runLoop(config, options) {
  const client = createClient(config);
  const copilot = resolveCopilot(options.copilot || config.copilot);
  const version = copilotVersion(copilot);
  if (!version) log('Warning: Copilot CLI was not found. Install it and sign in, or pass --copilot <path>.');
  const apiPort = Number(options['api-port'] || config.apiPort || 3101);
  const proxy = await startApiProxy(config, client, apiPort).catch((error) => {
    throw new Error(`Could not open the local AI Space API port ${apiPort} (${error.message}). Pass --api-port <free port>.`);
  });
  const apiBase = `http://127.0.0.1:${apiPort}`;
  fs.mkdirSync(config.workDir, { recursive: true });
  const context = { client, config, copilot, apiBase, syncHistory: createHistorySync(client) };
  let historyTimer = null;

  const hello = async () => {
    const answer = await client.request('POST', '/runner/hello', {
      info: {
        hostname: os.hostname(), platform: process.platform, arch: process.arch, release: os.release(),
        node: process.version, copilot: version, workDir: path.resolve(config.workDir),
        runnerVersion: RUNNER_VERSION, apiPort,
      },
      running: [...running.keys()],
    });
    if (answer?.tunnelToken) { config.tunnelToken = answer.tunnelToken; saveConfig(config); }
    for (const id of answer?.cancel ?? []) cancel(id);
    if (Number(answer?.serverVersion) > RUNNER_VERSION && running.size === 0 && await selfUpdate(client, config)) {
      await new Promise((resolve) => { proxy.close(resolve); proxy.closeAllConnections?.(); });
      context.stopListening?.();
      if (historyTimer) clearInterval(historyTimer);
      restartSelf(options);
      return false;
    }
    log(`Connected to AI Space as "${answer?.machine?.name}". Waiting for work…`);
    if (!historyTimer) {
      historyTimer = setInterval(() => context.syncHistory(), HISTORY_MS);
      historyTimer.unref?.();
    }
    context.syncHistory();
    return true;
  };

  let stopping = false;
  const stop = () => {
    if (stopping) process.exit(1);
    stopping = true;
    log('Stopping. Active runs are being cancelled.');
    for (const id of running.keys()) cancel(id);
    setTimeout(() => process.exit(0), 6000).unref();
    if (running.size === 0) process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  context.stopListening = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); };

  let connected = false;
  let failures = 0;
  while (!stopping) {
    try {
      if (!connected) {
        if (!await hello()) return;
        connected = true;
        failures = 0;
      }
      const answer = await client.request('GET', '/runner/poll?wait=25', undefined, 45_000);
      failures = 0;
      if (answer?.tunnelToken) { config.tunnelToken = answer.tunnelToken; saveConfig(config); }
      for (const id of answer?.cancel ?? []) cancel(id);
      for (const job of answer?.jobs ?? []) startJob(job, context);
    } catch (error) {
      if (error instanceof Unauthorized) {
        log(error.message);
        // Stop any runs still working here before exiting, so nothing is left running unseen.
        for (const [id, state] of running) { state.gone = true; cancel(id); }
        const deadline = Date.now() + 7000;
        while (running.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
        process.exit(2);
      }
      if (error instanceof TunnelAccess && renewTunnelToken(config)) { connected = false; continue; }
      connected = false;
      failures++;
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));
      log(`Cannot reach AI Space (${error.message}). Retrying in ${Math.round(delay / 1000)}s…`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** Downloads the newer runner AI Space offers and saves it over this file. */
async function selfUpdate(client, config) {
  if (process.env.AI_SPACE_RUNNER_NO_UPDATE) return false;
  try {
    const self = fileURLToPath(import.meta.url);
    const response = await fetch(`${config.url}/runner/script`, { headers: client.headers(), redirect: 'manual' });
    if (!response.ok || response.headers.get('x-ai-space-gateway') !== '1') return false;
    const text = await response.text();
    const version = Number(/const RUNNER_VERSION = (\d+);/.exec(text)?.[1]);
    if (!(version > RUNNER_VERSION)) return false;
    fs.writeFileSync(`${self}.new`, text);
    fs.renameSync(`${self}.new`, self);
    log(`Updated this runner to version ${version}. Restarting it…`);
    return true;
  } catch (error) {
    log(`Could not update the runner (${error.message}). Keeping this version.`);
    return false;
  }
}

/** Runs the updated file in this same window and exits when it does. */
function restartSelf(options) {
  const passOn = ['work-dir', 'api-port', 'copilot'].flatMap((key) => options[key] ? [`--${key}`, String(options[key])] : []);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run', ...passOn], { stdio: 'inherit' });
  // Ctrl+C reaches the new runner too; this one just waits for it.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  child.once('exit', (code) => process.exit(code ?? 0));
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const command = options._[0] || 'run';
  if (Number(process.versions.node.split('.')[0]) < 18) throw new Error('Node.js 18 or newer is required.');

  if (command === 'pair') {
    const pairing = decodePairing(options._[1] || '');
    const previous = loadConfig() || {};
    const config = {
      url: pairing.url.replace(/\/$/, ''),
      secret: pairing.secret,
      tunnelToken: pairing.tunnelToken || null,
      tunnelId: pairing.tunnelId || null,
      name: pairing.name,
      workDir: options['work-dir'] || previous.workDir || path.join(HOME, 'work'),
      apiPort: Number(options['api-port'] || previous.apiPort || 3101),
      copilot: options.copilot || previous.copilot || undefined,
    };
    saveConfig(config);
    log(`Paired as "${pairing.name}". Settings saved in ${CONFIG_PATH}.`);
    await runLoop(config, options);
    return;
  }
  const config = loadConfig();
  if (!config) throw new Error('This machine is not paired yet. In AI Space open Machines, add this machine, and run the command it shows.');
  if (options['work-dir']) config.workDir = options['work-dir'];
  if (command === 'status') {
    console.log(JSON.stringify({ url: config.url, name: config.name, workDir: config.workDir, apiPort: config.apiPort }, null, 2));
    return;
  }
  if (command !== 'run') throw new Error(`Unknown command "${command}". Use pair, run or status.`);
  await runLoop(config, options);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
