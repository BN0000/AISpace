import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionWithAgents } from '../src/nodes/sessions/sessions';
import type { MessagingState, PublicMessage } from '../src/teamwork/messaging';
import type { HubView } from '../src/teamwork/hubs';
import { TEAM_COLORS, pickTeamColor } from '../src/teamwork/teamColors';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-teams-'));
const workspaces = path.join(root, 'workspaces');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const launchLog = path.join(root, 'wakes.jsonl');
const baseFile = path.join(root, 'base-url');
const capability = 'teams-test-capability-00000000000000001';
fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
fs.mkdirSync(bin);
fs.copyFileSync(path.join(__dirname, 'fixtures/messaging-copilot.cjs'), path.join(bin, 'copilot'));
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(launchLog, '');
let child: ChildProcess | undefined;
let base = '';

async function start() {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOME: home, PORT: '0',
      CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
      CLI_MANAGER_CAPABILITY_TOKEN: capability,
      CLI_MANAGER_DB_PATH: path.join(root, 'test.db'),
      CLI_MANAGER_WORKSPACES_DIR: workspaces,
      CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
      CLI_MANAGER_SESSION_STATE_DIR: path.join(home, '.copilot', 'session-state'),
      COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
      COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      MESSAGING_TEST_LAUNCH_LOG: launchLog,
      MESSAGING_TEST_BASE_FILE: baseFile,
      CLI_MANAGER_LISTEN_HOLD_SECONDS: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start:\n${log}`)), 15000);
    const read = (chunk: Buffer) => {
      log += chunk.toString();
      const match = log.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    child!.stdout!.on('data', read);
    child!.stderr!.on('data', read);
    child!.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}):\n${log}`));
    });
  });
  fs.writeFileSync(baseFile, base);
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
  const timer = setTimeout(() => child?.kill('SIGKILL'), 5000);
  child.kill('SIGTERM');
  await stopped;
  clearTimeout(timer);
}

async function request<T = Record<string, unknown>>(
  route: string, method = 'GET', body?: unknown, token?: string, expected = 200
): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(token ? { 'X-CLI-Manager-Token': token } : { 'X-CLI-Manager-Capability': capability }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json() as T;
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(result)}`);
  return result;
}

function tokenFor(id: string): string {
  const instructions = fs.readFileSync(path.join(workspaces, id, 'AGENTS.md'), 'utf8');
  const match = instructions.match(/- Access token: `([^`]+)`/);
  assert.ok(match);
  return match[1];
}

const sessionById = async (id: string) =>
  (await request<SessionWithAgents[]>('/api/sessions')).find((session) => session.id === id)!;
const state = () => request<MessagingState>('/api/messaging');
const message = (id: string) => request<PublicMessage>(`/api/messaging/messages/${id}`);
const wakes = () => fs.readFileSync(launchLog, 'utf8').trim().split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as { cwd: string; args: string[]; background: string | null });
const wakesFor = (id: string) => wakes().filter((wake) => wake.cwd === fs.realpathSync(path.join(workspaces, id)));

async function until<T>(label: string, check: () => Promise<T | null | undefined | false>, timeout = 15000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}


type Task = { id: string; title: string; status: string; owner_session_id: string | null; plan_status: string | null; plan_feedback: string | null };
type Team = { tab: { id: string; name: string }; hub: HubView; lead: string; teammates: string[] };

