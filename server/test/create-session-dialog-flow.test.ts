import fs from 'fs';
import path from 'path';
import {
  buildCopilotLaunchArgs,
  buildCopilotLaunchCommand,
  buildNativeTerminalLaunch,
  type PermissionMode,
} from '../src/nodes/sessions/terminal-status';

const OUT = path.resolve(__dirname, '..', '..', '.test-output');
fs.mkdirSync(OUT, { recursive: true });
const DB_PATH = path.join(OUT, 'create-session-dialog-flow.db');
fs.rmSync(DB_PATH, { force: true });
process.env.CLI_MANAGER_DB_PATH = DB_PATH;

const { closeDb } = require('../src/db/db');
const { createSession, markSessionTerminalStarted } = require('../src/nodes/sessions/sessions');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const modes: PermissionMode[] = [
  'ask',
  'assisted',
  'workspace_tools',
  'workspace_tools_network',
  'full_access',
];
const styles = [
  { label: 'Interactive', noAskUser: false, stored: 0 },
  { label: 'Independent', noAskUser: true, stored: 1 },
] as const;

for (const mode of modes) {
  for (const style of styles) {
    const session = createSession({
      name: `${style.label} ${mode}`,
      permissionMode: mode,
      noAskUser: style.noAskUser,
    });
    check(`${style.label} ${mode} creation persists the selected options`,
      session.permission_mode === mode &&
      session.no_ask_user === style.stored &&
      session.active_permission_mode === null &&
      session.active_no_ask_user === null);

    const started = markSessionTerminalStarted(session.id, {
      permissionMode: mode,
      noAskUser: style.noAskUser,
    }, { runtimeId: `AIGraph-${mode}-${style.label}` });
    check(`${style.label} ${mode} launch snapshots active permissions`,
      started?.active_permission_mode === mode &&
      started.active_no_ask_user === style.stored);
  }
}

const launchPermissionCases: Array<[PermissionMode, boolean, string[]]> = [
  ['ask', false, []],
  ['ask', true, ['--no-ask-user']],
  ['assisted', false, ['-i', '/permissions assisted']],
  ['assisted', true, ['--no-ask-user', '-i', '/permissions assisted']],
  ['workspace_tools', false, ['--allow-all-tools', '--disallow-temp-dir']],
  ['workspace_tools', true, ['--allow-all-tools', '--disallow-temp-dir', '--no-ask-user']],
  ['workspace_tools_network', false, ['--allow-all-tools', '--allow-all-urls', '--disallow-temp-dir']],
  ['workspace_tools_network', true, ['--allow-all-tools', '--allow-all-urls', '--disallow-temp-dir', '--no-ask-user']],
  ['full_access', false, ['--allow-all']],
  ['full_access', true, ['--allow-all', '--no-ask-user']],
];

for (const [mode, noAskUser, expectedFlags] of launchPermissionCases) {
  check(`${mode} ${noAskUser ? 'Independent' : 'Interactive'} maps to Copilot CLI flags`,
    JSON.stringify(buildCopilotLaunchArgs(null, null, { mode, noAskUser })) === JSON.stringify(expectedFlags));
}

const winLaunch = buildNativeTerminalLaunch({
  platform: 'win32',
  sessionId: 'session/unsafe',
  launchToken: 'launch-token',
  sessionName: 'Win Session',
  workspaceDir: 'C:\\Work Space',
  copilotArgs: buildCopilotLaunchArgs('agent-coder', null, {
    mode: 'workspace_tools_network',
    noAskUser: true,
  }),
  copilotCommand: buildCopilotLaunchCommand('agent-coder', null, {
    mode: 'workspace_tools_network',
    noAskUser: true,
  }),
});
check('win32 launch uses Windows Terminal with a durable runtime id',
  winLaunch.executable === 'wt.exe' &&
  winLaunch.runtimeId === 'AIGraph-sessionunsafe-launch-token' &&
  JSON.stringify(winLaunch.args.slice(0, 9)) === JSON.stringify([
    '-w', 'AIGraph-sessionunsafe-launch-token', 'new-tab', '--title', 'Win Session',
    '--suppressApplicationTitle', '--startingDirectory', 'C:\\Work Space', 'powershell.exe',
  ]) &&
  winLaunch.args.at(-1)?.includes("'--no-ask-user'") === true);

