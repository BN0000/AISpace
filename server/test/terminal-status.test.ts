import {
  classifyProcesses,
  buildCloseTerminalScript,
  buildCopilotLaunchCommand,
  buildCopilotPermissionArgs,
  buildStatusScript,
  buildWindowsRuntimeIdentityScript,
  buildWindowsStopProcessScript,
  buildWindowsTerminalArgs,
  buildWindowsTerminalFocusArgs,
  buildWindowsTerminalRuntimeId,
  buildWindowsProcessStatusScript,
  buildReadTabScript,
  buildTypeLineScript,
  cleanTypedText,
  copilotInputHolds,
  copilotInputIdle,
  copilotInputHasText,
  parseTabRead,
  tabRunsCopilot,
  isCopilotConversationSaved,
  parseWindowsRuntimeIdentity,
  readCopilotPermissionMode,
  resolveLiveStatus,
} from '../src/nodes/sessions/terminal-status';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Copilot's saved permission history for a conversation.
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aispace-perm-'));
const writeEvents = (id: string, lines: string[]) => {
  fs.mkdirSync(path.join(stateDir, id), { recursive: true });
  fs.writeFileSync(path.join(stateDir, id, 'events.jsonl'), lines.join('\n'));
};
const permEvent = (mode: string) => JSON.stringify({ type: 'session.permissions_changed', data: { allowAllPermissionMode: mode } });
writeEvents('switched-back', [permEvent('auto'), JSON.stringify({ type: 'user.message', data: {} }), permEvent('on')]);
writeEvents('assisted', [permEvent('on'), permEvent('auto'), JSON.stringify({ type: 'assistant.message', data: {} }), '{"type":"session.permissions_changed","data":{"allowAll']);
writeEvents('never-changed', [JSON.stringify({ type: 'session.start', data: {} })]);

/**
 * Cases below are the exact process lists observed from Terminal.app via
 * `processes of tab 1 of window id N` on macOS.
 */
const cases: Array<[string, string[], 'running' | 'waiting']> = [
  ['Copilot at its prompt', ['login', '-zsh', 'copilot'], 'waiting'],
  ['Copilot running a shell tool', ['login', '-zsh', 'copilot', 'bash'], 'running'],
  ['Copilot running a node tool', ['login', '-zsh', 'copilot', 'node'], 'running'],
  ['bare shell prompt', ['login', '-zsh'], 'waiting'],
  ['shell running a command', ['login', '-zsh', 'sleep'], 'running'],
  ['bash login shell at prompt', ['login', '-bash'], 'waiting'],
  ['empty/unreadable list', [], 'waiting'],
  ['whitespace is ignored', ['login', ' -zsh ', ' copilot '], 'waiting'],
  // Copilot keeps `caffeinate -dis -w <pid>` alive for its whole lifetime
  ['Copilot idle with its keep-awake helper', ['login', '-zsh', 'copilot', 'caffeinate'], 'waiting'],
  ['Copilot busy with its keep-awake helper', ['login', '-zsh', 'copilot', 'caffeinate', 'bash'], 'running'],
];

// A message listener (sh listen.sh -> curl, or sleep between retries) is not work
const listeningCases: Array<[string, string[], 'running' | 'waiting']> = [
  ['listener waiting on curl', ['login', '-zsh', 'copilot', 'caffeinate', 'bash', 'sh', 'curl'], 'waiting'],
  ['listener sleeping between retries', ['login', '-zsh', 'copilot', 'sh', 'sleep'], 'waiting'],
  ['real work beside the listener', ['login', '-zsh', 'copilot', 'sh', 'curl', 'node'], 'running'],
];

let failed = 0;
for (const [name, input, expected] of cases) {
  const actual = classifyProcesses(input);
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} -> ${actual}${ok ? '' : ` (expected ${expected})`}`);
}
for (const [name, input, expected] of listeningCases) {
  const actual = classifyProcesses(input, true);
  const notListening = classifyProcesses(input);
  const ok = actual === expected && notListening === 'running';
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} -> ${actual} (not listening: ${notListening})`);
}

