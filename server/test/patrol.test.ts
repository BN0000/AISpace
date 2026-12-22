import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-patrol-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { closeDb, getDb } = require('../src/db/db');
const { createSession, getSession } = require('../src/nodes/sessions/sessions');
const { inspectSession, patrolSession, normalizePatrolSettings, savePatrolSettings, readPatrolSettings, createPatrolSettingsHandlers } = require('../src/agents/patrol');
const { createTab } = require('../src/projects/tabs');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail !== undefined ? ` -> ${JSON.stringify(detail)}` : ''}`);
}

const NOW = Date.parse('2026-12-08T12:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const base = {
  id: 's1', name: 'Worker', kind: 'session', status: 'idle', terminal_runtime_state: 'inactive', terminal_process_id: null,
  terminal_launch_started_at: null, machine_id: null, permission_mode: 'ask', active_permission_mode: null, no_ask_user: 0,
  active_no_ask_user: null, plugins: [], active_plugins: null, updated_at: '2026-12-08 11:59:00', document: undefined,
};
const input = (overrides: Record<string, unknown> = {}, session: Record<string, unknown> = {}) => ({
  session: { ...base, ...session }, now: NOW, statusSince: null, processAlive: null, activity: [],
  failedDeliveries: { count: 0, lastError: null }, queuedMessages: { count: 0, oldest: null }, ...overrides,
});
const tool = (state: 'completed' | 'failed', minutes = 1) => ({ kind: 'tool', state, timestamp: minutesAgo(minutes), title: 'bash' });
const byId = (report: any, id: string) => report.checks.find((c: any) => c.id === id);

async function main() {
  try {
    const healthy = inspectSession(input({ activity: [tool('completed'), tool('completed')] }));
    check('a quiet idle session is healthy', healthy.verdict === 'healthy' && healthy.summary === 'All checks passed.', healthy);

    const dead = inspectSession(input({ processAlive: false }, { status: 'running', terminal_runtime_state: 'running', terminal_process_id: 999 }));
    check('an open terminal whose process ended is a problem', dead.verdict === 'problem' && byId(dead, 'terminal').state === 'fail', dead);

    const stuckLaunch = inspectSession(input({}, { terminal_runtime_state: 'starting', terminal_launch_started_at: minutesAgo(5) }));
    check('a launch still starting after 5 min is a problem', byId(stuckLaunch, 'terminal').state === 'fail', stuckLaunch);

    const waiting = inspectSession(input({ statusSince: NOW - 40 * 60_000 }, { status: 'waiting' }));
    check('waiting 40 min needs attention', waiting.verdict === 'attention' && /40 min/.test(byId(waiting, 'waiting').detail), waiting);
    const justWaiting = inspectSession(input({ statusSince: NOW - 2 * 60_000 }, { status: 'waiting' }));
    check('waiting 2 min is fine', justWaiting.verdict === 'healthy', justWaiting);

    const silent = inspectSession(input({ activity: [tool('completed', 45)] }, { status: 'running' }));
    check('running with nothing new for 45 min needs attention', byId(silent, 'progress').state === 'warn', silent);

    const flaky = inspectSession(input({ activity: [...Array(6)].map(() => tool('failed')).concat([tool('completed'), tool('completed')]) }));
    check('most recent tool calls failing is a problem', byId(flaky, 'tools').state === 'fail' && /2 of the last 8/.test(byId(flaky, 'tools').detail), flaky);
    const someFail = inspectSession(input({ activity: [tool('failed'), ...[...Array(9)].map(() => tool('completed'))] }));
    check('one failed tool call in ten passes', byId(someFail, 'tools').state === 'pass', someFail);

    const errors = inspectSession(input({ activity: [
      { kind: 'process', state: 'failed', timestamp: minutesAgo(300), title: 'Copilot session error' },
      { kind: 'process', state: 'failed', timestamp: minutesAgo(10), title: 'Subagent failed' },
    ] }));
    check('only errors from the last 2 hours count', byId(errors, 'errors').state === 'warn' && /^1 error/.test(byId(errors, 'errors').detail), errors);

    const drift = inspectSession(input({ processAlive: true }, {
      status: 'running', terminal_runtime_state: 'running', terminal_process_id: 1, permission_mode: 'full_access',
      active_permission_mode: 'ask', plugins: [{ key: 'local:a', source_id: 'x', name: 'a' }], active_plugins: [],
    }));
    check('settings that need a restart are flagged', byId(drift, 'settings').state === 'warn' && /permissions and plugins/.test(byId(drift, 'settings').detail), drift);

    const messages = inspectSession(input({ failedDeliveries: { count: 2, lastError: 'Wake failed' } }));
    check('failed deliveries need attention', byId(messages, 'messages').state === 'warn' && /Wake failed/.test(byId(messages, 'messages').detail), messages);

    const doc = inspectSession(input({}, { kind: 'document', document: { version: 1, preview: '', line_count: 1, source: { path: 'a.md', error: 'File missing' } } }));
    check('a document that cannot follow its file is a problem', doc.kind === 'document' && doc.verdict === 'problem' && doc.checks.length === 1, doc);

    // Settings change what counts as a problem.
    const relaxed = normalizePatrolSettings({ limits: { waitingLongMin: 60 } });
    check('a longer waiting limit lets 40 min pass', inspectSession(input({ statusSince: NOW - 40 * 60_000 }, { status: 'waiting' }), relaxed).verdict === 'healthy');
    const noTools = normalizePatrolSettings({ checks: { tools: false } });
    const quietFlaky = inspectSession(input({ activity: [...Array(6)].map(() => tool('failed')) }), noTools);
    check('a check turned off is left out of the report', !byId(quietFlaky, 'tools') && quietFlaky.verdict === 'healthy', quietFlaky);
    const wide = inspectSession(input({ activity: [{ kind: 'process', state: 'failed', timestamp: minutesAgo(300), title: 'Old error' }] }), normalizePatrolSettings({ limits: { errorWindowHours: 6 } }));
    check('a wider error window counts older errors and says so', byId(wide, 'errors').state === 'warn' && /last 6 hours/.test(byId(wide, 'errors').detail), wide);
    const allOff = normalizePatrolSettings({ checks: Object.fromEntries(['terminal', 'waiting', 'progress', 'tools', 'errors', 'messages', 'settings', 'source'].map((id) => [id, false])) });
    const none = inspectSession(input({ processAlive: false }, { status: 'running', terminal_runtime_state: 'running', terminal_process_id: 9 }), allOff);
    check('with every check off the report says so', none.checks.length === 0 && /turned off/.test(none.summary), none);

    const cleaned = normalizePatrolSettings({ limits: { waitingLongMin: -5, recentTools: 'abc', errorWindowHours: '500' }, speed: 'warp', stopSeconds: 0.2, skip: ['a', 'a', 7, ''], checks: { tools: 'no' } });
    check('bad values are clamped or replaced by defaults',
      cleaned.limits.waitingLongMin === 1 && cleaned.limits.recentTools === 30 && cleaned.limits.errorWindowHours === 72
      && cleaned.speed === 'normal' && cleaned.stopSeconds === 1 && cleaned.skip.length === 1 && cleaned.checks.tools === true, cleaned);

    const tab = createTab('Patrol project');
    check('a project without saved settings uses the defaults', readPatrolSettings(tab.id).limits.waitingLongMin === 15);
    savePatrolSettings(tab.id, { limits: { waitingLongMin: 45 }, skip: ['x'] });
    const stored = readPatrolSettings(tab.id);
    check('settings are saved per project', stored.limits.waitingLongMin === 45 && stored.skip[0] === 'x' && readPatrolSettings(null).limits.waitingLongMin === 15, stored);

    const handlers = createPatrolSettingsHandlers();
    const call = (handler: any, params: any, body?: unknown) => {
      const res: any = { statusCode: 200, body: undefined, status(code: number) { this.statusCode = code; return this; }, json(value: unknown) { this.body = value; return this; } };
      handler({ params, body }, res, () => undefined);
      return res;
    };
    check('unknown projects get 404', call(handlers.get, { id: 'nope' }).statusCode === 404);
    check('a non-object body is rejected', call(handlers.put, { id: tab.id }, [1]).statusCode === 400);
    const put = call(handlers.put, { id: tab.id }, { speed: 'fast', stopSeconds: 5 });
    check('PUT saves and returns the cleaned settings', put.statusCode === 200 && put.body.speed === 'fast' && call(handlers.get, { id: tab.id }).body.stopSeconds === 5, put.body);

    const tabbed = createSession('Tabbed');
    getDb().prepare(`UPDATE sessions SET status = 'waiting', tab_id = ? WHERE id = ?`).run(tab.id, tabbed.id);
    getDb().prepare(`INSERT INTO session_activity_events (id, session_id, kind, title, state, occurred_at) VALUES ('e2', ?, 'status', 'Waiting', 'waiting', ?)`)
      .run(tabbed.id, minutesAgo(30));
    savePatrolSettings(tab.id, { limits: { waitingLongMin: 45 } });
    const fromTab = await patrolSession(getSession(tabbed.id), async () => ({ status: 'unavailable', events: [] }), NOW);
    check('a session is checked with its project settings', byId(fromTab, 'waiting').state === 'pass', fromTab);

    // Reads the database and the Copilot log for a real session.
    const session = createSession('Patrolled');
    getDb().prepare(`UPDATE sessions SET status = 'waiting', copilot_session_id = '11111111-2222-3333-4444-555555555555' WHERE id = ?`).run(session.id);
    getDb().prepare(`INSERT INTO session_activity_events (id, session_id, kind, title, state, occurred_at) VALUES ('e1', ?, 'status', 'Waiting', 'waiting', ?)`)
      .run(session.id, minutesAgo(30));
    getDb().prepare(`INSERT INTO message_deliveries (id, session_id, status, error, started_at) VALUES ('d1', ?, 'failed', 'No terminal', ?)`)
      .run(session.id, minutesAgo(60));
    const fakeLog = async () => ({ status: 'available', events: [tool('failed', 5), tool('failed', 4), tool('failed', 3)] });
    const live = await patrolSession(getSession(session.id), fakeLog, NOW);
    check('patrolSession combines status time, deliveries and the Copilot log',
      byId(live, 'waiting').state === 'warn' && byId(live, 'messages').state === 'warn' && byId(live, 'tools').state === 'warn' && live.verdict === 'attention', live);
  } finally {
    closeDb?.();
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log(`\n${total - failed}/${total} passed`);
  if (failed) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