async function main() {
  await start();
  const project = fs.mkdtempSync(path.join(root, 'project-'));
  const hub = (id: string) => request<HubView>(`/api/hubs/${id}`);
  const settle = () => until('deliveries to finish', async () => (await state()).deliveries.every((d) => d.status !== 'running'), 20000);
  const prompts = (id: string) => wakesFor(id).map((wake) => wake.args[wake.args.indexOf('-p') + 1]);

  // Bad input makes nothing, not even the tab.
  const tabsBefore = (await request<unknown[]>('/api/tabs')).length;
  const good = { name: 'Docs team', goal: 'Write the guide', teammates: [{ name: 'Researcher', role: 'Finds facts' }] };
  await request('/api/teams', 'POST', { ...good, permissionMode: 'ask' }, undefined, 400);
  await request('/api/teams', 'POST', { ...good, teammates: [] }, undefined, 400);
  await request('/api/teams', 'POST', { ...good, teammates: [{ name: 'Lead', role: 'x' }] }, undefined, 400);
  await request('/api/teams', 'POST', { ...good, projectDir: path.join(root, 'missing') }, undefined, 400);
  assert.equal((await request<unknown[]>('/api/tabs')).length, tabsBefore);

  // A team gets its own tab with a lead, teammates and the team hub.
  const created = await request<Team>('/api/teams', 'POST', {
    name: 'Guide team', goal: 'Write the setup guide', projectDir: project,
    lead: { name: 'Lead', role: 'Plans and reviews' },
    teammates: [{ name: 'Researcher', role: 'Finds facts' }, { name: 'Writer', role: 'Writes pages' }],
    requirePlanApproval: true,
    checkCommand: 'test -f ok.txt || { echo "missing ok.txt"; exit 1; }',
  }, undefined, 201);
  const [researcher, writer] = created.teammates;
  const lead = created.lead;
  const teamId = created.hub.id;
  assert.equal(created.tab.name, 'Guide team');
  assert.ok((await request<Array<{ id: string }>>('/api/tabs')).some((t) => t.id === created.tab.id));
  for (const id of [lead, researcher, writer]) {
    const session = await sessionById(id);
    assert.equal(session.tab_id, created.tab.id);
    assert.equal(session.permission_mode, 'workspace_tools_network');
    assert.deepEqual(JSON.parse(session.allowed_dirs ?? '[]'), [project]);
  }
  let view = created.hub;
  assert.equal(view.is_team, true);
  assert.equal(view.require_plan, true);
  assert.equal(view.lead_session_id, lead);
  assert.equal(view.max_rounds, 30);
  assert.deepEqual(view.members.map((m) => [m.name, m.role, m.state]), [
    ['Lead', 'Plans and reviews', 'active'], ['Researcher', 'Finds facts', 'active'], ['Writer', 'Writes pages', 'active'],
  ]);

  // Team members get a personal team skill; it names their own role.
  const teamSkill = (id: string) => path.join(workspaces, id, '.github/skills/ai-space-team/SKILL.md');
  await until('team skills written', async () => [lead, researcher, writer].every((id) => fs.existsSync(teamSkill(id))));
  const leadSkill = fs.readFileSync(teamSkill(lead), 'utf8');
  assert.match(leadSkill, /name: ai-space-team/);
  assert.match(leadSkill, /## You on team "Guide team"/);
  assert.match(leadSkill, /You are the \*\*lead\*\* with the role \*\*Plans and reviews\*\*/);
  assert.match(leadSkill, /Plan approval: on/);
  assert.match(leadSkill, /Quality check before finishing a task: `test -f ok.txt/);
  const researcherSkill = fs.readFileSync(teamSkill(researcher), 'utf8');
  assert.match(researcherSkill, /You are the \*\*teammate\*\* with the role \*\*Finds facts\*\*/);
  assert.match(researcherSkill, /- Lead: Lead/);
  assert.match(fs.readFileSync(path.join(workspaces, researcher, 'AGENTS.md'), 'utf8'), /`ai-space-team`: you are on an agent team/);

  // The kickoff wakes only the lead, with the team rules on its board.
  await until('lead kickoff wake', async () => wakesFor(lead).length === 1);
  await settle();
  assert.equal(wakesFor(researcher).length, 0);
  assert.equal(wakesFor(writer).length, 0);
  const kickoff = prompts(lead)[0];
  assert.match(kickoff, /You lead the agent team "Guide team"/);
  assert.match(kickoff, /This group chat is an agent team/);
  assert.match(kickoff, /Your role: Plans and reviews/);
  assert.match(kickoff, /\/teammates/);
  assert.match(kickoff, /Plan approval is on/);
  assert.match(kickoff, /Quality check/);

  const leadToken = tokenFor(lead);
  const rToken = tokenFor(researcher);
  const wToken = tokenFor(writer);

  // Agents cannot make teams; only the user can.
  await request('/api/teams', 'POST', good, leadToken, 401);

  // The lead assigns work; that wakes the teammate, who sees its role and the plan rule.
  const task = (await request<{ task: Task }>(`/api/agent/hubs/${teamId}/tasks`, 'POST',
    { title: 'Collect facts', detail: 'List the install steps', assignee: researcher }, leadToken, 201)).task;
  await until('researcher wake', async () => wakesFor(researcher).length === 1);
  await settle();
  assert.match(prompts(researcher)[0], /Your role: Finds facts/);
  assert.match(prompts(researcher)[0], /submit a plan/);
  assert.match(prompts(researcher)[0], /Detail: List the install steps/);

  // Plan approval: no done before an approved plan.
  const doneRoute = `/api/agent/hubs/${teamId}/tasks/${task.id}/done`;
  const planRoute = `/api/agent/hubs/${teamId}/tasks/${task.id}/plan`;
  assert.match((await request<{ error: string }>(doneRoute, 'POST', { result: 'x' }, rToken, 409)).error, /approved plan/);
  await request(planRoute, 'POST', { plan: 'Not mine' }, wToken, 403);
  const leadWakes = wakesFor(lead).length;
  let t = (await request<{ task: Task }>(planRoute, 'POST', { plan: 'Read the README, then list steps.' }, rToken)).task;
  assert.equal(t.plan_status, 'submitted');
  await until('lead woken for the plan', async () => wakesFor(lead).length > leadWakes);
  await settle();
  assert.ok(prompts(lead).some((p) => p.includes('submitted a plan for "Collect facts"')));
  await request(`${planRoute}/review`, 'POST', { approve: true }, rToken, 403);
  await request(`${planRoute}/review`, 'POST', { approve: false }, leadToken, 400);
  t = (await request<{ task: Task }>(`${planRoute}/review`, 'POST', { approve: false, feedback: 'Also check the FAQ.' }, leadToken)).task;
  assert.equal(t.plan_status, 'rejected');
  assert.equal(t.plan_feedback, 'Also check the FAQ.');
  await request(`${planRoute}/review`, 'POST', { approve: true }, leadToken, 409);
  await request(planRoute, 'POST', { plan: 'Read the README and the FAQ, then list steps.' }, rToken);
  await settle();
  // The user can review too.
  view = await request<HubView>(`/api/hubs/${teamId}/tasks/${task.id}/plan/review`, 'POST', { approve: true });
  assert.equal(view.tasks.find((x) => x.id === task.id)!.plan_status, 'approved');
  await settle();

  // Quality check: a failing check keeps the task claimed and shows the output.
  const failed = await request<{ error: string }>(doneRoute, 'POST', { result: 'Steps listed' }, rToken, 409);
  assert.match(failed.error, /missing ok\.txt/);
  assert.equal((await hub(teamId)).tasks.find((x) => x.id === task.id)!.status, 'claimed');
  fs.writeFileSync(path.join(project, 'ok.txt'), 'ok');
  const doneAt = new Date().toISOString();
  assert.equal((await request<{ task: Task }>(doneRoute, 'POST', { result: 'Steps listed' }, rToken)).task.status, 'done');

  // The user can mark done without the check.
  const userTask = (await request<HubView>(`/api/hubs/${teamId}/tasks`, 'POST', { title: 'User task', assignee: writer }, undefined, 201)).tasks.at(-1)!;
  fs.rmSync(path.join(project, 'ok.txt'));
  assert.equal((await request<HubView>(`/api/hubs/${teamId}/tasks/${userTask.id}/done`, 'POST', { result: 'ok' })).tasks.find((x) => x.id === userTask.id)!.status, 'done');
  // Only teams have these settings; agents cannot change them.
  const chat = await request<HubView>('/api/hubs', 'POST', { name: 'Plain chat', tabId: created.tab.id }, undefined, 201);
  await request(`/api/hubs/${chat.id}`, 'PATCH', { checkCommand: 'true' }, undefined, 400);
  assert.equal((await request<HubView>(`/api/hubs/${teamId}`, 'PATCH', { checkCommand: null })).check_command, null);
  await request(`/api/agent/hubs/${chat.id}/tasks/x/plan`, 'POST', { plan: 'x' }, leadToken, 404);

  // When every teammate is idle after doing something, the lead hears it once.
  const idleNotices = async (since = '') => (await hub(teamId)).posts.filter((p) => p.body.startsWith('All teammates are idle') && p.created_at > since).length;
  await settle();
  await until('idle notice after the task was done', async () => (await idleNotices(doneAt)) >= 1);
  await settle();
  const notices = await idleNotices();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await settle();
  assert.equal(await idleNotices(), notices, 'no new idle notice without new teammate work');
  assert.ok(prompts(lead).some((p) => p.includes('All teammates are idle')));

  // The lead can add a teammate; it joins the team tab with the same permissions and is woken.
  await request(`/api/agent/hubs/${teamId}/teammates`, 'POST', { name: 'Tester', role: 'Checks' }, rToken, 403);
  await request(`/api/agent/hubs/${teamId}/teammates`, 'POST', { name: 'Writer', role: 'Dup' }, leadToken, 409);
  const spawned = await request<{ session_id: string }>(`/api/agent/hubs/${teamId}/teammates`, 'POST', { name: 'Tester', role: 'Checks the steps' }, leadToken, 201);
  const tester = await sessionById(spawned.session_id);
  assert.equal(tester.tab_id, created.tab.id);
  assert.equal(tester.permission_mode, 'workspace_tools_network');
  assert.equal((await hub(teamId)).members.find((m) => m.session_id === tester.id)!.role, 'Checks the steps');
  await until('tester wake', async () => wakesFor(tester.id).length === 1);
  await settle();
  assert.match(prompts(tester.id)[0], /You joined the team as Checks the steps/);

  // Shutdown: the lead cannot end the team while teammates run.
  assert.match((await request<{ error: string }>(`/api/agent/hubs/${teamId}/done`, 'POST', { summary: 'x' }, leadToken, 409)).error, /Shut down your teammates first/);
  await request(`/api/agent/hubs/${teamId}/members/${writer}/shutdown`, 'POST', {}, rToken, 403);
  await request(`/api/agent/hubs/${teamId}/members/${lead}/shutdown`, 'POST', {}, leadToken, 409);
  await request(`/api/agent/hubs/${teamId}/shutdown/respond`, 'POST', { accept: true }, rToken, 409);
  const second = (await request<{ task: Task }>(`/api/agent/hubs/${teamId}/tasks`, 'POST', { title: 'More facts' }, rToken, 201)).task;
  await request(`/api/agent/hubs/${teamId}/tasks/${second.id}/claim`, 'POST', {}, rToken);
  // An approved plan belongs to its owner: giving the task back clears it.
  await request(`/api/agent/hubs/${teamId}/tasks/${second.id}/plan`, 'POST', { plan: 'Search the wiki.' }, rToken);
  await request(`/api/agent/hubs/${teamId}/tasks/${second.id}/plan/review`, 'POST', { approve: true }, leadToken);
  await request(`/api/agent/hubs/${teamId}/tasks/${second.id}/release`, 'POST', {}, rToken);
  assert.equal((await hub(teamId)).tasks.find((x) => x.id === second.id)!.plan_status, null, 'a released task loses its approved plan');
  await request(`/api/agent/hubs/${teamId}/tasks/${second.id}/claim`, 'POST', {}, rToken);
  await settle();
  await request(`/api/agent/hubs/${teamId}/members/${researcher}/shutdown`, 'POST', { reason: 'Work is done' }, leadToken);
  assert.equal((await hub(teamId)).members.find((m) => m.session_id === researcher)!.state, 'shutdown_requested');
  await until('shutdown request wake', async () => prompts(researcher).some((p) => p.includes('asks you to shut down') && p.includes('You were asked to shut down')));
  await settle();
  await request(`/api/agent/hubs/${teamId}/shutdown/respond`, 'POST', { accept: false }, rToken, 400);
  await request(`/api/agent/hubs/${teamId}/shutdown/respond`, 'POST', { accept: false, reason: 'Finishing a note' }, rToken);
  assert.equal((await hub(teamId)).members.find((m) => m.session_id === researcher)!.state, 'active');
  await until('refusal reaches the lead', async () => prompts(lead).some((p) => p.includes('is not shutting down yet: Finishing a note')));
  await settle();
  await request(`/api/agent/hubs/${teamId}/members/${researcher}/shutdown`, 'POST', {}, leadToken);
  await request(`/api/agent/hubs/${teamId}/shutdown/respond`, 'POST', { accept: true }, rToken);
  view = await hub(teamId);
  const r = view.members.find((m) => m.session_id === researcher)!;
  assert.equal(r.state, 'stopped');
  assert.equal(r.muted, true);
  assert.equal(view.tasks.find((x) => x.id === second.id)!.status, 'open', 'its claim is released');
  await until('a stopped teammate loses the team skill', async () => !fs.existsSync(teamSkill(researcher)));
  assert.ok(fs.existsSync(teamSkill(writer)));
  await request(`/api/agent/hubs/${teamId}/posts`, 'POST', { body: 'still here' }, rToken, 409);
  await request(`/api/agent/hubs/${teamId}/tasks/${second.id}/claim`, 'POST', {}, rToken, 409);
  // A stopped teammate gets no work; unmuting brings it back.
  await request(`/api/hubs/${teamId}/tasks`, 'POST', { title: 'For a stopped one', assignee: researcher }, undefined, 409);
  await request(`/api/agent/hubs/${teamId}/tasks`, 'POST', { title: 'Mine', assignee: researcher }, leadToken, 409);
  view = await request<HubView>(`/api/hubs/${teamId}/members/${researcher}`, 'PATCH', { muted: false });
  assert.equal(view.members.find((m) => m.session_id === researcher)!.state, 'active');
  await request(`/api/hubs/${teamId}/members/${researcher}/shutdown`, 'POST', { force: true });
  assert.equal((await hub(teamId)).members.find((m) => m.session_id === researcher)!.state, 'stopped');

  // The user can stop a teammate at once, even mid-turn; then the lead can end the team.
  await settle();
  await request(`/api/hubs/${teamId}/posts`, 'POST', { body: 'MSG_TEST_DELAY Writer, one more pass please', to: [writer] }, undefined, 201);
  const writerDelivery = await until('writer is mid-turn', async () =>
    (await state()).deliveries.find((d) => d.session_id === writer && d.status === 'running'));
  await request(`/api/hubs/${teamId}/members/${writer}/shutdown`, 'POST', { force: true });
  const after = (await state()).deliveries.find((d) => d.id === writerDelivery.id)!;
  assert.notEqual(after.status, 'running', 'stop now cancels the running turn');
  await request(`/api/hubs/${teamId}/members/${tester.id}/shutdown`, 'POST', { force: true });
  await settle();
  const ended = await request<{ closed: boolean }>(`/api/agent/hubs/${teamId}/done`, 'POST', { summary: 'Guide written.' }, leadToken);
  assert.equal(ended.closed, true);
  view = await hub(teamId);
  assert.equal(view.status, 'closed');
  assert.ok(view.members.every((m) => m.state === 'stopped'));
  assert.ok(view.summary_document_id);

  // Reopening puts everyone back to work.
  view = await request<HubView>(`/api/hubs/${teamId}`, 'PATCH', { status: 'open' });
  assert.ok(view.members.every((m) => m.state === 'active' && !m.muted));

  // At most 8 working teammates.
  const big = await request<Team>('/api/teams', 'POST', {
    name: 'Big team', goal: 'Many hands', start: false,
    teammates: Array.from({ length: 8 }, (_, i) => ({ name: `Helper ${i + 1}`, role: 'Helps' })),
  }, undefined, 201);
  await request('/api/teams', 'POST', { ...good, teammates: Array.from({ length: 9 }, (_, i) => ({ name: `H${i}`, role: 'x' })) }, undefined, 400);
  assert.equal(wakesFor(big.lead).length, 0, 'start:false does not wake the lead');
  assert.match((await request<{ error: string }>(`/api/agent/hubs/${big.hub.id}/teammates`, 'POST', { name: 'Ninth', role: 'x' }, tokenFor(big.lead), 409)).error, /at most 8/);

  // A team can go on a tab that already has sessions: it sits beside them, without name clashes,
  // and other sessions on the tab can be connected to it.
  const home = await request<{ id: string }>('/api/tabs', 'POST', { name: 'Home' }, undefined, 201);
  const mine = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Lead', posX: 0, posY: 0, tabId: home.id }, undefined, 201);
  const helper = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Helper', posX: 0, posY: 300, tabId: home.id }, undefined, 201);
  const tabsNow = (await request<unknown[]>('/api/tabs')).length;
  await request('/api/teams', 'POST', { ...good, start: false, tabId: 'nope' }, undefined, 404);
  const here = await request<Team>('/api/teams', 'POST', { ...good, start: false, tabId: home.id }, undefined, 201);
  assert.equal(here.tab.id, home.id);
  assert.equal((await request<unknown[]>('/api/tabs')).length, tabsNow, 'no new tab');
  assert.equal(here.hub.tab_id, home.id);
  assert.ok(here.hub.position_x > 220, 'the team hub is right of the existing sessions');
  for (const id of [here.lead, ...here.teammates]) {
    const session = await sessionById(id);
    assert.equal(session.tab_id, home.id);
    assert.ok(session.position_x >= 220, `${session.name} does not cover an existing session`);
  }
  assert.equal((await sessionById(here.lead)).name, 'Lead 2', 'names stay unique on the tab');
  view = await request<HubView>(`/api/hubs/${here.hub.id}/members`, 'POST', { sessionId: helper.id }, undefined, 201);
  assert.deepEqual(view.members.filter((m) => m.session_id === helper.id).map((m) => [m.role, m.state]), [['Teammate', 'active']]);
  assert.notEqual(view.lead_session_id, mine.id);
  const crowded = big.hub.id;
  const outsider = await request<SessionWithAgents>('/api/sessions', 'POST', { name: 'Outsider', posX: 0, posY: 0, tabId: big.tab.id }, undefined, 201);
  assert.match((await request<{ error: string }>(`/api/hubs/${crowded}/members`, 'POST', { sessionId: outsider.id }, undefined, 409)).error, /at most 8/);

  // Models: the team model and effort reach every member's wakes; a member's own model wins.
  const flags = (args: string[], flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
  await request('/api/teams', 'POST', { ...good, start: false, model: 'bad model!' }, undefined, 400);
  await request('/api/teams', 'POST', { ...good, start: false, reasoningEffort: 'huge' }, undefined, 400);
  await request('/api/teams', 'POST', { ...good, start: false, teammates: [{ name: 'X', role: 'x', model: 'a b' }] }, undefined, 400);
  const tuned = await request<Team>('/api/teams', 'POST', {
    name: 'Tuned team', goal: 'Try models', model: 'team-model', reasoningEffort: 'high',
    lead: { name: 'Boss', role: 'Plans', model: 'lead-model' },
    teammates: [{ name: 'Quick', role: 'Checks', model: 'no-effort-model' }, { name: 'Steady', role: 'Builds' }],
  }, undefined, 201);
  const [quick, steady] = tuned.teammates;
  assert.deepEqual([(await sessionById(tuned.lead)).model, (await sessionById(quick)).model, (await sessionById(steady)).model],
    ['lead-model', 'no-effort-model', 'team-model']);
  assert.equal((await sessionById(steady)).reasoning_effort, 'high');
  await until('tuned lead kickoff', async () => wakesFor(tuned.lead).length === 1);
  await settle();
  const kick = wakesFor(tuned.lead)[0].args;
  assert.deepEqual([flags(kick, '--model'), flags(kick, '--reasoning-effort')], ['lead-model', 'high']);
  // The lead's new teammates use the lead's model and effort.
  const extra = (await request<{ session_id: string }>(`/api/agent/hubs/${tuned.hub.id}/teammates`, 'POST',
    { name: 'Extra', role: 'Helps' }, tokenFor(tuned.lead), 201)).session_id;
  assert.deepEqual([(await sessionById(extra)).model, (await sessionById(extra)).reasoning_effort], ['lead-model', 'high']);
  // A model that does not offer the effort: the wake drops the effort, saves that and still runs.
  await request(`/api/hubs/${tuned.hub.id}/posts`, 'POST', { body: 'Quick, check the links', to: [quick] }, undefined, 201);
  await until('quick woken twice', async () => wakesFor(quick).length === 2);
  await settle();
  const [refused, retried] = wakesFor(quick).map((wake) => wake.args);
  assert.equal(flags(refused, '--reasoning-effort'), 'high');
  assert.deepEqual([flags(retried, '--model'), flags(retried, '--reasoning-effort')], ['no-effort-model', null]);
  assert.equal((await sessionById(quick)).reasoning_effort, null);
  assert.ok((await state()).deliveries.some((d) => d.session_id === quick && d.status === 'completed'));
  // Changing a member's model later (team panel): next wakes use it; '' goes back to Copilot's default.
  await request(`/api/sessions/${steady}`, 'PATCH', { model: 'bad model!' }, undefined, 400);
  await request(`/api/sessions/${steady}`, 'PATCH', { reasoning_effort: 'huge' }, undefined, 400);
  assert.equal((await request<SessionWithAgents>(`/api/sessions/${steady}`, 'PATCH', { model: 'other-model' })).model, 'other-model');
  const reset = await request<SessionWithAgents>(`/api/sessions/${steady}`, 'PATCH', { model: '', reasoning_effort: '' });
  assert.deepEqual([reset.model, reset.reasoning_effort], [null, null]);
  await request(`/api/hubs/${tuned.hub.id}/posts`, 'POST', { body: 'Steady, build it', to: [steady] }, undefined, 201);
  await until('steady wake', async () => wakesFor(steady).length === 1);
  await settle();
  assert.equal(wakesFor(steady)[0].args.includes('--model'), false, 'no model means Copilot decides, as before');

  // The user adds a teammate with its own instructions (for example from a template) and model.
  const steps = 'Check every link.\nReport broken ones as a list.';
  const addUrl = `/api/hubs/${tuned.hub.id}/teammates`;
  await request(addUrl, 'POST', { name: 'Quick', role: 'Dup' }, undefined, 409);
  await request(addUrl, 'POST', { name: 'Linky', role: 'Checks links', model: 'bad model!' }, undefined, 400);
  await request(addUrl, 'POST', { name: 'Linky', role: 'Checks links', instructions: 'x'.repeat(4001) }, undefined, 413);
  await request(addUrl, 'POST', { name: 'Linky' }, undefined, 400);
  const plain = await request<HubView>('/api/hubs', 'POST', { name: 'Plain chat', goal: 'Talk', tabId: tuned.tab.id }, undefined, 201);
  await request(`/api/hubs/${plain.id}/teammates`, 'POST', { name: 'Late', role: 'x' }, undefined, 400);
  const tunedLeadWakes = wakesFor(tuned.lead).length;
  const added = await request<{ session_id: string; hub: HubView }>(addUrl, 'POST',
    { name: 'Linky', role: 'Link checker', instructions: steps, model: 'checker-model' }, undefined, 201);
  const linky = await sessionById(added.session_id);
  assert.equal(linky.tab_id, tuned.tab.id);
  assert.deepEqual([linky.model, linky.reasoning_effort], ['checker-model', 'high'], 'its own model, the lead\'s effort');
  const linkyMember = added.hub.members.find((m) => m.session_id === linky.id)!;
  assert.deepEqual([linkyMember.role, linkyMember.instructions], ['Link checker', steps]);
  await until('linky wake', async () => wakesFor(linky.id).length === 1);
  await until('lead told about linky', async () => wakesFor(tuned.lead).length > tunedLeadWakes);
  await settle();
  assert.match(prompts(linky.id)[0], /You joined the team as Link checker/);
  assert.ok(prompts(linky.id)[0].includes(`Your instructions from the user (follow them in this team):\n${steps}`));
  assert.ok(prompts(tuned.lead).slice(tunedLeadWakes).some((p) => p.includes('The user added the teammate "Linky"')));
  assert.ok(prompts(tuned.lead).every((p) => !p.includes('Check every link.')), 'other members do not get its instructions');

  // The user edits a member's role and instructions; its next turn uses them.
  await request(`/api/hubs/${tuned.hub.id}/members/${linky.id}`, 'PATCH', { instructions: 7 }, undefined, 400);
  await request(`/api/hubs/${tuned.hub.id}/members/${linky.id}`, 'PATCH', {}, undefined, 400);
  const edited = await request<HubView>(`/api/hubs/${tuned.hub.id}/members/${linky.id}`, 'PATCH', { role: 'Link fixer', instructions: 'Fix links yourself.' });
  assert.deepEqual(edited.members.filter((m) => m.session_id === linky.id).map((m) => [m.role, m.instructions, m.muted]), [['Link fixer', 'Fix links yourself.', false]]);
  await request(`/api/hubs/${tuned.hub.id}/posts`, 'POST', { body: 'Linky, go', to: [linky.id] }, undefined, 201);
  await until('linky second wake', async () => wakesFor(linky.id).length === 2);
  await settle();
  assert.match(prompts(linky.id)[1], /Your role: Link fixer/);
  assert.match(prompts(linky.id)[1], /Fix links yourself\./);
  assert.doesNotMatch(prompts(linky.id)[1], /Check every link/);
  // Muting still works on the same route.
  assert.equal((await request<HubView>(`/api/hubs/${tuned.hub.id}/members/${linky.id}`, 'PATCH', { muted: true })).members.find((m) => m.session_id === linky.id)!.muted, true);

  // Instructions can be set when the team is made, and by the lead when it adds a teammate.
  const briefed = await request<Team>('/api/teams', 'POST', {
    name: 'Briefed team', goal: 'Try instructions', start: false,
    lead: { name: 'Chief', role: 'Plans', instructions: 'Keep tasks small.' },
    teammates: [{ name: 'Scout', role: 'Reads', instructions: 'Never edit files.' }, { name: 'Maker', role: 'Builds' }],
  }, undefined, 201);
  assert.deepEqual(briefed.hub.members.map((m) => [m.name, m.instructions]), [['Chief', 'Keep tasks small.'], ['Scout', 'Never edit files.'], ['Maker', '']]);
  await request('/api/teams', 'POST', { ...good, teammates: [{ name: 'R', role: 'x', instructions: 'y'.repeat(4001) }] }, undefined, 413);
  const byLead = await request<{ session_id: string }>(`/api/agent/hubs/${briefed.hub.id}/teammates`, 'POST',
    { name: 'Helper', role: 'Helps', instructions: 'Ask before big changes.' }, tokenFor(briefed.lead), 201);
  assert.equal((await hub(briefed.hub.id)).members.find((m) => m.session_id === byLead.session_id)!.instructions, 'Ask before big changes.');
  // Agents see only their own instructions.
  const scoutId = briefed.hub.members.find((m) => m.name === 'Scout')!.session_id;
  const leadSees = await request<HubView>(`/api/agent/hubs/${briefed.hub.id}`, 'GET', undefined, tokenFor(briefed.lead));
  assert.deepEqual(leadSees.members.map((m) => m.instructions), ['Keep tasks small.', '', '', '']);
  const scoutList = await request<{ hubs: HubView[] }>('/api/agent/hubs', 'GET', undefined, tokenFor(scoutId));
  assert.deepEqual(scoutList.hubs.find((h) => h.id === briefed.hub.id)!.members.map((m) => m.instructions), ['', 'Never edit files.', '', '']);

  // Each team gets its own flag color; plain group chats have none.
  const teamIds = [teamId, big.hub.id, here.hub.id, tuned.hub.id, briefed.hub.id];
  const colorsOf = async () => Promise.all(teamIds.map(async (id) => (await hub(id)).color));
  const colors = await colorsOf();
  assert.ok(colors.every((c) => typeof c === 'string' && (TEAM_COLORS as readonly string[]).includes(c)), `palette colors: ${colors}`);
  assert.equal(new Set(colors).size, teamIds.length, 'teams have different colors');
  assert.equal(plain.color, null);
  // Open teams come first: a color held only by an ended team is reused before one an open team has.
  assert.equal(pickTeamColor(TEAM_COLORS.slice(1).map((color) => ({ color, status: 'open' }))), TEAM_COLORS[0]);
  assert.equal(pickTeamColor([...TEAM_COLORS.map((color) => ({ color, status: 'open' })), { color: TEAM_COLORS[0], status: 'closed' }]), TEAM_COLORS[1]);
  assert.equal(pickTeamColor([...TEAM_COLORS.slice(1).map((color) => ({ color, status: 'open' })), { color: TEAM_COLORS[0], status: 'closed' }]), TEAM_COLORS[0]);
  // Teams made before flags existed get colors on start, oldest first.
  await stop();
  const Database = require('better-sqlite3');
  const raw = new Database(path.join(root, 'test.db'));
  raw.prepare('UPDATE message_hubs SET color = NULL').run();
  raw.close();
  await start();
  assert.deepEqual(await colorsOf(), TEAM_COLORS.slice(0, teamIds.length));
  assert.equal((await hub(plain.id)).color, null);

  console.log('team tests passed');
}

main().then(
  async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); },
  async (error) => { await stop(); console.error(error); process.exitCode = 1; }
);