// A tab that cannot be read must not look like a closed window
const script = buildStatusScript(1234);
const titled = buildStatusScript(1234, 'My Session');
const quoted = buildStatusScript(1234, 'Say "hi" \\ now');
const windowsRuntimeId = buildWindowsTerminalRuntimeId(
  'session/unsafe',
  'launch-token'
);
const windowsArgs = buildWindowsTerminalArgs(
  windowsRuntimeId,
  'My Session',
  'C:\\Work Space',
  ['--agent', 'agent-coder', '--allow-all-tools', '--disallow-temp-dir']
);
const windowsFocusArgs = buildWindowsTerminalFocusArgs(windowsRuntimeId);
const windowsStatusScript = buildWindowsProcessStatusScript(4321);
const windowsListeningScript = buildWindowsProcessStatusScript(4321, true);
const windowsIdentityScript = buildWindowsRuntimeIdentityScript(windowsRuntimeId);
const windowsStopScript = buildWindowsStopProcessScript(
  4321,
  '2026-09-14T06:00:00.000Z'
);
const closeScript = buildCloseTerminalScript(1234);
let interactiveFlowError = '';
try {
  buildCopilotPermissionArgs(
    { mode: 'ask', noAskUser: false },
    { nonInteractive: true }
  );
} catch (error) {
  interactiveFlowError = error instanceof Error ? error.message : String(error);
}
const checks: Array<[string, boolean]> = [
  ['windows status ignores listener shells only while listening',
    windowsListeningScript.includes('"powershell.exe"') && windowsListeningScript.includes('"curl.exe"')
    && !windowsStatusScript.includes('"powershell.exe"') && windowsStatusScript.includes('"conhost.exe"')],
  ['closed and unknown are distinct outcomes',
    script.includes('return "closed"') && script.includes('return "unknown"')],
  // Terminal keeps a stale window object after close, so `exists` reports true.
  // Liveness must come from the tab count instead.
  ['liveness uses tab count, not `exists`',
    script.includes('count of tabs') && !script.includes('exists window')],
  ['process read is guarded separately from liveness',
    script.indexOf('return "closed"') < script.indexOf('processes of tab')],
  // Copilot sets its own title once it starts, so the session name has to be
  // re-asserted rather than set once at spawn
  ['a title is re-asserted on every poll', titled.includes('set custom title')],
  ['the title is only written when it differs',
    titled.includes('is not "My Session"')],
  ['no title work happens when none is given', !script.includes('custom title')],
  ['quotes and backslashes are stripped from the title',
    quoted.includes('Say hi  now') && !quoted.includes('\\')],
  ['liveness is still checked before the title',
    titled.indexOf('count of tabs') < titled.indexOf('custom title')],
  ['a retained conversation is resumed',
    buildCopilotLaunchCommand('agent-coder', '1234-abcd') === 'copilot --resume=1234-abcd'],
  ['a new session starts with its assigned agent',
    buildCopilotLaunchCommand('agent-coder', null) === 'copilot --agent agent-coder'],
  ['unsafe stored identifiers are never added to the shell command',
    buildCopilotLaunchCommand('agent-coder', 'bad; command') === 'copilot --agent agent-coder'],
  ['a new conversation starts with its agent under the id already linked to its card',
    buildCopilotLaunchCommand('agent-coder', '0f8fad5b-d9cb-469f-a165-70867728950e', undefined, [], null, [], { newConversation: true })
      === 'copilot --agent agent-coder --session-id=0f8fad5b-d9cb-469f-a165-70867728950e'],
  ['an unsafe identifier never names a new conversation',
    buildCopilotLaunchCommand('agent-coder', 'bad; command', undefined, [], null, [], { newConversation: true })
      === 'copilot --agent agent-coder'],
  ['a conversation Copilot saved can be resumed', isCopilotConversationSaved('never-changed', stateDir)],
  ['an unsaved or unsafe conversation is not resumed',
    !isCopilotConversationSaved('not-saved-yet', stateDir) && !isCopilotConversationSaved('../never-changed', stateDir)],
  ['workspace-scoped tool access excludes the system temp directory',
    JSON.stringify(buildCopilotPermissionArgs({
      mode: 'workspace_tools',
      noAskUser: false,
    })) === JSON.stringify(['--allow-all-tools', '--disallow-temp-dir'])],
  ['workspace and network access remains path-restricted',
    JSON.stringify(buildCopilotPermissionArgs({
      mode: 'workspace_tools_network',
      noAskUser: false,
    })) === JSON.stringify([
      '--allow-all-tools', '--allow-all-urls', '--disallow-temp-dir',
    ])],
  // Copilot CLI 1.0.122+ exits when an interactive terminal gets --assisted-approval.
  ['an interactive assisted terminal gets no assisted-approval flag',
    JSON.stringify(buildCopilotPermissionArgs({ mode: 'assisted', noAskUser: false })) === '[]'],
  ['an assisted terminal switches to assisted mode before anything else',
    buildCopilotLaunchCommand(null, '1234-abcd', { mode: 'assisted', noAskUser: false }, [], 'Start your listener')
      === "copilot --resume=1234-abcd -i '/permissions assisted'"],
  ['an assisted conversation that is already assisted keeps its first prompt',
    buildCopilotLaunchCommand(null, '1234-abcd', { mode: 'assisted', noAskUser: false }, [], 'Start your listener', [], { assistedActive: true })
      === "copilot --resume=1234-abcd -i 'Start your listener'"],
  ['other modes keep their first prompt',
    buildCopilotLaunchCommand(null, null, { mode: 'ask', noAskUser: false }, [], 'Hi') === 'copilot -i Hi'],
  ['the saved mode is the last permission change',
    readCopilotPermissionMode('switched-back', stateDir) === 'on'],
  ['a partly written last line is skipped',
    readCopilotPermissionMode('assisted', stateDir) === 'auto'],
  ['no saved mode without a permission change, history, or safe id',
    readCopilotPermissionMode('never-changed', stateDir) === null &&
    readCopilotPermissionMode('missing', stateDir) === null &&
    readCopilotPermissionMode('../assisted', stateDir) === null &&
    readCopilotPermissionMode(null, stateDir) === null],
  ['specific configured paths, URLs, and independent work are preserved',
    JSON.stringify(buildCopilotPermissionArgs({
      mode: 'workspace_tools',
      noAskUser: true,
      allowedPaths: ['C:\\Approved Work'],
      allowedUrls: ['https://example.com'],
    })) === JSON.stringify([
      '--allow-all-tools', '--disallow-temp-dir',
      '--add-dir', 'C:\\Approved Work',
      '--allow-url', 'https://example.com',
      '--no-ask-user',
    ])],
  ['unattended assisted approval keeps the safety judge instead of silently elevating',
    JSON.stringify(buildCopilotPermissionArgs(
      { mode: 'assisted', noAskUser: false },
      { nonInteractive: true }
    )) === JSON.stringify([
      '--allow-all-tools', '--experimental', '--assisted-approval',
    ])],
  ['interactive approval is rejected for unattended prompt mode',
    interactiveFlowError.includes('cannot run in an unattended agent flow') &&
    interactiveFlowError.includes('Change this session')],
  ['Windows launches receive a unique durable runtime identity',
    windowsRuntimeId === 'AIGraph-sessionunsafe-launch-token'],
  ['Windows Terminal receives arguments without shell interpolation',
    JSON.stringify(windowsArgs.slice(0, 9)) === JSON.stringify([
      '-w', windowsRuntimeId,
      'new-tab',
      '--title', 'My Session',
      '--suppressApplicationTitle',
      '--startingDirectory', 'C:\\Work Space',
      'powershell.exe',
    ]) &&
    windowsArgs.includes('-Command') &&
    windowsArgs.at(-1)?.includes(`AIGRAPH_MANAGED_RUNTIME_ID = '${windowsRuntimeId}'`) === true &&
    windowsArgs.at(-1)?.includes("'--disallow-temp-dir'") === true],
  ['control characters in a first prompt are written as escapes, never typed raw',
    (() => {
      const command = buildCopilotLaunchCommand(null, null, { mode: 'ask', noAskUser: false }, [], 'a\u0015b\u0003c\nd');
      return !/[\u0000-\u001F\u007F]/.test(command) && command.includes("-i $'a\\x15b\\x03c\\nd'");
    })()],
  ['typed text keeps line breaks and drops other control characters',
    cleanTypedText('one\r\ntwo\u0015\u001b[0m\tthree\u009b') === 'one\ntwo[0m\tthree'],
  ['curly single quotes cannot end a PowerShell string',
    buildWindowsTerminalArgs(windowsRuntimeId, 'T', 'C:\\', ['-i', 'it\u2019s; calc']).at(-1)!
      .includes("'it\u2019\u2019s; calc'")],
  ['Windows Terminal can focus the existing named window',
    JSON.stringify(windowsFocusArgs) === JSON.stringify([
      '-w', windowsRuntimeId, 'focus-tab', '-t', '0',
    ])],
  ['Windows runtime discovery uses the exact random identity and excludes its own probe',
    windowsIdentityScript.includes(`$token = '${windowsRuntimeId}'`) &&
    windowsIdentityScript.includes('$_.ProcessId -ne $PID') &&
    windowsIdentityScript.includes('$_.CommandLine.Contains($token)')],
  ['Windows runtime identity output is validated before persistence',
    JSON.stringify(parseWindowsRuntimeIdentity(
      '{"processId":4321,"startedAt":"2026-09-14T06:00:00.000Z"}'
    )) === JSON.stringify({
      processId: 4321,
      startedAt: '2026-09-14T06:00:00.000Z',
    }) &&
    parseWindowsRuntimeIdentity('missing') === null],
  ['Windows status probe follows Copilot descendants',
    windowsStatusScript.includes('$root = 4321') &&
    windowsStatusScript.includes('ParentProcessId -eq $parent') &&
    windowsStatusScript.includes('Write-Output "running"') &&
    windowsStatusScript.includes('Write-Output "waiting"') &&
    windowsStatusScript.includes('Write-Output "closed"')],
  ['an open Copilot turn overrides an idle-looking process list',
    resolveLiveStatus('waiting', true, 0) === 'running'],
  ['running sub-agents override an idle-looking parent process',
    resolveLiveStatus('waiting', false, 2) === 'running'],
  ['a genuinely idle session remains waiting',
    resolveLiveStatus('waiting', false, 0) === 'waiting'],
  ['explicit termination closes the exact managed Terminal window',
    closeScript.includes('window id 1234') && closeScript.includes('close targetWindow')],
  ['an already closed managed Terminal window is safe to terminate again',
    closeScript.includes('return "already_closed"')],
  ['terminating a stale window does not relaunch Terminal',
    closeScript.startsWith('if application "Terminal" is not running')],
  ['Windows termination verifies exact PID generation before stopping its tree',
    windowsStopScript.includes('$root = 4321') &&
    windowsStopScript.includes('$actualStart -ne $expectedStart') &&
    windowsStopScript.includes('Stop-Process -Id $descendants[$index]') &&
    windowsStopScript.includes('Stop-Process -Id $root') &&
    !windowsStopScript.includes('taskkill') &&
    !windowsStopScript.includes('Get-Process -Name')],
];

