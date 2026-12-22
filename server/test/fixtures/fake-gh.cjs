#!/usr/bin/env node
// Fake GitHub CLI for the codespace tests. `codespace ssh` behaves like the real one:
// it opens the reverse port forward (-R) and runs the command in a fake "codespace"
// (its own HOME, /workspaces mapped to a test folder). Every call is logged.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
const file = (name) => path.join(dir, name);
const flag = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null);
fs.appendFileSync(file('calls.jsonl'), `${JSON.stringify({
  args, home: process.env.HOME, token: process.env.GH_TOKEN ?? null, config: process.env.GH_CONFIG_DIR ?? null,
  capability: process.env.CLI_MANAGER_CAPABILITY_TOKEN ?? null,
})}\n`);

const [group, command] = args;
if (group === 'auth' && command === 'token') {
  console.log('fake-gh-token');
  process.exit(0);
}
if (group !== 'codespace') { console.error(`fake gh: unknown command ${args.join(' ')}`); process.exit(1); }

if (command === 'list') {
  const failure = flag('fail-list');
  if (failure) { console.error(failure); process.exit(1); }
  process.stdout.write(flag('list.json') ?? '[]');
  process.exit(0);
}
if (command === 'stop') process.exit(0);
if (command !== 'ssh') { console.error(`fake gh: unknown codespace command ${command}`); process.exit(1); }

const failure = flag('fail-ssh');
if (failure) { console.error(failure); process.exit(3); }

const rest = args.slice(args.indexOf('--') + 1);
let forward = null;
let remoteCommand = null;
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '-o') { i++; continue; }
  if (rest[i] === '-R') { forward = rest[++i]; continue; }
  remoteCommand = rest[i];
}
const root = process.env.FAKE_CS_ROOT;
const mapPaths = (text) => text.split('/workspaces/').join(`${root}/workspaces/`);
remoteCommand = mapPaths(remoteCommand);
// `bash -l -s` reads its script from stdin, like the real ssh passes it on.
const readsStdin = /^bash -l -s$/.test(remoteCommand);
const stdinText = readsStdin ? mapPaths(fs.readFileSync(0, 'utf8')) : null;
if (readsStdin) fs.appendFileSync(file('scripts.log'), `${stdinText}\n---\n`);

let child = null;
function run() {
  child = spawn('/bin/sh', ['-c', remoteCommand], {
    detached: true,
    cwd: path.join(root, 'home'),
    env: {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: path.join(root, 'home'),
      AI_SPACE_COPILOT: process.env.FAKE_CS_COPILOT,
      COPILOT_HOME: path.join(root, 'home', '.copilot'),
      REMOTE_TEST_LOG: process.env.REMOTE_TEST_LOG,
      AI_SPACE_RUNNER_NO_UPDATE: '1',
      AI_SPACE_RUNNER_TERMINAL: 'none',
    },
    stdio: [readsStdin ? 'pipe' : 'ignore', 'inherit', 'inherit'],
  });
  if (readsStdin) child.stdin.end(stdinText);
  child.on('exit', (code) => process.exit(code ?? 1));
}
// Like ssh: when this gh process ends, the remote command ends too.
const stop = () => {
  if (child?.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  process.exit(143);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

if (!forward) { run(); return; }
const [remotePort, host, localPort] = forward.split(':');
const server = net.createServer((socket) => {
  const upstream = net.connect(Number(localPort), host);
  socket.pipe(upstream).pipe(socket);
  socket.on('error', () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
});
server.once('error', (error) => { console.error(`Error: remote port forwarding failed for listen port ${remotePort}: ${error.message}`); process.exit(255); });
server.listen(Number(remotePort), '127.0.0.1', run);
