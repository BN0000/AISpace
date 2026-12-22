import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildCopilotLaunchCommand } from '../src/nodes/sessions/terminal-status';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-permissions-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { closeDb } = require('../src/db/db');
const {
  TERMINAL_STARTUP_GRACE_MS,
  createSession,
  getSession,
  isTerminalStartupGraceActive,
  markSessionTerminalClosed,
  markSessionTerminalObserved,
  markSessionTerminalStarted,
  recordSessionTerminalProcess,
  updateSession,
} = require('../src/nodes/sessions/sessions');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const defaults = createSession('Safe session');
check('new sessions default to interactive approval',
  defaults.permission_mode === 'ask' && defaults.no_ask_user === 0);
check('idle sessions have no active launch permissions',
  defaults.active_permission_mode === null && defaults.active_no_ask_user === null);
check('idle sessions have no native terminal runtime',
  defaults.terminal_runtime_state === 'inactive' &&
  defaults.terminal_launch_generation === 0);

const autonomous = createSession({
  name: 'Autonomous session',
  permissionMode: 'workspace_tools_network',
  noAskUser: true,
});
check('creation persists the selected permission preset',
  autonomous.permission_mode === 'workspace_tools_network');
check('creation persists independent working style', autonomous.no_ask_user === 1);

const started = markSessionTerminalStarted(autonomous.id);
check('terminal launch captures active permissions',
  started?.active_permission_mode === 'workspace_tools_network' &&
  started.active_no_ask_user === 1);
check('terminal launch creates a durable starting generation',
  started?.terminal_runtime_state === 'starting' &&
  started.terminal_launch_generation === 1 &&
  isTerminalStartupGraceActive(started));
const observed = markSessionTerminalObserved(
  autonomous.id,
  started!.terminal_launch_generation,
  'waiting'
);
check('first live observation advances the same launch generation',
  observed?.terminal_runtime_state === 'waiting');

updateSession(autonomous.id, { permission_mode: 'full_access', no_ask_user: 0 });
const pending = getSession(autonomous.id);
check('runtime permissions do not change when configuration changes',
  pending?.active_permission_mode === 'workspace_tools_network' &&
  pending.active_no_ask_user === 1);

const stopped = markSessionTerminalClosed(autonomous.id);
check('closing the terminal clears active launch permissions',
  stopped?.active_permission_mode === null && stopped.active_no_ask_user === null);
check('closing the terminal preserves the next launch configuration',
  stopped?.permission_mode === 'full_access' && stopped.no_ask_user === 0);

updateSession(autonomous.id, { permission_mode: 'full_access', no_ask_user: 1 });
const exactLaunch = markSessionTerminalStarted(autonomous.id, {
  permissionMode: 'ask',
  noAskUser: false,
});
check('active state records the exact command settings despite a concurrent saved change',
  exactLaunch?.permission_mode === 'full_access'
  && exactLaunch.no_ask_user === 1
  && exactLaunch.active_permission_mode === 'ask'
  && exactLaunch.active_no_ask_user === 0);
markSessionTerminalClosed(autonomous.id);

const firstResume = markSessionTerminalStarted(autonomous.id, {
  permissionMode: 'workspace_tools',
  noAskUser: false,
}, {
  runtimeId: 'AIGraph-session-first',
  startedAt: '2026-09-14T06:00:00.000Z',
});
const secondResume = markSessionTerminalStarted(autonomous.id, {
  permissionMode: 'workspace_tools_network',
  noAskUser: true,
}, {
  runtimeId: 'AIGraph-session-second',
  startedAt: new Date().toISOString(),
});
check('Windows startup grace expires deterministically for an unobserved launch',
  !isTerminalStartupGraceActive(
    firstResume!,
    Date.parse(firstResume!.terminal_launch_started_at!) + TERMINAL_STARTUP_GRACE_MS + 1
  ));
const staleClose = markSessionTerminalClosed(
  autonomous.id,
  firstResume!.terminal_launch_generation
);
check('a stale startup poll cannot clear a newer Windows resume generation',
  staleClose === null &&
  getSession(autonomous.id)?.terminal_launch_generation ===
    secondResume?.terminal_launch_generation &&
  getSession(autonomous.id)?.terminal_runtime_id === 'AIGraph-session-second' &&
  getSession(autonomous.id)?.active_permission_mode === 'workspace_tools_network');
check('a stale process discovery cannot replace the current Windows identity',
  recordSessionTerminalProcess(
    autonomous.id,
    firstResume!.terminal_launch_generation,
    { processId: 111, startedAt: '2026-09-14T06:00:00.000Z' }
  ) === null);
const processRecorded = recordSessionTerminalProcess(
  autonomous.id,
  secondResume!.terminal_launch_generation,
  { processId: 222, startedAt: '2026-09-14T06:01:00.000Z' }
);
check('the current Windows process identity is durably recorded',
  processRecorded?.terminal_process_id === 222 &&
  processRecorded.terminal_process_started_at === '2026-09-14T06:01:00.000Z');
markSessionTerminalClosed(autonomous.id, secondResume!.terminal_launch_generation);

const launchCases = [
  ['ask', 'copilot'],
  ['assisted', "copilot -i '/permissions assisted'"],
  ['workspace_tools', 'copilot --allow-all-tools --disallow-temp-dir'],
  ['workspace_tools_network', 'copilot --allow-all-tools --allow-all-urls --disallow-temp-dir'],
  ['full_access', 'copilot --allow-all'],
] as const;
for (const [mode, expected] of launchCases) {
  check(`${mode} maps to the expected CLI flags`,
    buildCopilotLaunchCommand(null, null, { mode, noAskUser: false }) === expected);
}
check('independent working style appends no-ask-user',
  buildCopilotLaunchCommand(null, null, {
    mode: 'workspace_tools_network',
    noAskUser: true,
  }) === 'copilot --allow-all-tools --allow-all-urls --disallow-temp-dir --no-ask-user');

check('status notifications start unmuted', defaults.notifications_muted === 0);
updateSession(defaults.id, { notifications_muted: true });
check('muting status notifications is saved', getSession(defaults.id)?.notifications_muted === 1);
updateSession(defaults.id, { name: 'Renamed safe session' });
check('other edits keep the mute', getSession(defaults.id)?.notifications_muted === 1);
updateSession(defaults.id, { notifications_muted: false });
check('unmuting is saved', getSession(defaults.id)?.notifications_muted === 0);

const { cardStyleValue } = require('../src/nodes/node-style');
const { getDb } = require('../src/db/db');
check('card colors are limited to the four choices',
  'error' in cardStyleValue('card_color', 'purple') && 'error' in cardStyleValue('card_color', 3));
check('card sizes are limited to small, medium and large', 'error' in cardStyleValue('card_size', 'huge'));
check('medium and empty mean the default card look',
  cardStyleValue('card_size', 'medium').value === null && cardStyleValue('card_color', '').value === null);
getDb().prepare("UPDATE sessions SET updated_at = '2020-01-01 00:00:00' WHERE id = ?").run(defaults.id);
updateSession(defaults.id, { card_size: 'large', card_color: 'amber' });
const styled = getSession(defaults.id);
check('card size and color are saved', styled?.card_size === 'large' && styled.card_color === 'amber');
check('changing the card look does not count as activity', styled?.updated_at === '2020-01-01 00:00:00');
updateSession(defaults.id, { card_color: null });
check('resetting the card color is saved', getSession(defaults.id)?.card_color === null);

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} session permission checks passed`);
process.exit(failed === 0 ? 0 : 1);
