import fs from 'fs';
import path from 'path';
import type { Subagent } from '../src/cli/copilot-events';

// Isolate both the event reader and copilot-store before importing either.
const FIXTURE_ROOT = path.resolve(`.copilot-events-fixture-${process.pid}-${Date.now()}`);
fs.mkdirSync(FIXTURE_ROOT, { recursive: true });
process.env.HOME = FIXTURE_ROOT;
process.env.CLI_MANAGER_SESSION_STATE_DIR = path.join(FIXTURE_ROOT, '.copilot', 'session-state');
process.on('exit', () => fs.rmSync(FIXTURE_ROOT, { recursive: true, force: true }));

const {
  getLiveSessionProcessId,
  readSubagents,
  getSubagentSummary,
  isSessionLive,
  isSessionTurnRunning,
  parseProcessTable,
  findDescendantSessions,
  findProcessSessionParents,
  readSubagentGraph,
  readProcessSubagents,
  isNearAsyncLaunch,
  getCopilotEventLogSignature,
} = require('../src/cli/copilot-events');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function writeSession(id: string, events: object[], livePid?: number) {
  const dir = path.join(process.env.CLI_MANAGER_SESSION_STATE_DIR!, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'events.jsonl'),
    events.map((e) => JSON.stringify(e)).join('\n')
  );
  if (livePid !== undefined) {
    fs.writeFileSync(path.join(dir, `inuse.${livePid}.lock`), 'x');
  }
}

const start = (callId: string, name: string, agentType: string, mode = 'sync') => ({
  type: 'tool.execution_start',
  timestamp: '2026-01-01T00:00:00Z',
  data: { toolCallId: callId, toolName: 'task', arguments: { name, agent_type: agentType, mode } },
});

// Completion events deliberately omit toolName, exactly as Copilot writes them
const complete = (callId: string, success: boolean, content?: string) => ({
  type: 'tool.execution_complete',
  timestamp: '2026-01-01T00:01:00Z',
  data: { toolCallId: callId, success, result: content ? { content } : undefined },
});

// --- a finished session with mixed outcomes ---
writeSession('finished', [
  start('c1', 'reviewer-run', 'code-review'),
  complete('c1', true, 'looks good'),
  start('c2', 'explorer-run', 'explore', 'background'),
  complete('c2', false),
  { type: 'tool.execution_start', timestamp: 't', data: { toolCallId: 'c3', toolName: 'bash', arguments: {} } },
  complete('c3', true),
]);

const finished = readSubagents('finished');
check('only task tool calls become sub-agents', finished.length === 2, `got ${finished.length}`);
check('completion is matched despite missing toolName',
  finished[0].status === 'completed', finished[0]?.status);
check('failed sub-agent is detected', finished[1].status === 'failed', finished[1]?.status);
check('agent type captured', finished[0].agentType === 'code-review', finished[0]?.agentType);
check('background mode captured', finished[1].mode === 'background', finished[1]?.mode);
check('result preview captured', finished[0].resultPreview === 'looks good', String(finished[0]?.resultPreview));

// --- a dead session with an unfinished sub-agent ---
writeSession('dead', [start('c1', 'orphan', 'explore')]);
const dead = getSubagentSummary('dead');
check('dead session reports not live', dead.live === false);
check('unfinished sub-agent of a dead session is not left running',
  dead.running === 0 && dead.failed === 1, `running=${dead.running} failed=${dead.failed}`);

// --- a live session keeps its running sub-agent ---
writeSession('live', [start('c1', 'worker', 'general-purpose')], process.pid);
const live = getSubagentSummary('live');
check('live session detected via probed pid', live.live === true);
check('live session exposes its owning process id',
  getLiveSessionProcessId('live') === process.pid);
check('running sub-agent preserved while live', live.running === 1, `running=${live.running}`);
const liveSignature = getCopilotEventLogSignature('live');
fs.appendFileSync(
  path.join(process.env.CLI_MANAGER_SESSION_STATE_DIR!, 'live', 'events.jsonl'),
  '\n'
);
check(
  'event-log signatures change when Copilot appends activity',
  getCopilotEventLogSignature('live') !== liveSignature
);

