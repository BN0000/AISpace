import assert from 'node:assert/strict';
import {
  SYSTEM_ALIVE_POLL_MS, SYSTEM_DOWN_AFTER_FAILURES, checkSystemHealth, checkSystemHealthDetailed, systemAliveState,
  type ResourceHealth, type ResourceLevel, type SystemAliveInput,
} from '../src/lib/api/systemAlive';
import { planCleanup, type CleanupCandidates, type FolderDetails } from '../src/lib/state/cleanup';

const now = 1_000_000;
const base: SystemAliveInput = { lastResult: 'ok', consecutiveFailures: 0, realtimeConnected: true, lastOkAt: now - 3_000, now };

assert.equal(systemAliveState({ ...base, lastResult: null, lastOkAt: null }).level, 'checking');
const alive = systemAliveState(base);
assert.equal(alive.level, 'alive');
assert.match(alive.detail, /3s ago/);
// Server answers but live updates are down: not fully alive.
assert.equal(systemAliveState({ ...base, realtimeConnected: false }).level, 'degraded');
assert.equal(systemAliveState({ ...base, lastResult: 'database-error' }).level, 'degraded');
// A few missed answers (e.g. a restart) are retries; about 30 seconds of silence is down.
assert.equal(SYSTEM_DOWN_AFTER_FAILURES * SYSTEM_ALIVE_POLL_MS, 30_000);
for (const failures of [1, SYSTEM_DOWN_AFTER_FAILURES - 1]) {
  assert.equal(systemAliveState({ ...base, lastResult: 'unreachable', consecutiveFailures: failures }).level, 'degraded');
}
const down = systemAliveState({ ...base, lastResult: 'unreachable', consecutiveFailures: SYSTEM_DOWN_AFTER_FAILURES, lastOkAt: now - 120_000 });
assert.equal(down.level, 'down');
assert.match(down.detail, /2m ago/);
assert.match(systemAliveState({ ...base, lastResult: 'unreachable', consecutiveFailures: SYSTEM_DOWN_AFTER_FAILURES + 1, lastOkAt: null }).detail, /never/);

// Resource checks: red beats everything except an unreachable server or broken database.
const resources = (disk: ResourceLevel, memory: ResourceLevel = 'ok'): ResourceHealth => ({
  level: disk === 'critical' || memory === 'critical' ? 'critical' : disk === 'warning' || memory === 'warning' ? 'warning' : 'ok',
  checks: [
    { id: 'disk', label: 'Disk', level: disk, summary: 'low space', advice: 'Free disk space.' },
    { id: 'memory', label: 'Server memory', level: memory, summary: '1 GB' },
  ],
  oldSessions: { count: 0, olderThanDays: 30 },
  checkedAt: new Date(now).toISOString(),
});
assert.equal(systemAliveState({ ...base, resources: resources('ok') }).level, 'alive');
const low = systemAliveState({ ...base, resources: resources('warning') });
assert.equal(low.level, 'degraded');
assert.match(low.detail, /Disk: low space/);
const red = systemAliveState({ ...base, resources: resources('warning', 'critical') });
assert.equal(red.level, 'critical');
assert.deepEqual(red.issues.map((issue) => issue.id), ['memory', 'disk']);
assert.equal(systemAliveState({ ...base, realtimeConnected: false, resources: resources('critical') }).level, 'critical');
assert.equal(systemAliveState({ ...base, lastResult: 'database-error', resources: resources('critical') }).level, 'degraded');
assert.equal(systemAliveState({
  ...base, lastResult: 'unreachable', consecutiveFailures: SYSTEM_DOWN_AFTER_FAILURES, resources: resources('critical'),
}).level, 'down');

// Cleanup plan: sessions inside a picked project go with it; risky folders are counted.
const candidates: CleanupCandidates = {
  olderThanDays: 30,
  generatedAt: '',
  tabs: [{ id: 't1', name: 'Old', lastUsedAt: '', idleDays: 40, sessionIds: ['s1', 's2'], documents: 0 }],
  sessions: ['s1', 's2', 's3'].map((id) => ({ id, name: id, tabId: id === 's3' ? null : 't1', tabName: null, lastUsedAt: '', idleDays: 40, remote: false })),
  folders: [{ name: 'f1', modifiedAt: '', idleDays: 50 }],
};
const info = (name: string, bytes: number, unsavedChanges = false): FolderDetails =>
  ({ name, exists: true, bytes, checkouts: 0, unsavedChanges, unpushedCommits: false, checkFailed: false });
const sizes = new Map([['s1', info('s1', 100)], ['s2', info('s2', 200, true)], ['s3', info('s3', 400)], ['f1', info('f1', 800)]]);
const plan = planCleanup(candidates, { tabIds: new Set(['t1']), sessionIds: new Set(['s1', 's3']), folders: new Set(['f1']) }, sizes);
assert.deepEqual(plan.sessionIds, ['s3']);
assert.deepEqual(plan.allSessionIds, ['s1', 's2', 's3']);
assert.equal(plan.count, 3);
assert.equal(plan.bytes, 1500);
assert.equal(plan.risky, 1);
assert.equal(plan.bytesPending, false);
assert.equal(planCleanup(candidates, { tabIds: new Set(), sessionIds: new Set(['s3']), folders: new Set() }, new Map()).bytesPending, true);

const respond = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

async function main() {
  assert.equal(await checkSystemHealth(respond(200, { alive: true })), 'ok');
  assert.equal(await checkSystemHealth(respond(503, { alive: false })), 'database-error');
  assert.equal(await checkSystemHealth(respond(502, 'Bad gateway')), 'unreachable');
  assert.equal(await checkSystemHealth((async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch), 'unreachable');
  // A server that hangs counts as unreachable once the timeout passes.
  const hang = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  })) as typeof fetch;
  assert.equal(await checkSystemHealth(hang, 20), 'unreachable');
  const detailed = await checkSystemHealthDetailed(respond(200, { alive: true, resources: resources('critical') }));
  assert.equal(detailed.result, 'ok');
  assert.equal(detailed.resources?.level, 'critical');
  assert.equal((await checkSystemHealthDetailed(respond(200, { alive: true }))).resources, null);
  console.log('systemAlive: all checks passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
