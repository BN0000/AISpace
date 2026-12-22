import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const root = path.join(
  process.cwd(),
  `.test-data-agent-flow-history-migration-${process.pid}`
);
const flowRoot = path.join(root, 'flows');
const dbPath = path.join(root, 'legacy.db');
fs.mkdirSync(flowRoot, { recursive: true });

const outputPath = path.join(flowRoot, 'legacy-run', 'legacy-node', 'attempt-1', 'output.md');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, 'legacy output');

const legacy = new Database(dbPath);
legacy.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE tabs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    is_general INTEGER NOT NULL DEFAULT 0,
    context TEXT,
    copilot_project_id TEXT,
    copilot_project_path TEXT,
    agent_pool_mode TEXT NOT NULL DEFAULT 'selected',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    shell TEXT NOT NULL DEFAULT '/bin/zsh',
    copilot_session_id TEXT,
    copilot_workspace_id TEXT,
    copilot_app_managed INTEGER NOT NULL DEFAULT 0,
    terminal_window_id INTEGER,
    token TEXT,
    position_x REAL NOT NULL DEFAULT 100,
    position_y REAL NOT NULL DEFAULT 100,
    tab_id TEXT REFERENCES tabs(id),
    container_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE agent_flows (
    id TEXT PRIMARY KEY,
    tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    goal TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE agent_flow_nodes (
    id TEXT PRIMARY KEY,
    flow_id TEXT NOT NULL REFERENCES agent_flows(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'worker',
    instructions TEXT NOT NULL DEFAULT '',
    approval_required INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(flow_id, session_id)
  );
  CREATE TABLE agent_flow_runs (
    id TEXT PRIMARY KEY,
    flow_id TEXT NOT NULL REFERENCES agent_flows(id) ON DELETE CASCADE,
    goal TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    logs_truncated INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE agent_flow_node_runs (
    run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES agent_flow_nodes(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    attempt INTEGER NOT NULL DEFAULT 0,
    input_path TEXT,
    output_path TEXT,
    error TEXT,
    started_at TEXT,
    completed_at TEXT,
    PRIMARY KEY(run_id, node_id)
  );
  CREATE TABLE agent_flow_approvals (
    run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES agent_flow_nodes(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL,
    decision TEXT NOT NULL,
    decided_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY(run_id, node_id, attempt)
  );
  CREATE TABLE agent_flow_artifacts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES agent_flow_nodes(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE agent_flow_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
    node_id TEXT REFERENCES agent_flow_nodes(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL DEFAULT 0,
    stream TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  INSERT INTO tabs (id, name, position) VALUES ('legacy-tab', 'Legacy project', 1);
  INSERT INTO sessions (id, name, tab_id, token)
    VALUES ('legacy-session', 'Legacy session', 'legacy-tab', 'legacy-token');
  INSERT INTO agent_flows (id, tab_id, name, goal, status)
    VALUES ('legacy-flow', 'legacy-tab', 'Legacy flow', 'Preserve this', 'completed');
  INSERT INTO agent_flow_nodes
    (id, flow_id, session_id, name, role, instructions, approval_required, max_retries)
    VALUES ('legacy-node', 'legacy-flow', 'legacy-session', 'Legacy reviewer',
      'reviewer', 'Review it', 1, 2);
  INSERT INTO agent_flow_runs
    (id, flow_id, goal, status, started_at, completed_at)
    VALUES ('legacy-run', 'legacy-flow', 'Historical goal', 'completed',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  INSERT INTO agent_flow_node_runs
    (run_id, node_id, status, attempt, output_path, started_at, completed_at)
    VALUES ('legacy-run', 'legacy-node', 'completed', 1, '${outputPath.replaceAll("'", "''")}',
      '2026-01-01T00:00:05.000Z', '2026-01-01T00:00:55.000Z');
  INSERT INTO agent_flow_approvals (run_id, node_id, attempt, decision)
    VALUES ('legacy-run', 'legacy-node', 1, 'approved');
  INSERT INTO agent_flow_artifacts (id, run_id, node_id, attempt, kind, path)
    VALUES ('legacy-artifact', 'legacy-run', 'legacy-node', 1, 'output',
      '${outputPath.replaceAll("'", "''")}');
  INSERT INTO agent_flow_logs
    (run_id, node_id, attempt, stream, message, created_at)
    VALUES ('legacy-run', 'legacy-node', 1, 'stdout', 'legacy log',
      '2026-01-01T00:00:30.000Z');
`);
legacy.close();

process.env.CLI_MANAGER_DB_PATH = dbPath;
process.env.CLI_MANAGER_FLOW_DIR = flowRoot;
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');

const { getDb } = require('../src/db/db');
const { getFlowRunDetail, listFlowRuns } = require('../src/automation/agent-flows');
const db = getDb();

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

try {
  const run = db.prepare(
    `SELECT flow_name, tab_id, tab_name FROM agent_flow_runs WHERE id = 'legacy-run'`
  ).get() as { flow_name: string; tab_id: string; tab_name: string };
  const step = db.prepare(
    `SELECT node_name, node_role, node_position, session_id, session_name,
            session_status_snapshot
     FROM agent_flow_node_runs WHERE run_id = 'legacy-run'`
  ).get() as Record<string, unknown>;
  check(
    'migration backfills immutable flow and project snapshots',
    run.flow_name === 'Legacy flow'
      && run.tab_id === 'legacy-tab'
      && run.tab_name === 'Legacy project',
    JSON.stringify(run)
  );
  check(
    'migration backfills immutable node and session snapshots',
    step.node_name === 'Legacy reviewer'
      && step.node_role === 'reviewer'
      && step.node_position === 0
      && step.session_id === 'legacy-session'
      && step.session_name === 'Legacy session'
      && step.session_status_snapshot === 'idle',
    JSON.stringify(step)
  );

  db.prepare("DELETE FROM agent_flow_nodes WHERE id = 'legacy-node'").run();
  db.prepare("DELETE FROM sessions WHERE id = 'legacy-session'").run();
  db.prepare("DELETE FROM agent_flows WHERE id = 'legacy-flow'").run();

  const detail = getFlowRunDetail('legacy-flow', 'legacy-run');
  check(
    'migrated history remains queryable after all live topology is deleted',
    listFlowRuns('legacy-flow').length === 1
      && detail?.flow_name === 'Legacy flow'
      && detail.tab_name === 'Legacy project'
      && detail.node_runs[0]?.node_name === 'Legacy reviewer'
      && detail.node_runs[0].session_name === 'Legacy session'
      && detail.node_runs[0].output?.text === 'legacy output'
      && detail.logs.some((entry: any) => entry.message === 'legacy log')
  );
  check(
    'migration preserves approval, artifact, and log metadata without node foreign keys',
    (db.prepare("SELECT COUNT(*) AS count FROM agent_flow_approvals").get() as any).count === 1
      && (db.prepare("SELECT COUNT(*) AS count FROM agent_flow_artifacts").get() as any).count === 1
      && (db.prepare("SELECT COUNT(*) AS count FROM agent_flow_logs").get() as any).count === 1
  );
  check(
    'topology-only deletion retains physical output until explicit flow cleanup',
    fs.existsSync(outputPath)
  );
  check(
    'migrated foreign keys remain valid and enabled',
    (db.pragma('foreign_key_check') as unknown[]).length === 0
      && db.pragma('foreign_keys', { simple: true }) === 1
  );

  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} agent flow history migration checks passed`);
  process.exit(failed === 0 ? 0 : 1);
} catch (error) {
  console.error(error);
  try {
    db.close();
  } catch {
  }
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
}