// --- stale lock from a dead process must not read as live ---
// pid 2^22 is above the macOS/Linux default pid_max and cannot be running
writeSession('stale', [start('c1', 'worker', 'explore')], 4194304);
check('stale lock file does not count as live', isSessionLive('stale') === false);
check('stale lock has no owning process id', getLiveSessionProcessId('stale') === null);

// --- absent session ---
check('missing session yields no sub-agents', readSubagents('nope').length === 0);

writeSession('active-turn', [
  { type: 'assistant.turn_start', timestamp: '2026-01-01T00:00:00Z', data: {} },
]);
writeSession('ended-turn', [
  { type: 'assistant.turn_start', timestamp: '2026-01-01T00:00:00Z', data: {} },
  { type: 'assistant.turn_end', timestamp: '2026-01-01T00:01:00Z', data: {} },
]);
check('open assistant turn is running', isSessionTurnRunning('active-turn') === true);
check('ended assistant turn is not running', isSessionTurnRunning('ended-turn') === false);

// --- nested Copilot sessions launched through async shell tools ---
const parentByPid = parseProcessTable(`
  100 1
  110 100
  120 110
  200 1
  210 200
`);
const sessionByPid = new Map<number, string>([
  [100, 'parent'],
  [120, 'nested'],
  [210, 'unrelated'],
]);
const descendants = findDescendantSessions([100], parentByPid, sessionByPid);
check('nested Copilot process is associated with its parent session',
  descendants.get('nested') === 120);
check('unrelated Copilot process is not associated',
  !descendants.has('unrelated'));
check('session starting after an async launch is correlated',
  isNearAsyncLaunch('2026-01-01T00:00:20Z', [Date.parse('2026-01-01T00:00:00Z')]));
check('session outside the async launch window is ignored',
  !isNearAsyncLaunch('2026-01-01T00:01:00Z', [Date.parse('2026-01-01T00:00:00Z')]));

const spawn = (id: string, parent: Record<string, unknown> = {}) => {
  const event = start(id, id, 'general-purpose');
  return { ...event, data: { ...event.data, ...parent } };
};
const byCall = (agents: Subagent[], id: string) => agents.find((agent) => agent.toolCallId === id)!;

writeSession('deep', [
  complete('leaf', true, 'out-of-order result'),
  spawn('leaf', { parentToolCallId: 'grandchild' }),
  spawn('sibling', { parentToolCallId: 'child' }),
  spawn('grandchild', { parentToolCallId: 'child' }),
  spawn('child', { parentToolCallId: 'root-agent' }),
  spawn('root-agent', { parentToolCallId: null }),
  spawn('second-root', { parentSessionId: 'deep' }),
  complete('child', false, 'failed child'),
]);
const deep: Subagent[] = readSubagents('deep');
check('three nested levels and siblings are retained', deep.length === 6);
check('explicit null parent establishes a root child', byCall(deep, 'root-agent').lineage?.status === 'root');
check('an explicit parent session establishes a root child', byCall(deep, 'second-root').lineage?.status === 'root');
check('late parent events resolve the deepest edge',
  byCall(deep, 'leaf').lineage?.parentId === byCall(deep, 'grandchild').id);
check('siblings connect to the same parent',
  byCall(deep, 'sibling').lineage?.parentId === byCall(deep, 'grandchild').lineage?.parentId);
check('completion before start is not lost', byCall(deep, 'leaf').status === 'completed' &&
  byCall(deep, 'leaf').resultPreview === 'out-of-order result');
check('failed, completed and running nodes coexist', byCall(deep, 'child').status === 'failed' &&
  byCall(deep, 'root-agent').status === 'running');