const macLaunch = buildNativeTerminalLaunch({
  platform: 'darwin',
  sessionId: 'session-1',
  launchToken: 'ignored-on-mac',
  sessionName: 'Mac "Session"',
  workspaceDir: '/Users/me/Work Space/$literal`safe`',
  copilotArgs: ['--agent', 'agent-coder'],
  copilotCommand: buildCopilotLaunchCommand('agent-coder', null, {
    mode: 'workspace_tools',
    noAskUser: false,
  }),
});
const macScript = macLaunch.args[1];
check('darwin launch uses osascript and shell-quotes the workspace path',
  macLaunch.executable === 'osascript' &&
  macLaunch.args[0] === '-e' &&
  macScript.includes("cd '/Users/me/Work Space/$literal`safe`'") &&
  macScript.includes('copilot --agent agent-coder --allow-all-tools --disallow-temp-dir'));
check('darwin launch sanitizes the Terminal title before AppleScript insertion',
  macScript.includes('set launchedTab to do script') &&
  macScript.includes('set launchedTTY to tty of launchedTab') &&
  macScript.includes('if (tty of candidateTab) is launchedTTY') &&
  macScript.includes('set windowId to id of candidateWindow') &&
  macScript.includes('set custom title of launchedTab to "Mac Session"') &&
  !macScript.includes('window 1') &&
  !macScript.includes('Mac "Session"'));

// Linux: a desktop terminal runs the CLI as an argument vector, so a prompt
// with shell syntax stays one unexpanded argument.
const linuxBin = fs.mkdtempSync(path.join(OUT, 'linux-bin-'));
for (const name of ['gnome-terminal', 'xfce4-terminal', 'copilot']) {
  fs.writeFileSync(path.join(linuxBin, name), '', { mode: 0o755 });
}
const linuxPrompt = '--help $(touch injected) "quoted"';
const linuxLaunch = buildNativeTerminalLaunch({
  platform: 'linux',
  sessionId: 'session-1',
  launchToken: 'ignored-on-linux',
  sessionName: 'Linux Session',
  workspaceDir: '/home/me/Work Space',
  copilotArgs: buildCopilotLaunchArgs('agent-coder', null, {
    mode: 'workspace_tools',
    noAskUser: false,
  }, [], linuxPrompt),
  copilotCommand: 'copilot',
  env: { PATH: linuxBin, XDG_CURRENT_DESKTOP: 'X-Cinnamon' },
});
check('linux launch uses GNOME Terminal attached, in the workspace, titled',
  linuxLaunch.executable === path.join(linuxBin, 'gnome-terminal') &&
  JSON.stringify(linuxLaunch.args.slice(0, 4)) === JSON.stringify([
    '--wait',
    '--working-directory=/home/me/Work Space',
    '--title=Linux Session',
    '--',
  ]) &&
  linuxLaunch.args[4] === path.join(linuxBin, 'copilot'));
check('linux launch passes the prompt as one unexpanded argument',
  linuxLaunch.args.at(-1) === linuxPrompt &&
  linuxLaunch.args.at(-2) === '-i');
const linuxPreferred = buildNativeTerminalLaunch({
  platform: 'linux',
  sessionId: 'session-1',
  launchToken: 'ignored-on-linux',
  sessionName: 'Linux Session',
  workspaceDir: '/work',
  copilotArgs: [],
  copilotCommand: 'copilot',
  env: { PATH: linuxBin, TERMINAL: 'xfce4-terminal' },
});
check('linux launch honours a known $TERMINAL',
  linuxPreferred.executable === path.join(linuxBin, 'xfce4-terminal') &&
  linuxPreferred.args.includes('--disable-server'));
const linuxTerminalRejected = buildNativeTerminalLaunch({
  platform: 'linux',
  sessionId: 'session-1',
  launchToken: 'ignored-on-linux',
  sessionName: 'Linux Session',
  workspaceDir: '/work',
  copilotArgs: [],
  copilotCommand: 'copilot',
  env: { PATH: linuxBin, TERMINAL: 'gnome-terminal; touch injected' },
});
check('linux launch ignores a $TERMINAL with shell syntax',
  linuxTerminalRejected.executable === path.join(linuxBin, 'gnome-terminal'));

let unsupported = '';
try {
  buildNativeTerminalLaunch({
    platform: 'freebsd',
    sessionId: 'session-1',
    launchToken: 'launch-token',
    sessionName: 'Linux Session',
    workspaceDir: '/work',
    copilotArgs: [],
    copilotCommand: 'copilot',
  });
} catch (error) {
  unsupported = error instanceof Error ? error.message : String(error);
}
check('unsupported terminal platforms fail explicitly',
  unsupported.includes('macOS, Windows and Linux'));

closeDb();
fs.rmSync(DB_PATH, { force: true });
console.log(`\n${total - failed}/${total} create-session flow checks passed`);
process.exit(failed === 0 ? 0 : 1);