// Copilot screens as Terminal.app reports them (trailing padding kept).
const rule = '─'.repeat(90);
const screen = (...tail: string[]) => [
  '● Done. PONG', '', '',
  ' ~/work/session                                                    Session: 9.19 AIC used ',
  ...tail,
  '', '', '',
].map((line) => line.padEnd(100)).join('\n');
const footer = ' ← open sidebar · Autopilot (limited) · Manual Approval · / commands · tab next tab';
const idleScreen = screen(rule, '❯ ', rule, footer);
const idleTallBox = screen(rule, '❯ ', '', rule, footer);
const draftScreen = screen(rule, '❯ this is a draft the user is still writing and has not sent yet', rule, footer);
const wrappedDraft = screen(rule, '❯ a long draft that wraps', '  onto a second line', rule, footer);
const runningScreen = screen('◉ Thinking (Esc to cancel)', rule, '❯ ', rule, footer);
const workingFooter = screen(rule, '❯ ', rule, ' Autopilot · Allow All · ◉ Working · 194 B ctrl+c interrupt    Claude Haiku 4.5');
const menuScreen = [
  '● Launch extension "ai-space"?', '', '❯ 1. Yes', '  2. Yes, always', '  3. No',
  '', ' ↑↓ to navigate · Enter to select · Esc to cancel',
].join('\n');
const promptInMenu = screen(rule, '❯ ', rule, ' ↑↓ to navigate · Enter to select');
const shellScreen = 'Last login: Mon\nuser@mac ~ % ';
const nudge = '[AI Space] You have a new message from "Alpha". Read your inbox now.';
const typedScreen = screen(rule, `❯ ${nudge}`, rule, footer);
const sentScreen = screen(`❯ ${nudge}`, '', '◉ Thinking (Esc to cancel)', rule, '❯ ', rule, footer);
checks.push(
  ['nudge: an empty Copilot prompt is idle', copilotInputIdle(idleScreen) && copilotInputIdle(idleTallBox)],
  ['nudge: a draft is not idle', !copilotInputIdle(draftScreen) && !copilotInputIdle(wrappedDraft)],
  ['nudge: a running turn is not idle', !copilotInputIdle(runningScreen) && !copilotInputIdle(workingFooter)],
  ['nudge: a menu or dialog is not idle', !copilotInputIdle(menuScreen) && !copilotInputIdle(promptInMenu)],
  ['nudge: a plain shell is not idle', !copilotInputIdle(shellScreen) && !copilotInputIdle('')],
  ['nudge: typed text still in the box is detected', copilotInputHolds(typedScreen, nudge)],
  ['chat: any text left in the box (also a collapsed paste) is seen',
    copilotInputHasText(typedScreen) && copilotInputHasText(draftScreen)
      && !copilotInputHasText(idleScreen) && !copilotInputHasText(sentScreen) && !copilotInputHasText('')],
  ['nudge: sent text (echoed above the box) is not in the box',
    !copilotInputHolds(sentScreen, nudge) && !copilotInputHolds(idleScreen, nudge) && !copilotInputHolds(draftScreen, nudge)],
  ['nudge: tab read splits processes from the screen', (() => {
    const parsed = parseTabRead(`login|-zsh|copilot|caffeinate\n<<<AISPACE-SCREEN>>>\n${idleScreen}`);
    return !!parsed && tabRunsCopilot(parsed.processes) && copilotInputIdle(parsed.screen)
      && parseTabRead('unknown') === null && !tabRunsCopilot(['login', '-zsh']);
  })()],
  ['nudge: typed line is one quoted line with no control keys', (() => {
    const script = buildTypeLineScript(42, 'a "quoted" \\ name\nnext\u0015');
    return script === 'tell application "Terminal" to do script "a \\"quoted\\" \\\\ name next" in tab 1 of window id 42'
      && buildReadTabScript(42).includes('contents of tab 1 of window id 42');
  })()],
);

for (const [name, ok] of checks) {
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

fs.rmSync(stateDir, { recursive: true, force: true });
console.log(`\n${cases.length + checks.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
