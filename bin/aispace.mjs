#!/usr/bin/env node
// `aispace`: start AI Space on this computer and open it in the browser.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT, 'server', 'dist', 'index.js');
const DEFAULT_PORT = 3001;

const HELP = `AI Space: a map of your AI CLI sessions, in your browser.

Usage: aispace [options]

  -p, --port <n>   Port to use (default ${DEFAULT_PORT})
      --no-open    Do not open the browser
  -v, --version    Show the version
  -h, --help       Show this help

AI Space keeps running while this terminal is open. Press Ctrl+C to stop it.
Your data is kept in ~/.aispace (set CLI_MANAGER_DATA_DIR to change it).`;

function fail(message) {
  console.error(`aispace: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { port: null, open: true, help: false, version: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '-v' || arg === '--version') options.version = true;
    else if (arg === '--no-open') options.open = false;
    else if (arg === '-p' || arg === '--port') options.port = argv[++i] ?? '';
    else if (arg.startsWith('--port=')) options.port = arg.slice('--port='.length);
    else fail(`unknown option "${arg}". Run aispace --help.`);
  }
  return options;
}

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
}

/** True when an AI Space server answers on this port. */
async function isAiSpace(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/local-capability`, {
      headers: { 'X-CLI-Manager-Bootstrap': '1' },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return false;
    const body = await res.json();
    return typeof body?.capability === 'string';
  } catch {
    return false;
  }
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

function openBrowser(url) {
  const custom = process.env.BROWSER;
  const [command, args] = custom
    ? [custom, [url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, {
      stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: !custom && process.platform === 'win32',
    });
    child.on('error', () => console.log(`Open ${url} in your browser.`));
    child.unref();
  } catch {
    console.log(`Open ${url} in your browser.`);
  }
}

function onPath(command) {
  const names = process.platform === 'win32' ? [`${command}.cmd`, `${command}.exe`, command] : [command];
  return (process.env.PATH || '').split(path.delimiter).some((dir) =>
    dir && names.some((name) => fs.existsSync(path.join(dir, name))));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return console.log(HELP);
  if (options.version) return console.log(readVersion());

  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) fail(`needs Node.js 20 or newer (you have ${process.versions.node}).`);

  const port = Number(options.port ?? process.env.PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`"${options.port}" is not a valid port.`);
  const url = `http://localhost:${port}`;
  // After a restart from Settings, the new copy must not open a second tab.
  const shouldOpen = options.open && process.env.AISPACE_BROWSER_OPENED !== '1';

  if (await isAiSpace(port)) {
    console.log(`AI Space is already running at ${url}`);
    if (shouldOpen) openBrowser(url);
    return;
  }
  if (!(await portIsFree(port))) {
    fail(`port ${port} is used by another app. Try: aispace --port ${port === 3005 ? 3006 : 3005}`);
  }
  if (!fs.existsSync(SERVER_ENTRY)) fail('AI Space is not built here. Run "npm run build" first.');

  // An installed package is replaced on upgrade, so it keeps everything in its own folder.
  // That folder is separate from a source checkout's ~/.cli-manager, so the two never mix.
  // A source checkout keeps using server/cli-manager.db and ~/.cli-manager, like "npm start".
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    const dataDir = process.env.CLI_MANAGER_DATA_DIR || path.join(os.homedir(), '.aispace');
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.CLI_MANAGER_DATA_DIR = dataDir;
    process.env.CLI_MANAGER_DB_PATH ||= path.join(dataDir, 'aispace.db');
  }
  process.env.PORT = String(port);

  if (!onPath('copilot') && !onPath('claude')) {
    console.log('Note: no AI CLI was found. Install GitHub Copilot CLI (npm install -g @github/copilot) or Claude Code to run sessions.');
  }
  console.log(`Starting AI Space ${readVersion()}…`);
  createRequire(import.meta.url)(SERVER_ENTRY);

  const deadline = Date.now() + 60_000;
  while (!(await isAiSpace(port))) {
    if (Date.now() > deadline) fail(`AI Space did not answer on ${url} within a minute.`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(`\nAI Space is ready: ${url}\nPress Ctrl+C to stop.\n`);
  if (shouldOpen) {
    openBrowser(url);
    process.env.AISPACE_BROWSER_OPENED = '1';
  }
}

main().catch((error) => fail(error?.message || String(error)));
