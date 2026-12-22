import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';

const root = path.join(process.cwd(), `.test-data-space-log-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'space-log.db');

const express = require('express');
const { getDb } = require('../src/db/db');
const { createTab } = require('../src/projects/tabs');
const { moveSessionToTab } = require('../src/projects/tabs');
const { createSession, deleteSession, getSession, updateSession } = require('../src/nodes/sessions/sessions');
const { createContainer, setSessionContainer } = require('../src/relationships/containers');
const { recordGraphEvent } = require('../src/agents/graph-events');
const { exportSpaceLog, parseSpaceLogQuery, pruneSpaceLog, readSpaceLog, recordSpaceLog } = require('../src/projects/space-log');
const { spaceLogRecorder } = require('../src/projects/space-log-recorder');
const { captainLog } = require('../src/agents/captain');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function addStatus(sessionId: string, state: string, at: string) {
  getDb().prepare(
    `INSERT INTO session_activity_events (id, session_id, kind, title, detail, state, occurred_at)
     VALUES (?, ?, 'status', ?, '', ?, ?)`
  ).run(`${sessionId}-${at}-${Math.random()}`, sessionId, `Status changed to ${state}`, state, at);
}

/** A tiny app with the recorder in front of routes that change the database like the real ones. */
function app() {
  const server = express();
  server.use(express.json());
  const logged: string[] = [];
  server.use(spaceLogRecorder((tabId: string) => logged.push(tabId)));
  server.post('/api/sessions', (req: any, res: any) => res.status(201).json(createSession({ name: req.body.name, tabId: req.body.tabId })));
  server.patch('/api/sessions/:id', (req: any, res: any) => {
    updateSession(req.params.id, req.body);
    res.json(getSession(req.params.id));
  });
  server.delete('/api/sessions/:id', (req: any, res: any) => { deleteSession(req.params.id); res.status(204).end(); });
  server.patch('/api/sessions/:id/tab', (req: any, res: any) => res.json(moveSessionToTab(req.params.id, req.body.tabId)));
  server.post('/api/sessions/:id/open-terminal', (_req: any, res: any) => res.status(500).json({ error: 'Terminal.app is not allowed', detail: 'macOS blocked it' }));
  server.post('/api/agent/anything', (_req: any, res: any) => res.json({ ok: true }));
  return { server, logged };
}

async function main() {
  const alpha = createTab('Alpha');
  const beta = createTab('Beta');

  // --- The recorder logs the user's changes with names ---
  const { server, logged } = app();
  const listener = server.listen(0);
  const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
  const call = (method: string, url: string, body?: unknown) => fetch(`${base}${url}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const created = await (await call('POST', '/api/sessions', { name: 'Builder', tabId: alpha.id })).json();
  await call('PATCH', `/api/sessions/${created.id}`, { name: 'Release builder' });
  await call('PATCH', `/api/sessions/${created.id}`, { position_x: 40 });
  await call('POST', `/api/sessions/${created.id}/open-terminal`, {});
  const doomed = await (await call('POST', '/api/sessions', { name: 'Scratch', tabId: alpha.id })).json();
  await call('DELETE', `/api/sessions/${doomed.id}`);
  const traveller = await (await call('POST', '/api/sessions', { name: 'Traveller', tabId: alpha.id })).json();
  await call('PATCH', `/api/sessions/${traveller.id}/tab`, { tabId: beta.id });
  await call('POST', '/api/agent/anything', {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  listener.close();

  const alphaLog = readSpaceLog(alpha.id).entries.map((entry: any) => entry.summary);
  check('creating a session is logged', alphaLog.includes('You created session "Builder"'), JSON.stringify(alphaLog));
  check('renaming is logged with both names', alphaLog.includes('You renamed session "Builder" to "Release builder"'));
  check('a plain move on the map is not logged', !alphaLog.some((summary: string) => summary.includes('position')) && alphaLog.filter((s: string) => s.includes('Release builder')).length === 2);
  check('deleting logs the name it had', alphaLog.includes('You deleted session "Scratch"'));
  check('moving to another space is logged in the old space', alphaLog.includes('You moved session "Traveller" to space "Beta"'));
  const betaLog = readSpaceLog(beta.id).entries.map((entry: any) => entry.summary);
  check('…and in the new space', betaLog.includes('You moved session "Traveller" here from space "Alpha"'), JSON.stringify(betaLog));
  const launch = readSpaceLog(alpha.id).entries.find((entry: any) => entry.source === 'launch_failed');
  check('a failed launch is logged as an error with the reason', launch?.level === 'error' && launch.detail === 'Terminal.app is not allowed: macOS blocked it', JSON.stringify(launch));
  check('agent API calls are not recorded by the recorder', !logged.includes('undefined') && logged.every((tabId) => tabId === alpha.id || tabId === beta.id));
  check('the recorder reports each new entry', logged.filter((tabId) => tabId === alpha.id).length === 7 && logged.filter((tabId) => tabId === beta.id).length === 1, String(logged.length));

  // --- Other sources are merged in, newest first ---
  const worker = createSession({ name: 'Worker', tabId: alpha.id });
  addStatus(worker.id, 'running', ago(30));
  addStatus(worker.id, 'idle', ago(20));
  recordGraphEvent({ tab_id: alpha.id, actor_session_id: worker.id, actor_name: 'Worker', action: 'create_session', target_id: null, target_name: 'Helper', summary: 'created worker "Helper"', created_at: ago(25) });
  const all = readSpaceLog(alpha.id).entries;
  check('entries are newest first', all.every((entry: any, index: number) => index === 0 || all[index - 1].at >= entry.at));
  check('status changes are included as details', all.some((entry: any) => entry.summary === '"Worker" is now idle' && entry.level === 'info'));
  check('agent map changes are included', all.some((entry: any) => entry.actor.type === 'agent' && entry.summary === 'created worker "Helper"'));

  const important = readSpaceLog(alpha.id, { level: 'important' }).entries;
  check('"important" leaves out status details', important.length > 0 && important.every((entry: any) => entry.level !== 'info'));
  const errors = readSpaceLog(alpha.id, { level: 'errors' }).entries;
  check('"errors" shows only failures', errors.length === 1 && errors[0].source === 'launch_failed');
  const sessionsOnly = readSpaceLog(alpha.id, { category: 'sessions' }).entries;
  check('type filter keeps one kind', sessionsOnly.length > 0 && sessionsOnly.every((entry: any) => entry.category === 'sessions'));
  const searched = readSpaceLog(alpha.id, { q: 'RELEASE builder' }).entries;
  check('search matches words in any case', searched.length === 2);
  const aboutWorker = readSpaceLog(alpha.id, { node: worker.id }).entries;
  check('node filter keeps entries about or by one session', aboutWorker.length === 4, String(aboutWorker.length));
  check('older creations are filled in from the session itself', all.some((entry: any) => entry.summary === 'Session "Worker" was created'));
  check('a creation the log already has is not shown twice', !all.some((entry: any) => entry.summary === 'Session "Builder" was created'));
  check('the space creation is shown', all.some((entry: any) => entry.summary === 'This space was created'));

  // --- Paging through many entries returns each one once ---
  const busy = createTab('Busy');
  const chatty = createSession({ name: 'Chatty', tabId: busy.id });
  for (let index = 0; index < 700; index += 1) addStatus(chatty.id, index % 2 ? 'running' : 'idle', ago(1000 - index));
  for (let index = 0; index < 5; index += 1) recordSpaceLog({ tab_id: busy.id, kind: 'test', category: 'changes', summary: `Important ${index}`, created_at: ago(990 - index * 100) });
  const seen = new Set<string>();
  let page = readSpaceLog(busy.id, { limit: 120 });
  let pages = 1;
  for (const entry of page.entries) seen.add(entry.id);
  while (page.next && pages < 20) {
    page = readSpaceLog(busy.id, { limit: 120, before: page.next });
    for (const entry of page.entries) seen.add(entry.id);
    pages += 1;
  }
  check('paging reaches every entry exactly once', seen.size === 707, `${seen.size} in ${pages} pages`);
  const fewImportant = readSpaceLog(busy.id, { level: 'important', limit: 50 });
  check('important entries are found under many details', fewImportant.entries.length === 7 && fewImportant.next === null, JSON.stringify(fewImportant.entries.length));

  // --- Private sessions stay out of the agent's view ---
  const vault = createContainer('Vault', 'boundary', {}, alpha.id);
  setSessionContainer(worker.id, vault.id);
  const hidden = readSpaceLog(alpha.id, { hidePrivate: true }).entries;
  check('agents do not see entries about private sessions', hidden.every((entry: any) => entry.node_id !== worker.id && entry.actor.id !== worker.id));
  const captain = captainLog(alpha.id, {});
  check('the captain gets important entries in short form', captain.entries.length > 0 && captain.entries.every((entry: any) => entry.level !== 'info' && typeof entry.what === 'string'));

  // --- Export ---
  const markdown = exportSpaceLog(alpha.id, 'Alpha', 'md');
  check('markdown export has a title, days and entries', markdown.startsWith('# Space log: Alpha') && /\n## \d{4}-\d{2}-\d{2}\n/.test(markdown) && markdown.includes('You deleted session "Scratch"'));
  const jsonl = exportSpaceLog(alpha.id, 'Alpha', 'jsonl').trim().split('\n').map((line: string) => JSON.parse(line));
  check('jsonl export has one entry per line', jsonl.length === readSpaceLog(alpha.id, { limit: 1000 }).entries.length);

  // --- Query parsing ---
  const parsed = parseSpaceLogQuery({ level: 'important', type: 'runs', q: '  deploy ', limit: '20', before: '2026-01-01T00:00:00.000Z' });
  check('query string is parsed', parsed.level === 'important' && parsed.category === 'runs' && parsed.q === 'deploy' && parsed.limit === 20);
  check('unknown filters are ignored', parseSpaceLogQuery({ level: 'loud', type: 'nope' }).level === 'all' && parseSpaceLogQuery({ type: 'nope' }).category === null);

  // --- Entries that share one timestamp ---
  const ties = createTab('Ties');
  const instant = ago(30);
  for (let index = 0; index < 5; index += 1) recordSpaceLog({ tab_id: ties.id, kind: 'test', category: 'changes', summary: `Same time ${index}`, created_at: instant });
  const tied = new Set<string>();
  let tieCursor: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const result = readSpaceLog(ties.id, { limit: 2, before: tieCursor });
    result.entries.forEach((entry: any) => tied.add(entry.summary));
    if (!result.next) break;
    tieCursor = result.next;
  }
  check('paging never drops entries that share a timestamp', [0, 1, 2, 3, 4].every((index) => tied.has(`Same time ${index}`)), JSON.stringify([...tied]));
  // A source that fills its page in one instant must not hide the rest of that instant.
  for (let index = 0; index < 310; index += 1) recordSpaceLog({ tab_id: ties.id, kind: 'test', category: 'changes', summary: `Burst ${index}`, created_at: ago(60) });
  for (let index = 0; index < 3; index += 1) recordSpaceLog({ tab_id: ties.id, kind: 'test', category: 'changes', summary: `Before burst ${index}`, created_at: ago(61) });
  const tiesAll = readSpaceLog(ties.id, { limit: 1000 }).entries.map((entry: any) => entry.summary);
  check('older entries behind a burst are still reached', tiesAll.includes('Before burst 2') && tiesAll.includes('This space was created'), String(tiesAll.length));

  // --- Big exports ---
  const big = createTab('Big');
  for (let index = 0; index < 1500; index += 1) recordSpaceLog({ tab_id: big.id, kind: 'test', category: 'changes', summary: `Change ${index}`, created_at: ago(2000 - index) });
  const bigJsonl = exportSpaceLog(big.id, 'Big', 'jsonl').trim().split('\n');
  check('exports go past 1,000 entries', bigJsonl.length === 1501, String(bigJsonl.length));

  // --- Retention ---
  recordSpaceLog({ tab_id: alpha.id, kind: 'test', category: 'changes', summary: 'Ancient', created_at: new Date(Date.now() - 91 * 86_400_000).toISOString() });
  recordSpaceLog({ tab_id: 'gone-tab', kind: 'test', category: 'changes', summary: 'Orphan' });
  pruneSpaceLog();
  const left = getDb().prepare("SELECT summary FROM space_log_events WHERE summary IN ('Ancient', 'Orphan')").all();
  check('entries older than 90 days and of deleted spaces are removed', left.length === 0);
  check('recent entries stay', readSpaceLog(alpha.id).entries.some((entry: any) => entry.summary === 'You created session "Builder"'));

  console.log(`\n${total - failed}/${total} passed`);
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
});
