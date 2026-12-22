#!/usr/bin/env node
// Install the `aispace` package into a temporary folder and check the command end to end.
//   npm run test:package                     # pack (builds first), then test
//   node scripts/test-aispace-package.mjs <tgz>
// It uses a temporary HOME, so it never touches your AI Space data.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  console.log('Skipped: this check runs on macOS and Linux.');
  process.exit(0);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '0.0.0-test';
let tgz = process.argv[2];
if (!tgz) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'package-aispace.mjs'), '--version', VERSION], { stdio: 'inherit' });
  tgz = path.join(ROOT, 'release', `aispace-cli-${VERSION}.tgz`);
}
tgz = path.resolve(tgz);
const expectedVersion = /aispace-cli-(.+)\.tgz$/.exec(tgz)?.[1];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aispace-pkg-'));
const prefix = path.join(tmp, 'prefix');
const home = path.join(tmp, 'home');
const opened = path.join(tmp, 'opened.txt');
const browser = path.join(tmp, 'browser.sh');
fs.mkdirSync(home);
// Data of a source checkout on the same computer. The installed command must never touch it.
const checkoutDbFile = path.join(home, '.cli-manager', 'databases', '00000000-0000-4000-8000-000000000001.sqlite');
fs.mkdirSync(path.dirname(checkoutDbFile), { recursive: true });
fs.writeFileSync(checkoutDbFile, 'keep me');
fs.writeFileSync(browser, `#!/bin/sh\necho "$1" >> "${opened}"\n`, { mode: 0o755 });

let failures = 0;
const check = (ok, message) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${message}`);
  if (!ok) failures += 1;
};
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readOpened = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n') : []);

let server;
try {
  execFileSync('npm', ['install', '-g', '--prefix', prefix, '--no-fund', '--no-audit', tgz], { stdio: 'inherit' });
  const bin = path.join(prefix, 'bin', 'aispace');
  const installDir = path.join(prefix, 'lib', 'node_modules', 'aispace-cli');
  check(fs.existsSync(bin), 'npm install -g adds the aispace command');

  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLI_MANAGER_') && k !== 'PORT')), HOME: home, BROWSER: browser };
  const version = execFileSync(bin, ['--version'], { env, encoding: 'utf8' }).trim();
  check(version === expectedVersion, `aispace --version prints ${expectedVersion} (got ${version})`);

  const port = await freePort();
  const url = `http://localhost:${port}`;
  let output = '';
  server = spawn(bin, ['--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { output += d; });
  server.stderr.on('data', (d) => { output += d; });
  const deadline = Date.now() + 90_000;
  while (!output.includes('AI Space is ready') && server.exitCode === null && Date.now() < deadline) await sleep(250);
  check(output.includes(`AI Space is ready: ${url}`), 'aispace starts the server and says where it is');
  if (!output.includes('AI Space is ready')) console.log(output);
  await sleep(500);
  check(readOpened()[0] === url, 'the browser is opened at the AI Space address');

  const page = await (await fetch(`${url}/`)).text();
  check(page.includes('<div id="root">'), 'the web page is served');
  const { capability } = await (await fetch(`${url}/api/local-capability`, { headers: { 'X-CLI-Manager-Bootstrap': '1' } })).json();
  const info = await (await fetch(`${url}/api/system/info`, { headers: { 'X-CLI-Manager-Capability': capability } })).json();
  check(info.version === `v${expectedVersion}`, `Settings shows version v${expectedVersion} (got ${info.version})`);
  const dataDir = path.join(home, '.aispace');
  const dbPath = path.join(dataDir, 'aispace.db');
  check(info.paths?.database === dbPath && fs.existsSync(dbPath), 'the database lives in ~/.aispace, not in the install folder');
  check(info.paths?.data === dataDir && info.paths?.workspaces === path.join(dataDir, 'workspaces') && info.paths?.backups === path.join(dataDir, 'backups'),
    'all AI Space files live in ~/.aispace');
  check(fs.readFileSync(checkoutDbFile, 'utf8') === 'keep me' && fs.readdirSync(path.join(home, '.cli-manager')).join() === 'databases',
    'the data in ~/.cli-manager is left alone');
  check(!fs.existsSync(path.join(installDir, 'server', 'cli-manager.db')), 'nothing is written into the install folder');
  const skill = path.join(installDir, '.github', 'skills', 'ai-space-cognition', 'SKILL.md');
  check(fs.existsSync(skill), 'the AI Space skills ship with the package');

  const again = execFileSync(bin, ['--port', String(port)], { env, encoding: 'utf8' });
  await sleep(500);
  check(again.includes('already running') && readOpened().length === 2, 'running aispace again just opens the browser');

  server.kill('SIGINT');
  const stopBy = Date.now() + 15_000;
  while (server.exitCode === null && server.signalCode === null && Date.now() < stopBy) await sleep(200);
  check(server.exitCode !== null || server.signalCode !== null, 'Ctrl+C stops AI Space');
} finally {
  if (server && server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll package checks passed');
process.exit(failures ? 1 : 0);
