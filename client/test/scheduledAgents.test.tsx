import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotificationToastRegion } from '../src/components/panels/NotificationCenter';
import { createScheduledAgentNotification } from '../src/lib/state/notifications';
import {
  AGENT_TEMPLATES, ALL_DAYS, NO_TAG, WORK_DAYS, applyTemplate, durationLabel, filterByTags, groupByTag, normalizeTags,
  relativeTime, scheduleLabel, tagCounts,
} from '../src/lib/projects/scheduledAgents';
import AgentAvatar, { resolveAvatar } from '../src/components/common/AgentAvatar';
import { TagInput } from '../src/components/dialogs/ScheduledAgentEditor';
import { loadViewPrefs } from '../src/components/spaces/ScheduledAgentsSpace';
import { useStore } from '../src/lib/state/store';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
}

console.log('schedule labels');
const label = (s: Parameters<typeof scheduleLabel>[0]) => scheduleLabel(s);
check('manual', label({ kind: 'manual', intervalMinutes: null, time: null, days: [] }) === 'Manual only');
check('every 12 hours', label({ kind: 'interval', intervalMinutes: 720, time: null, days: [] }) === 'Every 12 hours');
check('every 3 hours', label({ kind: 'interval', intervalMinutes: 180, time: null, days: [] }) === 'Every 3 hours');
check('every hour', label({ kind: 'interval', intervalMinutes: 60, time: null, days: [] }) === 'Every hour');
check('every 90 minutes', label({ kind: 'interval', intervalMinutes: 90, time: null, days: [] }) === 'Every 90 minutes');
check('every 2 days', label({ kind: 'interval', intervalMinutes: 2880, time: null, days: [] }) === 'Every 2 days');
check('weekdays', label({ kind: 'daily', intervalMinutes: null, time: '09:00', days: WORK_DAYS }).startsWith('Weekdays at'));
check('every day', label({ kind: 'daily', intervalMinutes: null, time: '18:30', days: [...ALL_DAYS].reverse() }).startsWith('Every day at'));
check('custom days', label({ kind: 'daily', intervalMinutes: null, time: '09:00', days: [1, 3] }).startsWith('Mon, Wed at'));
check('weekly', label({ kind: 'weekly', intervalMinutes: null, time: '09:00', days: [5] }).startsWith('Every Friday at'));

console.log('relative time and duration');
const now = Date.parse('2026-01-01T12:00:00Z');
check('in 3 h', relativeTime('2026-01-01T15:00:00Z', now) === 'in 3 h');
check('5 min ago', relativeTime('2026-01-01T11:55:00Z', now) === '5 min ago');
check('just now', relativeTime('2026-01-01T11:59:50Z', now) === 'just now');
check('in 2 days', relativeTime('2026-01-03T12:00:00Z', now) === 'in 2 days');
check('null', relativeTime(null, now) === '—');
check('duration seconds', durationLabel('2026-01-01T12:00:00Z', '2026-01-01T12:00:42Z') === '42s');
check('duration minutes', durationLabel('2026-01-01T12:00:00Z', '2026-01-01T12:03:05Z') === '3m 5s');

console.log('templates');
const flight = AGENT_TEMPLATES.find((t) => t.id === 'flight-check');
check('flight template exists', !!flight);
const flightDraft = applyTemplate(flight!);
check('flight runs every 12 hours', flightDraft.schedule.kind === 'interval' && flightDraft.schedule.intervalMinutes === 720);
check('flight asks for the tracker link', /tracker|flight/i.test(flightDraft.instructions));
check('template keeps safe default permission', flightDraft.permissionMode !== 'ask');
const stale = applyTemplate(AGENT_TEMPLATES.find((t) => t.id === 'stale-prs')!);
check('stale PRs runs daily', stale.schedule.kind === 'daily' && !!stale.schedule.time);
check('every template has name and instructions', AGENT_TEMPLATES.every((t) => {
  const d = applyTemplate(t);
  return d.name.trim() && d.instructions.trim();
}));

console.log('notification');
const notice = createScheduledAgentNotification(
  { runId: 'run-1', agentId: 'a1', agentName: 'Stale PRs', message: '2 PRs waiting > 3 days', status: 'succeeded' },
  { now },
);
check('type and run id', notice.type === 'scheduled-agent' && notice.scheduledRunId === 'run-1');
check('title is agent name', notice.title === 'Stale PRs' && notice.message === '2 PRs waiting > 3 days');
check('info severity', notice.severity === 'info');
const failedNotice = createScheduledAgentNotification({ runId: 'run-2', agentId: 'a1', agentName: 'Flight', message: 'boom', status: 'failed' });
check('failed is error', failedNotice.severity === 'error' && failedNotice.title === 'Flight failed');