writeSession('metadata', [
  { ...spawn('journal-only'), parentId: 'parent-event-id' },
  spawn('missing', { parentToolCallId: 'absent' }),
  spawn('agent-child', { parentAgentId: 'agent-a' }),
  spawn('wrapper-child', { parentToolCallId: 'wrapper' }),
  { type: 'tool.execution_start', data: { toolCallId: 'wrapper', toolName: 'parallel', parentToolCallId: 'agent-parent' } },
  spawn('agent-parent', { parentToolCallId: null }),
  { type: 'subagent.started', data: { toolCallId: 'agent-parent', agentId: 'agent-a', agentName: 'reviewer' } },
  spawn('contradiction', { parentToolCallId: 'agent-child', parentAgentId: 'agent-a' }),
  { type: 42, marker: 'tool.execution_start' },
  { type: 'tool.execution_start', data: null },
]);
const metadata: Subagent[] = readSubagents('metadata');
check('generic event parentId is never interpreted as ancestry',
  byCall(metadata, 'journal-only').lineage?.status === 'unknown');
check('missing parents are explicit orphans with their reference retained',
  byCall(metadata, 'missing').lineage?.status === 'orphan' &&
  byCall(metadata, 'missing').lineage?.parentToolCallId === 'absent');
check('late agent identities resolve parentAgentId',
  byCall(metadata, 'agent-child').lineage?.parentId === byCall(metadata, 'agent-parent').id);
check('non-agent wrapper tools resolve to the owning task',
  byCall(metadata, 'wrapper-child').lineage?.parentId === byCall(metadata, 'agent-parent').id);
check('conflicting explicit parent identifiers are not guessed',
  byCall(metadata, 'contradiction').lineage?.status === 'ambiguous');

writeSession('cycles', [
  spawn('a', { parentToolCallId: 'b' }),
  spawn('b', { parentToolCallId: 'a' }),
  spawn('self', { parentToolCallId: 'self' }),
  spawn('outside', { parentToolCallId: 'a' }),
]);
const cycles: Subagent[] = readSubagents('cycles');
check('cycles and self loops are marked, not traversed forever',
  ['a', 'b', 'self'].every((id) => byCall(cycles, id).lineage?.status === 'cycle'));
check('valid descendants of cyclic ancestry remain visible',
  byCall(cycles, 'outside').lineage?.parentId === byCall(cycles, 'a').id);

writeSession('scoped', [
  spawn('launch-a', { parentToolCallId: null, childSessionId: 'child-a' }),
  spawn('launch-b', { parentToolCallId: null, childSessionId: 'child-b' }),
  spawn('ambiguous-ref', { parentToolCallId: 'shared' }),
  { ...spawn('mirrored', { parentToolCallId: 'shared' }), sessionId: 'child-a' },
]);
writeSession('child-a', [
  spawn('shared', { parentToolCallId: null, childSessionId: 'child-a-deeper' }),
  spawn('mirrored', { parentToolCallId: 'shared' }),
]);
writeSession('child-b', [spawn('shared', { parentToolCallId: null })]);
writeSession('child-a-deeper', [
  spawn('shared', { parentToolCallId: null, childSessionId: 'child-a-deepest' }),
]);
writeSession('child-a-deepest', [spawn('shared', { parentToolCallId: null })]);
writeSession('never-referenced', [spawn('must-not-appear', { parentToolCallId: null })]);
const scoped: Subagent[] = readSubagents('scoped');
const scopedCall = (scope: string, id: string) =>
  scoped.find((agent) => agent.sourceSessionId === scope && agent.toolCallId === id)!;
check('referenced child logs are followed through all nested levels', scoped.length === 8);
check('identical tool identifiers in child sessions have distinct graph identities',
  new Set(scoped.filter((agent) => agent.toolCallId === 'shared').map((agent) => agent.id)).size === 4);
check('child session scope connects to its explicitly recorded owner',
  scopedCall('child-a', 'shared').lineage?.parentId === scopedCall('scoped', 'launch-a').id &&
  scopedCall('child-b', 'shared').lineage?.parentId === scopedCall('scoped', 'launch-b').id);
check('great-grandchild session connects to the right scoped parent',
  scopedCall('child-a-deepest', 'shared').lineage?.parentId === scopedCall('child-a-deeper', 'shared').id);
check('mirrored events are deduplicated by scoped identity',
  scoped.filter((agent) => agent.toolCallId === 'mirrored').length === 1);
