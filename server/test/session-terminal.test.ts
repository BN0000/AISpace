import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-terminal-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { closeDb, getDb } = require('../src/db/db');
const {
  assignAgent,
  createSession,
  detachDuplicateTerminalWindowBindings,
  detachIncompleteMacTerminalLaunches,
  getSession,
  markSessionTerminalClosed,
  markSessionTerminalObserved,
  markSessionTerminalStarted,
  recordSessionTerminalWindow,
  updateAgentStatus,
  updateSession,
} = require('../src/nodes/sessions/sessions');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const session = createSession('Persistent session', 120, 240);
assignAgent(session.id, 'agent-coder', 'primary');
updateSession(session.id, { status: 'running', copilot_session_id: 'copilot-history' });
updateAgentStatus(session.id, 'agent-coder', 'running');
const launched = markSessionTerminalStarted(
  session.id,
  undefined,
  { windowId: 1234 }
);
markSessionTerminalObserved(
  session.id,
  launched!.terminal_launch_generation,
  'running'
);

const stopped = markSessionTerminalClosed(session.id);
check('closed terminal keeps the session', stopped?.id === session.id);
check('closed terminal clears only its window binding', stopped?.terminal_window_id === null);
check('closed terminal clears native runtime truth',
  stopped?.terminal_runtime_state === 'inactive' &&
  stopped.terminal_runtime_id === null &&
  stopped.terminal_process_id === null);
check('closed terminal marks the session idle', stopped?.status === 'idle');
check('Copilot history binding is preserved', stopped?.copilot_session_id === 'copilot-history');
check('position is preserved', stopped?.position_x === 120 && stopped?.position_y === 240);
check('assigned agents are preserved and marked idle',
  stopped?.agents.length === 1 && stopped.agents[0].status === 'idle');
check('session remains available for terminal relaunch', getSession(session.id)?.id === session.id);
check('unknown session returns null', markSessionTerminalClosed('missing') === null);

const owner = createSession('Window owner');
updateSession(owner.id, { copilot_session_id: 'owner-history' });
const ownerStarted = markSessionTerminalStarted(owner.id);
const ownerAttachment = recordSessionTerminalWindow(
  owner.id,
  ownerStarted!.terminal_launch_generation,
  5001
);
check('the exact returned window attaches to its launch generation',
  ownerAttachment.ok &&
  ownerAttachment.session.terminal_window_id === 5001);

const contender = createSession('Window contender');
const contenderStarted = markSessionTerminalStarted(contender.id);
const collision = recordSessionTerminalWindow(
  contender.id,
  contenderStarted!.terminal_launch_generation,
  5001
);
check('a second session cannot claim an active window id',
  !collision.ok &&
  collision.reason === 'window_in_use' &&
  collision.conflictingSessionId === owner.id &&
  getSession(contender.id)?.terminal_window_id === null);

const staleAttachment = recordSessionTerminalWindow(
  contender.id,
  contenderStarted!.terminal_launch_generation + 1,
  5002
);
check('a stale launch generation cannot attach a window',
  !staleAttachment.ok &&
  staleAttachment.reason === 'stale_generation' &&
  getSession(contender.id)?.terminal_window_id === null);

const contenderAttachment = recordSessionTerminalWindow(
  contender.id,
  contenderStarted!.terminal_launch_generation,
  5002
);
check('the current launch generation can still attach after rejected attempts',
  contenderAttachment.ok &&
  contenderAttachment.session.terminal_window_id === 5002);

getDb().prepare(
  `UPDATE sessions
   SET terminal_window_id = 6001,
       terminal_runtime_state = 'waiting'
   WHERE id IN (?, ?)`
).run(owner.id, contender.id);
const detached = detachDuplicateTerminalWindowBindings();
check('startup recovery reports every ambiguous owner',
  detached.length === 1 &&
  detached[0].windowId === 6001 &&
  JSON.stringify(detached[0].sessionIds) ===
    JSON.stringify([owner.id, contender.id].sort()));
check('startup recovery detaches all duplicate window bindings',
  getSession(owner.id)?.terminal_runtime_state === 'inactive' &&
  getSession(owner.id)?.terminal_window_id === null &&
  getSession(contender.id)?.terminal_runtime_state === 'inactive' &&
  getSession(contender.id)?.terminal_window_id === null);
check('duplicate recovery preserves canvas sessions and Copilot history',
  getSession(owner.id)?.copilot_session_id === 'owner-history' &&
  getSession(contender.id)?.id === contender.id);

const incomplete = createSession('Interrupted launch');
markSessionTerminalStarted(incomplete.id);
check('startup recovery reports an interrupted launch without a window id',
  JSON.stringify(detachIncompleteMacTerminalLaunches()) ===
    JSON.stringify([incomplete.id]));
check('startup recovery releases an interrupted launch for retry',
  getSession(incomplete.id)?.terminal_runtime_state === 'inactive' &&
  getSession(incomplete.id)?.terminal_window_id === null);

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} terminal lifecycle checks passed`);
process.exit(failed === 0 ? 0 : 1);
