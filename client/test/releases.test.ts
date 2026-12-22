import assert from 'node:assert/strict';
import {
  attentionCount, draftFromRelease, dueLabel, emptyReleaseDraft, filterReleases, releaseDraftProblem, releasePayload, ringShort, sameRings, RING_PRESETS, DEFAULT_RINGS, type Release,
} from '../src/lib/projects/releases';

// Wednesday 2 Dec 2026, 14:30 local time.
const now = new Date(2026, 11, 2, 14, 30);
assert.deepEqual(dueLabel('2026-12-02', now), { text: 'today', overdue: false });
assert.deepEqual(dueLabel('2026-12-03', now), { text: 'tomorrow', overdue: false });
assert.deepEqual(dueLabel('2026-12-07', now), { text: 'in 5 days', overdue: false });
assert.deepEqual(dueLabel('2026-11-29', now), { text: '3 days late', overdue: true });
// A time earlier today is already late; a day without a time is not.
assert.equal(dueLabel(new Date(2026, 11, 2, 9).toISOString(), now)!.overdue, true);
assert.equal(dueLabel(null, now), null);

assert.equal(ringShort('Canary 1'), 'C1');
assert.equal(ringShort('Production'), 'Prod');
assert.equal(ringShort('Beta'), 'Beta');

const base: Release = {
  id: 'a', name: 'cvOne', notes: '', flightUrl: null, trackerUrl: null,
  rings: [{ name: 'Dev', state: 'on', date: null, note: null }, { name: 'Beta', state: 'planned', date: '2026-12-07', note: null }],
  health: 'on_track', currentRing: 'Dev', nextRing: 'Beta', nextDate: '2026-12-07', nextAction: 'Wait', summary: null,
  lastCheckedAt: null, lastRunId: null, checkProblem: null, updatedBy: 'agent', statusUpdatedAt: null,
  createdAt: '', updatedAt: '', agent: null,
};
const list: Release[] = [
  base,
  { ...base, id: 'b', name: 'cvTwo', health: 'blocked', nextAction: 'Ask the owner about the rollout request' },
  { ...base, id: 'c', name: 'cvThree', health: 'done' },
  { ...base, id: 'd', name: 'cvFour', health: 'action_needed' },
];
assert.equal(attentionCount(list), 2);
assert.deepEqual(filterReleases(list, 'active', '').map((r) => r.id), ['a', 'b', 'd']);
assert.deepEqual(filterReleases(list, 'attention', '').map((r) => r.id), ['b', 'd']);
assert.deepEqual(filterReleases(list, 'done', '').map((r) => r.id), ['c']);
assert.deepEqual(filterReleases(list, 'all', 'rollout').map((r) => r.id), ['b']);

// The form explains what is missing.
const draft = emptyReleaseDraft();
assert.equal(draft.rings.length, 6);
assert.equal(releaseDraftProblem(draft), 'Write the feature switch name.');
assert.match(releaseDraftProblem({ ...draft, name: 'cvX', flightUrl: 'javascript:alert(1)' })!, /feature flag link/);
assert.match(releaseDraftProblem({ ...draft, name: 'cvX', rings: [...draft.rings, { name: 'staging', state: 'off', date: null, note: null }] })!, /same name/);
assert.match(releaseDraftProblem({ ...draft, name: 'cvX', agentMode: 'existing' })!, /Pick the agent/);
assert.equal(releaseDraftProblem({ ...draft, name: 'cvX' }), null);

// A new release asks for a new agent on the chosen schedule.
const created = releasePayload({ ...draft, name: ' cvX ', checkEvery: 'weekdays9' }, null);
assert.equal(created.name, 'cvX');
assert.deepEqual(created.agent, { mode: 'new', schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] } });
assert.equal('health' in created, false);

// Editing sends only the status fields that changed, and keeps the agent unless asked.
const withAgent: Release = { ...base, agent: { id: 'ag', name: 'FS release: cvOne', avatar: null, enabled: true, schedule: { kind: 'manual', intervalMinutes: null, time: null, days: [] }, nextRunAt: null, running: false, lastRun: null } };
const edit = draftFromRelease(withAgent);
assert.equal(edit.agentMode, 'keep');
const unchanged = releasePayload(edit, withAgent);
assert.equal('agent' in unchanged, false);
assert.equal('rings' in unchanged, false);
assert.equal((releasePayload({ ...edit, rings: [...edit.rings, { name: 'Production', state: 'off', date: null, note: null }] }, withAgent).rings as unknown[]).length, 3);
assert.equal('health' in unchanged || 'nextDate' in unchanged || 'nextAction' in unchanged, false);
const changed = releasePayload({ ...edit, health: 'blocked', nextDate: '', nextAction: '' }, withAgent);
assert.equal(changed.health, 'blocked');
assert.equal(changed.nextDate, null);
assert.equal(changed.nextAction, null);
assert.deepEqual(releasePayload({ ...edit, agentMode: 'none' }, withAgent).agent, { mode: 'none' });
assert.equal(draftFromRelease(base).agentMode, 'none');


assert.deepEqual(DEFAULT_RINGS, ['Dev', 'Staging', '1%', '10%', '50%', '100%']);
assert.ok(sameRings(RING_PRESETS[2].rings, ['dev', ' Beta', 'Canary 1', 'Canary 2', 'Production']));
assert.ok(!sameRings(DEFAULT_RINGS, ['Dev', 'Staging']));
assert.ok(!sameRings(['Dev', 'Staging'], ['Staging', 'Dev']));

console.log('releases client helpers: ok');
