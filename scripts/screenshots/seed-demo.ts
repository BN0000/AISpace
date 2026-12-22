import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const Database = require('better-sqlite3') as typeof import('better-sqlite3');

interface HarnessPaths {
  runtimeDir: string;
  dbPath: string;
  copilotStorePath: string;
  copilotAppPath: string;
  flowDir: string;
  sessionStateDir: string;
  workspacesDir: string;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function harnessPaths(): HarnessPaths {
  const runtimeDir = path.resolve(repoRoot, argValue('--runtime-dir') ?? '.screenshot-harness');
  if (!runtimeDir.startsWith(repoRoot + path.sep)) {
    throw new Error(`Refusing to write outside the repository: ${runtimeDir}`);
  }
  return {
    runtimeDir,
    dbPath: path.join(runtimeDir, 'ai-space-demo.db'),
    copilotStorePath: path.join(runtimeDir, 'copilot-store-demo.db'),
    copilotAppPath: path.join(runtimeDir, 'copilot-app-demo.db'),
    flowDir: path.join(runtimeDir, 'flows'),
    sessionStateDir: path.join(runtimeDir, 'session-state'),
    workspacesDir: path.join(runtimeDir, 'workspaces'),
  };
}

const paths = harnessPaths();
fs.rmSync(paths.runtimeDir, { recursive: true, force: true });
for (const dir of [paths.runtimeDir, paths.flowDir, paths.sessionStateDir, paths.workspacesDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

process.env.CLI_MANAGER_DB_PATH = paths.dbPath;
process.env.CLI_MANAGER_FLOW_DIR = paths.flowDir;
process.env.CLI_MANAGER_SESSION_STATE_DIR = paths.sessionStateDir;
process.env.CLI_MANAGER_WORKSPACES_DIR = paths.workspacesDir;
process.env.COPILOT_SESSION_STORE_PATH = paths.copilotStorePath;
process.env.COPILOT_APP_DB_PATH = paths.copilotAppPath;

async function main() {
const { getDb } = await import('../../server/src/db/db');
const db = getDb();

const now = new Date('2026-09-13T14:00:00.000Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
const json = (value: unknown) => JSON.stringify(value);

const general = db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as { id: string };
db.prepare(`UPDATE tabs SET name = ?, context = ?, position = 0, agent_pool_mode = 'selected' WHERE id = ?`).run(
  'AI Space demo',
  'Launch-readiness project seeded by scripts/screenshots/seed-demo.ts. This tab is safe demo data only.',
  general.id,
);
const tabs = [
  { id: general.id, name: 'AI Space demo', position: 0, is_general: 1, context: 'Launch-readiness demo workspace.', mode: 'selected' },
  { id: 'tab-readme', name: 'README feature tour', position: 1, is_general: 0, context: 'Planned README screenshot pass with every feature visible.', mode: 'all' },
  { id: 'tab-ops', name: 'Ops drill', position: 2, is_general: 0, context: 'Incident-response drill with isolated agent boundaries.', mode: 'selected' },
];
for (const tab of tabs.slice(1)) {
  db.prepare(`INSERT INTO tabs (id, name, position, is_general, context, agent_pool_mode) VALUES (?, ?, ?, ?, ?, ?)`).run(
    tab.id, tab.name, tab.position, tab.is_general, tab.context, tab.mode,
  );
}

for (const agent of [
  ['agent-product', 'Product Storyteller', 'Turns implementation details into product narratives', '#ec4899', 'Product strategist', 'User-facing value and screenshots', 'Narrative, concise'],
  ['agent-security-review', 'Security Reviewer', 'Checks local-only safety and auth boundaries', '#f43f5e', 'Security specialist', 'Local security and process isolation', 'Skeptical and evidence driven'],
  ['agent-release', 'Release Captain', 'Coordinates launch and README readiness', '#22c55e', 'Release lead', 'Readiness, owners, and follow-up', 'Pragmatic coordinator'],
]) {
  db.prepare(`INSERT INTO agents (id, name, description, color, persona, focus, style) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(...agent);
}
db.prepare(`INSERT INTO agents (id, name, description, color, persona, focus, style, is_merged, source_agent_ids)
  VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(
  'agent-launch-squad', 'Launch Squad', 'Merged Coder + Product Storyteller agent', '#a855f7',
  'Merged launch assistant', 'Ship polished docs and UI examples', 'Balances implementation and messaging',
  json(['agent-coder', 'agent-product']),
);

const tabAgents = [
  [general.id, 'agent-coder'], [general.id, 'agent-researcher'], [general.id, 'agent-reviewer'], [general.id, 'agent-product'], [general.id, 'agent-launch-squad'],
  ['tab-ops', 'agent-debugger'], ['tab-ops', 'agent-devops'], ['tab-ops', 'agent-security-review'],
];
for (const [tabId, agentId] of tabAgents) db.prepare('INSERT OR IGNORE INTO tab_agents (tab_id, agent_id) VALUES (?, ?)').run(tabId, agentId);

const skills = [
  ['skill-visual-qa', 'visual-qa', 'Validate screenshots for genuine UI state', 'Check viewport, key features, blankness, and cropping before publishing.'],
  ['skill-release-notes', 'release-notes', 'Draft crisp release summaries', 'Convert implementation details into user-facing bullets.'],
  ['skill-security-boundary', 'local-security-boundary', 'Keep demo runs isolated from production', 'Verify high ports, isolated DB paths, and no Terminal/copilot processes.'],
];
for (const skill of skills) db.prepare('INSERT INTO skills (id, name, description, content) VALUES (?, ?, ?, ?)').run(...skill);
for (const [tabId, skillId] of [[general.id, 'skill-visual-qa'], [general.id, 'skill-release-notes'], ['tab-ops', 'skill-security-boundary']]) {
  db.prepare('INSERT INTO tab_skills (tab_id, skill_id) VALUES (?, ?)').run(tabId, skillId);
}

const repos = [
  ['repo-ai-space', 'ai-space', '/demo/repos/ai-space', 'github', 'https://github.com/example/ai-space.git', 'Primary app repository used for README screenshots.'],
  ['repo-plugin', 'copilot-plugin', '/demo/repos/copilot-plugin', 'github', 'https://github.com/example/copilot-plugin.git', 'Canvas extension and plugin packaging.'],
  ['repo-observability', 'monitoring-playbooks', '/demo/repos/monitoring-playbooks', 'ado', 'https://dev.azure.com/example/AI Space/_git/monitoring-playbooks', 'Runbooks and incident playbooks.'],
];
for (const repo of repos) db.prepare('INSERT INTO repos (id, name, repo_path, source, remote_url, base_context) VALUES (?, ?, ?, ?, ?, ?)').run(...repo);
for (const [tabId, repoId] of [[general.id, 'repo-ai-space'], [general.id, 'repo-plugin'], ['tab-ops', 'repo-observability']]) {
  db.prepare('INSERT INTO tab_repos (tab_id, repo_id) VALUES (?, ?)').run(tabId, repoId);
}

const containers = [
  ['container-launch', 'Launch Context', 'context', '', '#6366f1', general.id, 60, 110, 760, 430],
  ['container-boundary', 'Customer Data Boundary', 'boundary', '', '#ef4444', general.id, 830, 120, 500, 330],
  ['container-skills', 'Reusable Skills', 'skills', '', '#f59e0b', general.id, 60, 650, 560, 280],
  ['container-agent-pool', 'Agent Pool', 'agent_pool', '', '#06b6d4', general.id, 680, 650, 620, 280],
  ['container-custom', 'Executive Review Lane', 'custom', 'Only share polished conclusions and launch risks with this lane.', '#ffffff', general.id, 1350, 250, 430, 280],
  ['container-ops', 'Incident War Room', 'context', '', '#10b981', 'tab-ops', 80, 120, 540, 300],
];
for (const c of containers) {
  db.prepare(`INSERT INTO containers (id, name, kind, custom_definition, color, tab_id, position_x, position_y, width, height)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...c);
}

const copilotIds = {
  intake: '11111111-1111-4111-8111-111111111111',
  ui: '22222222-2222-4222-8222-222222222222',
  data: '33333333-3333-4333-8333-333333333333',
  review: '44444444-4444-4444-8444-444444444444',
  screenshot: '55555555-5555-4555-8555-555555555555',
  ops: '66666666-6666-4666-8666-666666666666',
  child: '77777777-7777-4777-8777-777777777777',
};
const sessions = [
  ['session-intake', 'README screenshot intake', 'running', copilotIds.intake, 'container-launch', general.id, 110, 190, at(-95), at(-2)],
  ['session-ui', 'UI polish', 'waiting', copilotIds.ui, 'container-launch', general.id, 520, 190, at(-88), at(-5)],
  ['session-data', 'Demo data seeding', 'idle', copilotIds.data, 'container-launch', general.id, 340, 390, at(-72), at(-4)],
  ['session-review', 'Security boundary review', 'idle', copilotIds.review, 'container-boundary', general.id, 910, 240, at(-60), at(-12)],
  ['session-skills', 'Skill playbook curation', 'idle', null, 'container-skills', general.id, 130, 735, at(-52), at(-9)],
  ['session-shot', 'Screenshot capture', 'running', copilotIds.screenshot, 'container-agent-pool', general.id, 850, 740, at(-45), at(-1)],
  ['session-exec', 'Executive launch review', 'waiting', null, 'container-custom', general.id, 1390, 350, at(-35), at(-8)],
  ['session-ops', 'Port isolation drill', 'idle', copilotIds.ops, 'container-ops', 'tab-ops', 180, 200, at(-30), at(-10)],
  ['session-readme', 'README feature map', 'idle', null, null, 'tab-readme', 180, 160, at(-25), at(-11)],
];
for (const s of sessions) {
  db.prepare(`INSERT INTO sessions (id, name, status, shell, copilot_session_id, container_id, tab_id, position_x, position_y, created_at, updated_at, token)
    VALUES (?, ?, ?, '/bin/zsh', ?, ?, ?, ?, ?, ?, ?, ?)`).run(...s, `demo-token-${s[0]}`);
}

const sessionAgents = [
  ['session-intake', 'agent-planner', 'primary', 'running'], ['session-intake', 'agent-researcher', 'sub', 'idle'],
  ['session-ui', 'agent-coder', 'primary', 'waiting'], ['session-data', 'agent-coder', 'primary', 'idle'],
  ['session-review', 'agent-security-review', 'primary', 'idle'], ['session-shot', 'agent-launch-squad', 'primary', 'running'],
  ['session-skills', 'agent-product', 'primary', 'idle'],
  ['session-exec', 'agent-product', 'primary', 'waiting'], ['session-ops', 'agent-devops', 'primary', 'idle'],
  ['session-readme', 'agent-product', 'primary', 'idle'],
];
for (const row of sessionAgents) db.prepare('INSERT INTO session_agents (session_id, agent_id, role, status) VALUES (?, ?, ?, ?)').run(...row);
for (const row of [['session-intake', 'task'], ['session-intake', 'explore'], ['session-shot', 'code-review'], ['session-review', 'security-review']]) {
  db.prepare('INSERT INTO allowed_subagents (session_id, agent_type) VALUES (?, ?)').run(...row);
}

for (const link of [
  ['link-history', 'session-intake', 'session-ui', 'full_history', '', '', copilotIds.intake],
  ['link-summary', 'session-ui', 'session-data', 'summary', '', '', copilotIds.ui],
  ['link-boundary', 'session-data', 'session-review', 'boundary', '', '', copilotIds.data],
  ['link-worktree', 'session-data', 'session-shot', 'worktree', '', '', copilotIds.data],
  ['link-custom', 'session-intake', 'session-exec', 'custom', 'Launch brief', 'Share launch goals, evidence, and open risks only.', copilotIds.intake],
]) {
  db.prepare(`INSERT INTO context_links (id, source_session_id, target_session_id, link_type, custom_name, custom_definition, source_copilot_session_id, max_turn_index)
    VALUES (?, ?, ?, ?, ?, ?, ?, 2)`).run(...link);
}

for (const def of [
  ['custom-rel-launch', 'relationship', 'Launch brief', 'Share launch goals, evidence, and open risks only.'],
  ['custom-container-exec', 'container', 'Executive Review Lane', 'Only polished conclusions and launch risks may enter this lane.'],
]) db.prepare('INSERT INTO custom_definitions (id, kind, name, definition) VALUES (?, ?, ?, ?)').run(...def);

for (const mem of [
  ['mem-goal', 'container-launch', 'readme_goal', 'Capture one genuine screenshot per product feature using a repeatable headless harness.', 'session-intake'],
  ['mem-safety', 'container-launch', 'safety_constraints', 'Never bind to 3001; use isolated SQLite, flow, state, and workspace directories.', 'session-review'],
  ['mem-shot', 'container-agent-pool', 'latest_capture', 'Full canvas, Launch Context container, and Agent Flow panel captured at 1600x1000 @2x.', 'session-shot'],
  ['mem-ops', 'container-ops', 'port_check', 'Harness runs on a free high port and leaves live production untouched.', 'session-ops'],
]) db.prepare('INSERT INTO shared_memory (id, container_id, key, value, author_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...mem, at(-3), at(-3));

for (const ev of [
  ['act-1', 'session-intake', 'status', 'Session resumed', 'Loaded launch goals and safety constraints', 'running', at(-20)],
  ['act-2', 'session-ui', 'context_link', 'History attached', 'Receiving intake context through a full-history relationship', 'active', at(-18)],
  ['act-3', 'session-shot', 'process', 'Headless capture queued', 'Chrome DevTools capture plan is ready', 'started', at(-12)],
  ['act-4', 'session-review', 'status', 'Boundary checked', 'Confirmed isolated container blocks inherited history', 'completed', at(-8)],
]) db.prepare('INSERT INTO session_activity_events (id, session_id, kind, title, detail, state, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...ev);

const flowId = 'flow-readme-screenshots';
const flowRunId = 'run-readme-screenshots-001';
db.prepare('INSERT INTO agent_flows (id, tab_id, name, goal, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
  flowId, general.id, 'README screenshot factory', 'Capture verified UI screenshots for README feature sections.', 'completed', at(-40), at(-1),
);
const flowNodes = [
  ['flow-node-intake', flowId, 'session-intake', 'Intake', 'intake', 'Summarize product features and required states.', 0, 1, at(-39)],
  ['flow-node-seed', flowId, 'session-data', 'Seed demo state', 'worker', 'Populate isolated SQLite and session-state artifacts.', 0, 1, at(-38)],
  ['flow-node-capture', flowId, 'session-shot', 'Capture screenshots', 'qa', 'Drive Chrome headlessly and validate PNGs.', 0, 1, at(-37)],
  ['flow-node-review', flowId, 'session-review', 'Review safety', 'reviewer', 'Confirm no production DB, Terminal, or copilot process is touched.', 1, 0, at(-36)],
];
for (const n of flowNodes) db.prepare(`INSERT INTO agent_flow_nodes (id, flow_id, session_id, name, role, instructions, approval_required, max_retries, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...n);
for (const edge of [
  ['flow-edge-1', flowId, 'flow-node-intake', 'flow-node-seed', 'success', at(-35)],
  ['flow-edge-2', flowId, 'flow-node-seed', 'flow-node-capture', 'success', at(-34)],
  ['flow-edge-3', flowId, 'flow-node-capture', 'flow-node-review', 'success', at(-33)],
  ['flow-edge-4', flowId, 'flow-node-review', 'flow-node-capture', 'reject', at(-32)],
]) db.prepare('INSERT INTO agent_flow_edges (id, flow_id, source_node_id, target_node_id, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(...edge);
db.prepare(`INSERT INTO agent_flow_runs (id, flow_id, flow_name, tab_id, tab_name, goal, status, started_at, completed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(flowRunId, flowId, 'README screenshot factory', general.id, 'AI Space demo', 'Produce README-ready screenshots from seeded demo state.', 'completed', at(-28), at(-3));
for (const [index, n] of flowNodes.entries()) {
  const outputPath = path.join(paths.flowDir, flowRunId, `${n[0]}-output.txt`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${n[3]} completed\n- Verified inputs\n- Produced durable screenshot evidence\n`, 'utf8');
  db.prepare(`INSERT INTO agent_flow_node_runs (run_id, node_id, node_name, node_role, node_position, session_id, session_name, session_status_snapshot, status, attempt, output_path, started_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', 1, ?, ?, ?)`).run(
      flowRunId, n[0], n[3], n[4], index, n[2], sessions.find((s) => s[0] === n[2])?.[1] ?? n[3], 'idle', outputPath, at(-28 + index * 4), at(-26 + index * 4),
    );
  db.prepare('INSERT INTO agent_flow_artifacts (id, run_id, node_id, attempt, kind, path, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run(
    `artifact-${n[0]}`, flowRunId, n[0], 'output', outputPath, at(-26 + index * 4),
  );
}
for (const log of [
  [flowRunId, null, 0, 'system', 'Flow run started with 4 nodes', at(-28)],
  [flowRunId, 'flow-node-intake', 1, 'stdout', 'Mapped README feature list to screenshot targets', at(-26)],
  [flowRunId, 'flow-node-seed', 1, 'stdout', 'Seeded tabs, containers, context links, memory, skills, agents, repos, and timelines', at(-22)],
  [flowRunId, 'flow-node-capture', 1, 'stdout', 'Captured full canvas and element clips through Chrome DevTools Protocol', at(-16)],
  [flowRunId, 'flow-node-review', 1, 'system', 'Safety review passed: isolated DB and no child copilot processes', at(-8)],
  [flowRunId, null, 0, 'system', 'Flow run completed', at(-3)],
]) db.prepare('INSERT INTO agent_flow_logs (run_id, node_id, attempt, stream, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(...log);

const approvalFlowId = 'flow-human-approval';
const approvalRunId = 'run-human-approval-001';
db.prepare('INSERT INTO agent_flows (id, tab_id, name, goal, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
  approvalFlowId, general.id, 'Human-gated release', 'Demonstrate a reviewer approval gate before launch capture continues.', 'running', at(-24), at(-2),
);
for (const n of [
  ['approval-node-ui', approvalFlowId, 'session-ui', 'UI readiness gate', 'reviewer', 'Wait for a human to approve the UI before continuing.', 1, 1, at(-23)],
  ['approval-node-shot', approvalFlowId, 'session-shot', 'Capture approved screen', 'qa', 'Capture screenshots after the approval is granted.', 0, 1, at(-22)],
]) db.prepare(`INSERT INTO agent_flow_nodes (id, flow_id, session_id, name, role, instructions, approval_required, max_retries, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...n);
db.prepare('INSERT INTO agent_flow_edges (id, flow_id, source_node_id, target_node_id, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
  'approval-edge-success', approvalFlowId, 'approval-node-ui', 'approval-node-shot', 'success', at(-21),
);
db.prepare(`INSERT INTO agent_flow_runs (id, flow_id, flow_name, tab_id, tab_name, goal, status, started_at, completed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    approvalRunId, approvalFlowId, 'Human-gated release', general.id, 'AI Space demo',
    'Approve the final README hero shot before publishing.', 'running', at(-20), null,
  );
db.prepare(`INSERT INTO agent_flow_node_runs (run_id, node_id, node_name, node_role, node_position, session_id, session_name, session_status_snapshot, status, attempt, started_at, completed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    approvalRunId, 'approval-node-ui', 'UI readiness gate', 'reviewer', 0, 'session-ui', 'UI polish', 'waiting', 'waiting_approval', 1, at(-18), null,
  );
db.prepare(`INSERT INTO agent_flow_node_runs (run_id, node_id, node_name, node_role, node_position, session_id, session_name, session_status_snapshot, status, attempt, started_at, completed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    approvalRunId, 'approval-node-shot', 'Capture approved screen', 'qa', 1, 'session-shot', 'Screenshot capture', 'running', 'pending', 0, null, null,
  );
for (const log of [
  [approvalRunId, null, 0, 'system', 'Flow is waiting for a human approval before scheduling QA.', at(-20)],
  [approvalRunId, 'approval-node-ui', 1, 'stdout', 'Rendered UI readiness summary and requested approval.', at(-18)],
]) db.prepare('INSERT INTO agent_flow_logs (run_id, node_id, attempt, stream, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(...log);

const pausedFlowId = 'flow-paused-triage';
const pausedRunId = 'run-paused-triage-001';
db.prepare('INSERT INTO agent_flows (id, tab_id, name, goal, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
  pausedFlowId, general.id, 'Paused incident triage', 'Show flow pause/resume controls without launching real agents.', 'paused', at(-19), at(-1),
);
db.prepare(`INSERT INTO agent_flow_nodes (id, flow_id, session_id, name, role, instructions, approval_required, max_retries, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'paused-node-review', pausedFlowId, 'session-review', 'Review incident notes', 'reviewer', 'Hold scheduling until the operator resumes the flow.', 0, 2, at(-18),
  );
db.prepare(`INSERT INTO agent_flow_runs (id, flow_id, flow_name, tab_id, tab_name, goal, status, started_at, completed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    pausedRunId, pausedFlowId, 'Paused incident triage', general.id, 'AI Space demo',
    'Pause the incident triage after the first reviewer step.', 'paused', at(-17), null,
  );
db.prepare(`INSERT INTO agent_flow_node_runs (run_id, node_id, node_name, node_role, node_position, session_id, session_name, session_status_snapshot, status, attempt, started_at, completed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    pausedRunId, 'paused-node-review', 'Review incident notes', 'reviewer', 0, 'session-review', 'Security boundary review', 'idle', 'running', 1, at(-16), null,
  );
for (const log of [
  [pausedRunId, null, 0, 'system', 'Scheduling paused by operator; running work remains visible.', at(-17)],
  [pausedRunId, 'paused-node-review', 1, 'stdout', 'Reviewer is holding at the isolation checkpoint.', at(-16)],
]) db.prepare('INSERT INTO agent_flow_logs (run_id, node_id, attempt, stream, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(...log);

const store = new Database(paths.copilotStorePath);
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, summary TEXT, cwd TEXT, repository TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE turns (session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, user_message TEXT, assistant_response TEXT, timestamp TEXT, PRIMARY KEY(session_id, turn_index));
  CREATE TABLE checkpoints (session_id TEXT NOT NULL, checkpoint_number INTEGER NOT NULL, overview TEXT, work_done TEXT, created_at TEXT, PRIMARY KEY(session_id, checkpoint_number));
`);
const insertCopilotSession = store.prepare('INSERT INTO sessions (id, summary, cwd, repository, branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
const insertTurn = store.prepare('INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES (?, ?, ?, ?, ?)');
const insertCheckpoint = store.prepare('INSERT INTO checkpoints (session_id, checkpoint_number, overview, work_done, created_at) VALUES (?, 1, ?, ?, ?)');
for (const [key, id] of Object.entries(copilotIds)) {
  insertCopilotSession.run(id, `${key} demo conversation`, path.join(paths.workspacesDir, key), 'example/ai-space', key === 'ops' ? 'ops/isolation-drill' : 'demo/readme-screenshots', at(-100), at(-1));
  insertCheckpoint.run(id, `${key} completed a realistic demo milestone.`, 'Captured context, decisions, and validation evidence for the screenshot harness.', at(-6));
  for (let i = 0; i < 4; i++) {
    insertTurn.run(id, i, `Please handle ${key} task step ${i + 1}.`, `Completed ${key} step ${i + 1} with evidence and next action.`, at(-90 + i * 8));
  }
}
store.close();

function eventLine(id: string, type: string, timestamp: string, data: Record<string, unknown> = {}) {
  return json({ id, type, timestamp, data }) + '\n';
}
for (const [key, id] of Object.entries(copilotIds)) {
  const dir = path.join(paths.sessionStateDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    eventLine(`${key}-user-1`, 'user.message', at(-50), { sessionId: id, messageId: `${key}-m1`, content: `Start ${key} demo work.` }),
    eventLine(`${key}-turn-start`, 'assistant.turn_start', at(-49), { sessionId: id, turnId: `${key}-t1` }),
    eventLine(`${key}-assistant-1`, 'assistant.message', at(-48), { sessionId: id, turnId: `${key}-t1`, messageId: `${key}-a1`, content: `Working on ${key}: gathered context, made changes, and verified outputs.` }),
  ];
  if (key === 'intake') {
    lines.push(
      eventLine('intake-task-start', 'tool.execution_start', at(-47), {
        sessionId: id, toolCallId: 'task-visual-qa', toolName: 'task',
        arguments: { name: 'visual qa child', description: 'Validate screenshots', agent_type: 'task', mode: 'background' },
      }),
      eventLine('intake-task-complete', 'tool.execution_complete', at(-42), {
        sessionId: id, toolCallId: 'task-visual-qa', toolName: 'task', success: true,
        result: { status: 'completed', content: 'Visual QA child verified non-blank screenshots.', childSessionId: copilotIds.child },
      }),
      eventLine('intake-subagent-started', 'subagent.started', at(-46), {
        toolCallId: 'task-nested-review', sessionId: copilotIds.child, parentSessionId: id,
        agentDisplayName: 'Nested safety reviewer', agentType: 'code-review', childSessionId: copilotIds.child,
      }),
      eventLine('intake-subagent-completed', 'subagent.completed', at(-41), {
        toolCallId: 'task-nested-review', sessionId: copilotIds.child, parentSessionId: id,
        agentDisplayName: 'Nested safety reviewer', agentType: 'code-review', result: { content: 'No unsafe process launches found.' },
      }),
    );
  }
  lines.push(eventLine(`${key}-turn-end`, 'assistant.turn_end', at(-40), { sessionId: id, turnId: `${key}-t1` }));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), lines.join(''), 'utf8');
  fs.writeFileSync(path.join(dir, 'session.db'), '', 'utf8');
}

const templateSnapshot = {
  version: 2,
  agent_pool_mode: 'selected',
  context: 'Reusable feature-tour project template.',
  agent_ids: ['agent-coder', 'agent-product', 'agent-reviewer'],
  skill_ids: ['skill-visual-qa'],
  repo_ids: ['repo-ai-space'],
  containers: [{ key: 'context', name: 'Feature Context', kind: 'context', custom_definition: '', color: '#6366f1', position_x: 80, position_y: 120, width: 520, height: 300 }],
  sessions: [{ key: 'capture', name: 'Capture feature screenshot', shell: '/bin/zsh', position_x: 180, position_y: 180, container_key: 'context', agents: [{ agent_id: 'agent-coder', role: 'primary' }], allowed_subagents: ['task'] }],
  links: [],
  flows: [{ key: 'flow', name: 'Feature screenshot flow', goal: 'Seed, capture, verify.', nodes: [{ key: 'capture', session_key: 'capture', name: 'Capture', role: 'qa', instructions: 'Capture a real UI screenshot.', approval_required: 0, max_retries: 1 }], edges: [] }],
};
db.prepare('INSERT INTO project_templates (id, name, source_tab_name, snapshot_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
  'template-feature-tour', 'Feature tour screenshot project', 'AI Space demo', json(templateSnapshot), at(-15), at(-15),
);

db.close();

const manifest = {
  generatedAt: new Date().toISOString(),
  paths,
  serverPort: 4310,
  screenshotsDir: path.join(repoRoot, '.screenshot-harness/screenshots'),
};
fs.writeFileSync(path.join(paths.runtimeDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log(`Seeded AI Space screenshot demo database at ${paths.dbPath}`);
console.log(`Runtime manifest: ${path.join(paths.runtimeDir, 'manifest.json')}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
