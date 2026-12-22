import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';

const HOME = fs.mkdtempSync('/tmp/aig-'); // Unix socket paths must stay short
process.env.CLI_MANAGER_GUI_HELPER_DIR = HOME;

const {
  GUI_HELPER_SOURCE, buildGuiHelperPlist, execOsascript, guiHelperSocketPath,
  isLostLoginSessionError, setOsascriptRunnersForTests,
} = require('../src/system/mac-gui');

let total = 0;
let failed = 0;
function check(name: string, ok: boolean) {
  total += 1;
  if (!ok) failed += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}`);
}

type Result = [string | null, string];
const STALE = '63:69: syntax error: Expected end of line, etc. but found “script”. (-2741)';
const errorOf = (stderr: string) => new Error(`Command failed: osascript\n${stderr}`);

function fake(direct: () => Result, helper: () => Result) {
  const calls: string[] = [];
  const make = (name: string, behave: () => Result) =>
    (_args: string[], _options: unknown, callback: (e: Error | null, out: string, err: string) => void) => {
      calls.push(name);
      const [stderr, stdout] = behave();
      callback(stderr === null ? null : name === 'helper' && stderr === '' ? new Error('not reachable') : errorOf(stderr), stdout, stderr ?? '');
    };
  setOsascriptRunnersForTests({ direct: make('direct', direct), helper: make('helper', helper) });
  return calls;
}

function run(): Promise<{ error: Error | null; stdout: string }> {
  return new Promise((resolve) => execOsascript(['-e', 'x'], (error: Error | null, stdout: string) => resolve({ error, stdout })));
}

(async () => {
  check('compile failure after a session restart is a lost session', isLostLoginSessionError(errorOf(STALE)));
  check('"Can’t get application" is a lost session',
    isLostLoginSessionError(errorOf('39:52: execution error: Can’t get application "Terminal". (-1728)')));
  check('an ordinary missing-window error is not', !isLostLoginSessionError(errorOf('Can’t get window id 5. (-1728)')));

  let calls = fake(() => [null, '42\n'], () => [null, 'helper']);
  let result = await run();
  check('a working session runs osascript directly once', result.stdout === '42\n' && calls.join() === 'direct');

  calls = fake(() => ['execution error: boom (42)', ''], () => [null, 'helper']);
  result = await run();
  check('an ordinary script error is not retried', !!result.error && calls.join() === 'direct');

  if (process.platform === 'darwin') {
    calls = fake(() => [STALE, ''], () => [null, '7\n']);
    result = await run();
    check('a lost login session is retried through the GUI helper',
      result.error === null && result.stdout === '7\n' && calls.join() === 'direct,helper');
    calls.length = 0;
    result = await run();
    check('later calls go straight to the GUI helper', result.stdout === '7\n' && calls.join() === 'helper');

    calls = fake(() => [STALE, ''], () => ['', '']);
    result = await run();
    check('an unreachable helper reports the original error',
      !!result.error && /-2741/.test(result.error.message) && calls.join() === 'direct,helper');
  }
  setOsascriptRunnersForTests(null);

  const plist = buildGuiHelperPlist('/n/node', '/a & b/h.cjs', '/s.sock', '/l.log');
  check('the LaunchAgent runs in login sessions and restarts the helper',
    plist.includes('<string>Aqua</string>') && plist.includes('<key>KeepAlive</key>') &&
    plist.includes('<string>/a &amp; b/h.cjs</string>'));

  // Run the real helper program; a fake osascript is not possible, so it is
  // checked with an argument osascript rejects quickly.
  const dir = path.dirname(guiHelperSocketPath());
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'gui-helper.cjs');
  fs.writeFileSync(script, GUI_HELPER_SOURCE);
  const helper = spawn(process.execPath, [script, guiHelperSocketPath()], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !fs.existsSync(guiHelperSocketPath()); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 100));
  check('the helper socket is private to the user', (fs.statSync(guiHelperSocketPath()).mode & 0o777) === 0o600);

  const ask = (line: string) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    let reply = '';
    const socket = net.connect(guiHelperSocketPath());
    socket.on('connect', () => socket.write(line));
    socket.on('data', (chunk) => { reply += chunk; });
    socket.on('end', () => resolve(JSON.parse(reply)));
    socket.on('error', reject);
  });
  const bad = await ask('{"args":[1]}\n');
  check('the helper rejects non-text arguments', bad.code === 2 && /Invalid/.test(bad.stderr));
  if (process.platform === 'darwin') {
    const ok = await ask(`${JSON.stringify({ args: ['-e', 'return "pong"'] })}\n`);
    check('the helper runs osascript and returns its output', ok.code === 0 && ok.stdout.trim() === 'pong');
    const failing = await ask(`${JSON.stringify({ args: ['-e', 'error "boom" number 42'] })}\n`);
    check('the helper returns osascript errors', failing.code !== 0 && /boom \(42\)/.test(failing.stderr));
  }
  helper.kill();

  fs.rmSync(HOME, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} osascript session checks passed`);
  process.exit(failed === 0 ? 0 : 1);
})();
