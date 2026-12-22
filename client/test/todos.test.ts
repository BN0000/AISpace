import assert from 'node:assert/strict';
import { draftProblem, emptyTodoDraft, groupTodos, needsYouCount, openTodoCount, timePresets, todoBadgeLevel, todoPayload, whenLabel, type Todo } from '../src/lib/projects/todos';

// Wednesday 2 Dec 2026, 14:30 local time.
const now = new Date(2026, 11, 2, 14, 30);
const presets = timePresets(now);
assert.deepEqual(presets.map((preset) => preset.id), ['hour', 'evening', 'tomorrow', 'monday']);
assert.equal(presets.find((preset) => preset.id === 'tomorrow')!.at.getTime(), new Date(2026, 11, 3, 9).getTime());
assert.equal(presets.find((preset) => preset.id === 'monday')!.at.getTime(), new Date(2026, 11, 7, 9).getTime());
// No "this evening" once the evening has started; on a Monday "next Monday" is a week away.
const mondayNight = new Date(2026, 11, 7, 19);
assert.ok(!timePresets(mondayNight).some((preset) => preset.id === 'evening'));
assert.equal(timePresets(mondayNight).find((preset) => preset.id === 'monday')!.at.getTime(), new Date(2026, 11, 14, 9).getTime());

assert.equal(whenLabel(null, now), 'Anytime');
assert.equal(whenLabel(new Date(2026, 11, 2, 18).toISOString(), now), 'Today 18:00');
assert.equal(whenLabel(new Date(2026, 11, 3, 9, 5).toISOString(), now), 'Tomorrow 9:05');
assert.equal(whenLabel(new Date(2026, 11, 1, 9).toISOString(), now), 'Yesterday 9:00');

const base: Todo = {
  id: 'x', title: 't', notes: '', action: 'remind', prompt: null, dueAt: null, tabId: null, sessionId: null,
  machineId: null, permissionMode: null, status: 'open', done: false, doneAt: null, firedAt: null, outcome: null,
  outcomeDetail: null, resultSessionId: null, createdBySessionId: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '',
};
const todos: Todo[] = [
  { ...base, id: 'later', dueAt: '2026-12-05T09:00:00Z' },
  { ...base, id: 'soon', dueAt: '2026-12-03T09:00:00Z' },
  { ...base, id: 'fired', dueAt: '2026-12-01T09:00:00Z', firedAt: '2026-12-01T09:00:10Z', outcome: 'reminded' },
  { ...base, id: 'any' },
  { ...base, id: 'working', status: 'in_progress', dueAt: '2026-12-01T08:00:00Z', firedAt: '2026-12-01T08:00:05Z' },
  { ...base, id: 'done', status: 'done', done: true, doneAt: '2026-12-01T10:00:00Z', firedAt: '2026-12-01T09:00:00Z' },
];
const groups = groupTodos(todos);
// Started to-dos sit in their own group and no longer count as needing you, even after their time came.
assert.deepEqual(groups.inProgress.map((todo) => todo.id), ['working']);
assert.deepEqual(groups.needsYou.map((todo) => todo.id), ['fired']);
assert.deepEqual(groups.upcoming.map((todo) => todo.id), ['soon', 'later']);
assert.deepEqual(groups.anytime.map((todo) => todo.id), ['any']);
assert.deepEqual(groups.done.map((todo) => todo.id), ['done']);
assert.equal(needsYouCount(todos), 1);
assert.equal(openTodoCount(todos), 5);
assert.deepEqual([5, 6, 10, 11].map(todoBadgeLevel), ['normal', 'warning', 'warning', 'critical']);

// The form only sends what its choice needs and explains what is missing.
const draft = { ...emptyTodoDraft('tab-1', 'session-1'), action: 'prompt' as const };
assert.equal(draftProblem(draft), 'Write what needs doing.');
assert.equal(draftProblem({ ...draft, prompt: 'Review PRs' }), null);
assert.match(draftProblem({ ...draft, prompt: 'Review PRs', machineId: 'm', permissionMode: 'ask' })!, /another computer/);
assert.deepEqual(todoPayload({ ...draft, prompt: ' Review PRs ' }), {
  title: '', notes: '', action: 'prompt', prompt: 'Review PRs', dueAt: null,
  tabId: 'tab-1', sessionId: null, machineId: null, permissionMode: 'workspace_tools',
});
assert.equal(todoPayload({ ...draft, action: 'remind', prompt: 'x' }).prompt, null);

console.log('to-do helper checks passed');