const markup = renderToStaticMarkup(
  <NotificationToastRegion notifications={[notice]} sessionIds={new Set()} onOpen={() => {}} onDismiss={() => {}} />
);
check('toast shows Open run', markup.includes('Open run'), markup.slice(0, 300));
check('toast does not show Open session', !markup.includes('Open session'));

console.log('store');
useStore.getState().openScheduledSpace('run-1');
check('open sets focus run', useStore.getState().scheduledSpaceOpen && useStore.getState().scheduledFocusRunId === 'run-1');
useStore.getState().closeScheduledSpace();
check('close clears focus', !useStore.getState().scheduledSpaceOpen && useStore.getState().scheduledFocusRunId === null);
const before = useStore.getState().scheduledVersion;
useStore.getState().bumpScheduled();
check('bump increments version', useStore.getState().scheduledVersion === before + 1);

console.log('tags');
check('normalize trims, merges spaces, dedupes ignoring case', JSON.stringify(normalizeTags(['  Release  plan', 'PRs', 'prs', ''])) === '["Release plan","PRs"]');
const tagged = [
  { id: 'a', tags: ['PRs', 'Team'] },
  { id: 'b', tags: ['prs'] },
  { id: 'c', tags: [] },
  { id: 'd', tags: ['Release'] },
];
check('tag counts merge case', JSON.stringify(tagCounts(tagged)) === '[{"tag":"PRs","count":2},{"tag":"Release","count":1},{"tag":"Team","count":1}]', tagCounts(tagged));
check('no filter shows everything', filterByTags(tagged, []).length === 4);
check('filter matches any selected tag, ignoring case', filterByTags(tagged, ['prs', 'Release']).map((a) => a.id).join() === 'a,b,d');
const groups = groupByTag(tagged);
check('groups per tag, agents can be in two groups, untagged last',
  groups.map((g) => `${g.tag}:${g.agents.map((a) => a.id).join('')}`).join('|') === `PRs:ab|Release:d|Team:a|${NO_TAG}:c`, groups);
check('templates come with a picture and tags', AGENT_TEMPLATES.every((t) => { const d = applyTemplate(t); return !!d.avatar && d.tags.length > 0; }));

console.log('avatars');
const auto1 = resolveAvatar(null, 'agent-1');
check('automatic avatar is stable per agent', JSON.stringify(auto1) === JSON.stringify(resolveAvatar(null, 'agent-1')) && auto1.kind === 'icon' && auto1.auto);
const autos = new Set(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((id) => { const r = resolveAvatar(null, id); return r.kind === 'icon' ? `${r.icon}:${r.color}` : ''; }));
check('different agents get different automatic avatars', autos.size >= 5, [...autos]);
check('chosen icon is used', JSON.stringify(resolveAvatar('icon:plane:sky', 'x')) === '{"kind":"icon","icon":"plane","color":"sky","auto":false}');
check('unknown icon falls back to automatic', resolveAvatar('icon:nope:sky', 'x').kind === 'icon' && (resolveAvatar('icon:nope:sky', 'x') as any).auto);
check('image avatar is shown as image', resolveAvatar('data:image/png;base64,AAAA', 'x').kind === 'image');
check('svg is never used as image', resolveAvatar('data:image/svg+xml;base64,AAAA', 'x').kind === 'icon');
const iconMarkup = renderToStaticMarkup(<AgentAvatar avatar="icon:plane:sky" seed="x" name="Flight" />);
check('icon avatar renders the icon', iconMarkup.includes('data-agent-avatar="plane"') && iconMarkup.includes('<svg'));
const imageMarkup = renderToStaticMarkup(<AgentAvatar avatar="data:image/png;base64,AAAA" seed="x" name="Pic" />);
check('image avatar renders an img', imageMarkup.includes('<img') && imageMarkup.includes('data:image/png;base64,AAAA'));
const tagMarkup = renderToStaticMarkup(<TagInput tags={['PRs']} knownTags={['PRs', 'Release']} onChange={() => {}} />);
check('tag input shows chips and suggests unused tags', tagMarkup.includes('Remove tag PRs') && tagMarkup.includes('value="Release"') && !tagMarkup.includes('<option value="PRs"'));

console.log('view settings');
const storage = (value: string | null) => ({ getItem: () => value });
check('default is grid, not grouped', JSON.stringify(loadViewPrefs(storage(null))) === '{"layout":"grid","groupByTag":false,"tagFilter":[]}');
check('saved list + grouped + filter is restored', JSON.stringify(loadViewPrefs(storage('{"layout":"list","groupByTag":true,"tagFilter":["PRs",3]}'))) === '{"layout":"list","groupByTag":true,"tagFilter":["PRs"]}');
check('broken saved value falls back', loadViewPrefs(storage('{oops')).layout === 'grid');

console.log(`\n${total - failed}/${total} passed`);
if (failed) process.exit(1);
