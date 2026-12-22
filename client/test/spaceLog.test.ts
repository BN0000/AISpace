import assert from 'node:assert/strict';
import type { SpaceLogEntry } from '../src/lib/api/api';
import { groupSpaceLogByDay, mergeSpaceLog, refreshReaches, spaceLogDayLabel, spaceLogQuery } from '../src/lib/projects/spaceLog';
import { useStore } from '../src/lib/state/store';

const entry = (id: string, at: Date): SpaceLogEntry => ({
  id, at: at.toISOString(), level: 'info', category: 'changes', source: 'test',
  actor: { type: 'user', name: 'You', id: null }, summary: id, detail: null, node_id: null, node_name: null,
});

// Query: only the filters that are set, trimmed search, paging cursor.
assert.equal(spaceLogQuery({ level: 'important', category: null, q: '  ', nodeId: null }), 'level=important');
assert.equal(
  spaceLogQuery({ level: 'errors', category: 'runs', q: ' build fail ', nodeId: 'n1' }, { before: '2026-12-01T00:00:00.000Z', limit: 50 }),
  'level=errors&type=runs&q=build+fail&node=n1&before=2026-12-01T00%3A00%3A00.000Z&limit=50',
);

// Day labels in local time.
const now = new Date(2026, 11, 2, 14, 30);
assert.equal(spaceLogDayLabel(new Date(2026, 11, 2, 0, 5).toISOString(), now), 'Today');
assert.equal(spaceLogDayLabel(new Date(2026, 11, 1, 23, 59).toISOString(), now), 'Yesterday');
assert.notEqual(spaceLogDayLabel(new Date(2026, 10, 20, 9).toISOString(), now), 'Yesterday');

// Grouping keeps newest-first order and splits at midnight.
const groups = groupSpaceLogByDay([
  entry('c', new Date(2026, 11, 2, 9)),
  entry('b', new Date(2026, 11, 2, 1)),
  entry('a', new Date(2026, 11, 1, 22)),
], now);
assert.deepEqual(groups.map((g) => [g.label, g.entries.map((e) => e.id)]), [['Today', ['c', 'b']], ['Yesterday', ['a']]]);

// New entries on top are merged without repeats; older pages go below.
const merged = mergeSpaceLog(
  [entry('b', new Date(2026, 11, 2, 1)), entry('a', new Date(2026, 11, 1, 22))],
  [entry('c', new Date(2026, 11, 2, 9)), entry('b', new Date(2026, 11, 2, 1))],
);
assert.deepEqual(merged.map((e) => e.id), ['c', 'b', 'a']);

// A refresh that does not reach the newest shown entry would leave a hole.
const shown = [entry('b', new Date(2026, 11, 2, 1))];
assert.equal(refreshReaches(shown, { entries: [entry('c', new Date(2026, 11, 2, 9)), entry('b', new Date(2026, 11, 2, 1))], next: 'x' }), true);
assert.equal(refreshReaches(shown, { entries: [entry('d', new Date(2026, 11, 2, 10)), entry('c', new Date(2026, 11, 2, 9))], next: 'x' }), false);
assert.equal(refreshReaches(shown, { entries: [entry('c', new Date(2026, 11, 2, 9))], next: null }), true);

// Opening the log for one node replaces other right panels; versions count per space.
useStore.setState({ activeRightPanel: 'todos', showTabSettings: true });
useStore.getState().openSpaceLog('node-1');
assert.equal(useStore.getState().activeRightPanel, 'space-log');
assert.equal(useStore.getState().spaceLogNodeId, 'node-1');
assert.equal(useStore.getState().showTabSettings, false);
useStore.getState().openSpaceLog();
assert.equal(useStore.getState().spaceLogNodeId, null);
useStore.getState().bumpSpaceLog('t1');
useStore.getState().bumpSpaceLog('t1');
useStore.getState().bumpSpaceLog('t2');
assert.deepEqual(useStore.getState().spaceLogVersion, { t1: 2, t2: 1 });

console.log('spaceLog tests passed');