check('an unscoped colliding parent identifier is ambiguous',
  byCall(scoped, 'ambiguous-ref').lineage?.status === 'ambiguous');
check('unreferenced logs are not read', !scoped.some((agent) => agent.toolCallId === 'must-not-appear'));

writeSession('shared-owner', [
  spawn('one', { parentToolCallId: null, childSessionId: 'shared-session' }),
  spawn('two', { parentToolCallId: null, childSessionId: 'shared-session' }),
]);
writeSession('shared-session', [spawn('owner-unknown', { parentToolCallId: null })]);
check('a shared session reference is not arbitrarily attached to one agent',
  byCall(readSubagents('shared-owner'), 'owner-unknown').lineage?.status === 'ambiguous');

writeSession('growing-root', [spawn('launch', { parentToolCallId: null, childSessionId: 'late-log' })]);
const missingLog = readSubagentGraph('growing-root', []);
check('unavailable child logs report missing descendant visibility', missingLog.lineageWarnings.length === 1);
writeSession('late-log', [spawn('late-child', { parentToolCallId: null })]);
const arrived = readSubagentGraph('growing-root', []);
check('a child log arriving after a cached parent is discovered',
  arrived.subagents.length === 2 && arrived.lineageWarnings.length === 0);
writeSession('late-log', [
  spawn('late-child', { parentToolCallId: null }),
  spawn('new-grandchild', { parentToolCallId: 'late-child' }),
  complete('late-child', true),
]);
const updated = readSubagentGraph('growing-root', []);
check('child-only updates refresh without modifying the parent log',
  updated.subagents.length === 3 && byCall(updated.subagents, 'late-child').status === 'completed');
check('cache snapshots are not mutated by later reads', byCall(arrived.subagents, 'late-child').status === 'running');

writeSession('lifecycle', [
  { type: 'assistant.turn_start', data: {} },
  { type: 'assistant.turn_end', data: { parentToolCallId: 'active-child' } },
  spawn('active-child', { parentToolCallId: null }),
  { type: 'tool.execution_complete', data: { toolCallId: 'active-child', success: true, result: { status: 'running', agent_id: 'live-agent' } } },
  { type: 'subagent.started', data: { toolCallId: 'lifecycle-only', agentDisplayName: 'Lifecycle worker', parentToolCallId: 'active-child' } },
  { type: 'subagent.failed', data: { toolCallId: 'lifecycle-only', error: 'worker failure' } },
  complete('lifecycle-only', true, 'launch acknowledged'),
]);
const lifecycle: Subagent[] = readSubagents('lifecycle');
check('an explicit running acknowledgement does not finish a background worker',
  byCall(lifecycle, 'active-child').status === 'running' && byCall(lifecycle, 'active-child').agentId === 'live-agent');
check('lifecycle events are supported even without the original task start',
  byCall(lifecycle, 'lifecycle-only').name === 'Lifecycle worker');
check('explicit lifecycle failures survive later launch acknowledgements',
  byCall(lifecycle, 'lifecycle-only').status === 'failed' &&
  byCall(lifecycle, 'lifecycle-only').resultPreview === 'worker failure');
check('a nested assistant turn does not stop the selected session turn', isSessionTurnRunning('lifecycle'));

writeSession('surviving-root', [spawn('child-process', { parentToolCallId: null, childSessionId: 'surviving-child' })]);
writeSession('surviving-child', [spawn('still-working', { parentToolCallId: null })], process.pid);
const surviving = getSubagentSummary('surviving-root');
check('live child sessions may outlive the selected root process',
  !surviving.live && surviving.running === 2 && surviving.failed === 0);

const processTable = parseProcessTable(`
  100 1
  110 100
  120 110
  130 120
  140 130
  150 140
  160 150
  170 120
  180 100
  181 180
  190 191
  191 190
`);
const processSessions = new Map([
  [100, 'process-root'], [120, 'process-a'], [140, 'process-b'], [160, 'process-c'],
  [170, 'process-sibling'], [181, 'other-root-child'], [190, 'cyclic-process'],
]);
const processParents: Map<string, string | null> =
  findProcessSessionParents('process-root', [100], processTable, processSessions);
