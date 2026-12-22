import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
let checks = 0;

function check(name: string, run: () => void) {
  run();
  checks++;
  console.log(`  PASS  ${name}`);
}

function route(start: string, next: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(next, from + start.length);
  assert.notEqual(from, -1, `missing ${start}`);
  assert.notEqual(to, -1, `missing boundary ${next}`);
  return source.slice(from, to);
}

check('WebSocket and SSE clients receive the same authoritative snapshot baseline', () => {
  assert.match(source, /app\.get\('\/api\/realtime-snapshot'/);
  assert.match(source, /app\.use\(localSecurity\.requireControlPlane\)/);
  assert.match(
    route("app.get('/api/events'", '// Sessions'),
    /createSessionStatusSnapshot[\s\S]*sendServerEvent\(res, snapshot\)/
  );
  assert.match(
    route("wss.on('connection'", 'function sendBroadcast'),
    /createSessionStatusSnapshot[\s\S]*JSON\.stringify\(snapshot\)/
  );
  assert.match(source, /new WebSocketServer\(\{\s*noServer: true/);
  assert.match(source, /localSecurity\.authorizeWebSocket\(req\)/);
  assert.match(source, /ws\.on\('pong'/);
  assert.match(source, /ws\.terminate\(\)/);
});

check('session deletion invalidates cascaded links, flows, tab counts, and containers', () => {
  const block = route("app.delete('/api/sessions/:id'", "app.get('/api/sessions/:id/linked-context'");
  for (const expected of [
    "type: 'session:deleted'",
    "type: 'link:deleted'",
    "type: 'flow:updated'",
    "type: 'tabs:changed'",
    "type: 'containers:changed'",
  ]) assert.ok(block.includes(expected), expected);
});

check('forking and cloning announce every structural collection they create', () => {
  const fork = route("app.post('/api/sessions/:id/fork'", 'function retitleTerminal');
  assert.match(fork, /session:created/);
  assert.match(fork, /link:created/);
  assert.match(fork, /tabs:changed/);
  assert.match(fork, /containers:changed/);

  const clone = route('function broadcastProjectClone', 'function initializeClonedWorkspaces');
  for (const expected of [
    'tabs:changed',
    'containers:changed',
    'context-links:changed',
    'session:created',
    'flow:updated',
  ]) assert.ok(clone.includes(expected), expected);
});

check('container and agent cascades refresh member sessions and project counts', () => {
  const containerDelete = route("app.delete('/api/containers/:id'", '// Move a session');
  assert.match(containerDelete, /session:updated/);
  assert.match(containerDelete, /container:deleted/);
  assert.match(containerDelete, /tabs:changed/);
  assert.match(containerDelete, /broadcastSessionContextChanged/);

  const agentDelete = route("app.delete('/api/agents/:id'", "app.post('/api/sessions/:id/agents'");
  assert.match(agentDelete, /session:updated/);
  assert.match(agentDelete, /agents:changed/);
  assert.match(agentDelete, /tabs:changed/);
});

check('renames and tab moves refresh downstream context consumers', () => {
  const sessionUpdate = route("app.patch('/api/sessions/:id'", "app.delete('/api/sessions/:id'");
  assert.match(sessionUpdate, /workspaceContextConsumersFor/);
  const containerMove = route("app.patch('/api/containers/:id/tab'", '// --- Skills ---');
  assert.match(containerMove, /removedLinkIds/);
  assert.match(containerMove, /type: 'link:deleted'/);
  assert.match(containerMove, /broadcastSessionContextChanged\(affectedWorkspaceIds\)/);
});

check('policy and Copilot binding changes invalidate subagent and detail surfaces', () => {
  const allowlist = route(
    "app.put('/api/sessions/:id/allowed-subagents'",
    '// Executable agent flows'
  );
  assert.match(allowlist, /broadcastSubagentSummary\(req\.params\.id, true\)/);
  assert.match(allowlist, /broadcastSessionContextChanged/);

  const binding = route("app.patch('/api/sessions/:id/copilot-link'", '// Agents');
  assert.match(binding, /broadcastSubagentSummary\(req\.params\.id, true\)/);
  assert.match(binding, /scheduleSessionInvalidations\('timeline'/);
  assert.match(binding, /broadcastSessionContextChanged/);
});

check('terminal launch applies and records the selected permission configuration', () => {
  const launch = route('function spawnNewTerminal', 'function spawnWindowsTerminal');
  assert.match(launch, /mode: session\?\.permission_mode \?\? 'ask'/);
  assert.match(launch, /noAskUser: session\?\.no_ask_user === 1/);
  assert.match(launch, /buildCopilotLaunchCommand\([\s\S]*launchPermissions/);
  const windows = route('function spawnWindowsTerminal', 'function focusWindowsTerminal');
  const mac = route('function spawnMacTerminal', '/**\n * Failure containment.');
  assert.match(windows, /markSessionTerminalStarted\([\s\S]*launchPermissions/);
  assert.match(windows, /buildWindowsTerminalRuntimeId/);
  assert.match(windows, /terminal_launch_generation/);
  assert.match(windows, /probeWindowsRuntimeIdentity/);
  assert.match(mac, /const started = markSessionTerminalStarted\([\s\S]*launchPermissions/);
  assert.ok(
    mac.indexOf('markSessionTerminalStarted') < mac.indexOf('execOsascript('),
    'macOS launch state must be persisted before osascript starts'
  );
  assert.match(mac, /recordSessionTerminalWindow\(sessionId, generation, windowId\)/);
  assert.match(mac, /markSessionTerminalClosed\(sessionId, generation\)/);
});

check('external polling is bounded, guarded, and subordinate to filesystem events', () => {
  assert.match(source, /terminalPollsInFlight\.has\(sessionId\)/);
  assert.match(source, /stillTracked\?\.windowId !== windowId/);
  assert.match(source, /stillTracked\.generation !== generation/);
  assert.match(source, /watchCopilotAppChanges/);
  assert.match(source, /refreshCopilotDerivedState[\s\S]*30_000/);
  assert.doesNotMatch(source, /refreshCopilotDerivedState[\s\S]*2_000/);
});

check('runtime polling uses native launch truth and protects Windows startup generations', () => {
  const windowsPoll = route(
    'async function pollWindowsManagedRuntime',
    "setInterval(() => {\n  if (branchPollRunning)"
  );
  assert.match(windowsPoll, /hasManagedTerminalRuntime/);
  assert.match(windowsPoll, /terminal_launch_generation/);
  assert.match(windowsPoll, /probeWindowsRuntimeIdentity/);
  assert.match(source, /isTerminalStartupGraceActive\(current\)/);
  assert.doesNotMatch(windowsPoll, /session\.status !== 'idle'/);
});

check('mirrored Copilot App sessions reject permission edits server-side', () => {
  const sessionUpdate = route(
    "app.patch('/api/sessions/:id'",
    "app.delete('/api/sessions/:id'"
  );
  assert.match(sessionUpdate, /previous\.copilot_app_managed === 1/);
  assert.match(sessionUpdate, /Permissions are externally managed/);
  assert.match(sessionUpdate, /AI Space cannot enforce permission edits/);
});

check('high-churn session and flow payloads are semantically deduplicated', () => {
  assert.match(source, /lastBroadcastSessionPayloads/);
  assert.match(source, /lastBroadcastFlowPayloads/);
  assert.match(source, /lastBroadcastFlowPayloads\.get\(data\.flow\.id\) === signature/);
  assert.match(source, /pendingTimelineInvalidations/);
  assert.match(source, /pendingContextInvalidations/);
});

console.log(`\n${checks}/${checks} realtime wiring checks passed`);