check('process grandchildren retain the nearest Copilot parent',
  processParents.get('process-a') === 'process-root' &&
  processParents.get('process-b') === 'process-a' &&
  processParents.get('process-c') === 'process-b');
check('process siblings retain their common parent', processParents.get('process-sibling') === 'process-a');
check('cyclic unrelated process ancestry is excluded', !processParents.has('cyclic-process'));
processSessions.set(181, 'process-b');
check('conflicting process parents are explicitly ambiguous',
  findProcessSessionParents('process-root', [100], processTable, processSessions).get('process-b') === null);

const processAgent = (id: string, parentId: string | null, proven = true): Subagent => ({
  id: `copilot-session:${id}`, toolCallId: `copilot-session:${id}`,
  sourceSessionId: 'process-root', childSessionId: id, name: id, agentType: 'copilot',
  mode: 'background', status: 'running', startedAt: null, finishedAt: null, resultPreview: null,
  lineage: { status: proven ? parentId ? 'linked' : 'root' : 'unknown',
    parentId, source: proven ? 'process' : 'correlation' },
});
writeSession('process-root', [spawn('task-owner', { parentToolCallId: null, childSessionId: 'process-a' })]);
writeSession('process-a', [spawn('process-task', { parentToolCallId: null })]);
writeSession('process-b', [spawn('process-nested-task', { parentToolCallId: null })]);
const processGraph = readSubagentGraph('process-root', [
  processAgent('process-a', null),
  processAgent('process-b', 'copilot-session:process-a'),
  processAgent('never-referenced', null, false),
]);
check('task/process records merge only on an explicit child-session identity',
  !processGraph.subagents.some((agent: Subagent) => agent.id === 'copilot-session:process-a'));
check('process edges are redirected to a canonical task identity after merging',
  byCall(processGraph.subagents, 'copilot-session:process-b').lineage?.parentId ===
  byCall(processGraph.subagents, 'task-owner').id);
check('process-proven child logs contribute their tasks',
  !!byCall(processGraph.subagents, 'process-nested-task'));
check('correlation-only session logs are never traversed',
  !byCall(processGraph.subagents, 'must-not-appear'));

const Database = require('better-sqlite3');
const db = new Database(path.join(FIXTURE_ROOT, '.copilot', 'session-store.db'));
db.exec('CREATE TABLE sessions (id TEXT, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT)');
const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, NULL, NULL, ?, ?)');
insert.run('historical-root', 'Root fixture', '/synthetic/project', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
insert.run('never-referenced', 'Coincidental session', '/synthetic/project', '2026-01-01T00:00:10Z', '2026-01-01T00:00:20Z');
db.close();
writeSession('historical-root', [
  { type: 'tool.execution_start', timestamp: '2026-01-01T00:00:00Z', data: { toolCallId: 'shell', toolName: 'bash', arguments: { mode: 'async' } } },
]);
const historical: Subagent[] = readProcessSubagents('historical-root');
check('legacy time/cwd correlation is retained but never called a proven parent',
  historical.length === 1 && historical[0].status === 'completed' &&
  historical[0].lineage?.status === 'unknown' && historical[0].lineage?.source === 'correlation');

writeSession('bad-reference', [
  spawn('invalid-child', { parentToolCallId: null, childSessionId: '../outside' }),
  spawn('recursive-session', { parentToolCallId: null, childSessionId: 'bad-reference' }),
]);
const badReference = readSubagentGraph('bad-reference', []);
check('invalid and recursive child references are reported without traversal',
  badReference.subagents.length === 2 && badReference.lineageWarnings.length === 2);

writeSession('explicit-scope', [
  spawn('root-worker', { parentToolCallId: null }),
  { type: 'subagent.started', data: { toolCallId: 'root-worker', parentSessionId: 'explicit-scope' } },
  spawn('contradictory-worker', { parentToolCallId: null }),
  { type: 'subagent.started', data: { toolCallId: 'contradictory-worker', parentToolCallId: 'root-worker' } },
  { type: 'assistant.turn_start', data: {} },
  { type: 'assistant.turn_end', data: { sessionId: 'different-session' } },
  { type: 'assistant.turn_end', data: { parentSessionId: 'explicit-scope' } },
]);
const explicitScope: Subagent[] = readSubagents('explicit-scope');
check('redundant explicit root/session parent metadata agrees rather than becoming ambiguous',
  byCall(explicitScope, 'root-worker').lineage?.status === 'root');
check('contradictory root and task parent metadata stays ambiguous',
  byCall(explicitScope, 'contradictory-worker').lineage?.status === 'ambiguous');
check('foreign-session assistant turn events do not close the root turn', isSessionTurnRunning('explicit-scope'));

writeSession('surviving-stream', [
  spawn('live-process', { parentToolCallId: null, childSessionId: 'stream-child-session' }),
  spawn('forwarded-child', { parentToolCallId: 'live-process' }),
  spawn('forwarded-grandchild', { parentToolCallId: 'forwarded-child' }),
]);
writeSession('stream-child-session', [], process.pid);
const survivingStream = getSubagentSummary('surviving-stream');
check('a surviving process keeps its explicitly linked, multiplexed descendants running',
  !survivingStream.live && survivingStream.running === 3 && survivingStream.failed === 0);

const backgroundStart = start('background-owner', 'background-owner', 'explore', 'background');
writeSession('mirrored-mode', [{
  ...backgroundStart,
  data: { ...backgroundStart.data, parentToolCallId: null, childSessionId: 'mirrored-mode-child' },
}]);
writeSession('mirrored-mode-child', [
  { ...complete('background-owner', true), sessionId: 'mirrored-mode' },
]);
check('a mirrored completion does not overwrite the original task mode',
  byCall(readSubagents('mirrored-mode'), 'background-owner').mode === 'background');

writeSession('very-deep', Array.from({ length: 1200 }, (_, index) =>
  spawn(`level-${index}`, { parentToolCallId: index ? `level-${index - 1}` : null })));
const veryDeep: Subagent[] = readSubagents('very-deep');
check('backend ancestry resolution has no recursive depth cutoff', veryDeep.length === 1200 &&
  byCall(veryDeep, 'level-1199').lineage?.parentId === byCall(veryDeep, 'level-1198').id);

writeSession('strict-scope', [
  spawn('left-owner', { parentToolCallId: null, childSessionId: 'scope-left', agentId: 'left-agent' }),
  spawn('right-owner', { parentToolCallId: null, childSessionId: 'scope-right' }),
]);
writeSession('scope-left', [
  spawn('foreign-tool-ref', { parentToolCallId: 'foreign-only' }),
  spawn('foreign-agent-ref', { parentAgentId: 'foreign-agent' }),
  spawn('owner-tool-ref', { parentToolCallId: 'left-owner' }),
  spawn('owner-agent-ref', { parentAgentId: 'left-agent' }),
  spawn('explicit-foreign-ref', { parentToolCallId: 'foreign-only', parentSessionId: 'scope-right' }),
]);
writeSession('scope-right', [spawn('foreign-only', { parentToolCallId: null, agentId: 'foreign-agent' })]);
const strictScope: Subagent[] = readSubagents('strict-scope');
check('even a unique foreign tool ID is not assumed to belong to this scope',
  byCall(strictScope, 'foreign-tool-ref').lineage?.status === 'orphan');
check('even a unique foreign agent ID is not assumed to belong to this scope',
  byCall(strictScope, 'foreign-agent-ref').lineage?.status === 'orphan');
check('explicit child-session ownership can resolve cross-scope tool and agent parents',
  byCall(strictScope, 'owner-tool-ref').lineage?.parentId === byCall(strictScope, 'left-owner').id &&
  byCall(strictScope, 'owner-agent-ref').lineage?.parentId === byCall(strictScope, 'left-owner').id);
check('an explicitly scoped foreign parent is honored',
  byCall(strictScope, 'explicit-foreign-ref').lineage?.parentId === byCall(strictScope, 'foreign-only').id);

fs.rmSync(FIXTURE_ROOT, { recursive: true, force: true });

console.log(`\n${total - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
