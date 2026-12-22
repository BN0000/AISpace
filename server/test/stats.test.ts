import fs from 'fs';
import http from 'http';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-stats-${process.pid}`);
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });

const projectRoot = path.join(root, 'project');
const dbPath = path.join(root, 'stats.db');
const workspacesDir = path.join(root, 'workspaces');
const flowsDir = path.join(root, 'flows');

fs.mkdirSync(path.join(projectRoot, 'node_modules', 'pkg'), { recursive: true });
fs.mkdirSync(path.join(projectRoot, 'client', 'dist'), { recursive: true });
fs.mkdirSync(path.join(projectRoot, 'server', 'dist'), { recursive: true });
fs.mkdirSync(path.join(workspacesDir, 'session-1'), { recursive: true });
fs.mkdirSync(flowsDir, { recursive: true });
fs.writeFileSync(path.join(projectRoot, 'README.md'), 'ai space stats test\n');
fs.writeFileSync(path.join(projectRoot, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
fs.writeFileSync(path.join(projectRoot, 'client', 'dist', 'bundle.js'), 'console.log("dist");\n');
fs.writeFileSync(path.join(projectRoot, 'server', 'dist', 'index.js'), 'console.log("server");\n');
fs.writeFileSync(path.join(workspacesDir, 'session-1', 'AGENTS.md'), 'agent workspace\n');
fs.writeFileSync(path.join(flowsDir, 'run.log'), 'flow artifact\n');
process.env.CLI_MANAGER_DB_PATH = dbPath;
process.env.CLI_MANAGER_WORKSPACES_DIR = workspacesDir;

const express = require('express');
const { createStatsRouter } = require('../src/system/stats');
const { closeDb, getDb } = require('../src/db/db');

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function requestJson(port: number, route = '/api/stats'): Promise<{ status: number; body: any; elapsedMs: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    http.get(`http://127.0.0.1:${port}${route}`, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        try {
          resolve({
            status: response.statusCode ?? 0,
            body: JSON.parse(body),
            elapsedMs: Date.now() - started,
          });
        } catch (error) {
          reject(error);
        }
      });
    }).on('error', reject);
  });
}

async function main() {
  getDb();
  require('../src/nodes/documents/documents').createDocument({ name: 'Design, not a CLI session', content: '# Design' });

  const app = express();
  app.use(createStatsRouter({
    projectRoot,
    dbPath,
    workspacesDir,
    flowsDir,
    sizeWaitMs: 1_000,
    sizeCacheTtlMs: 5_000,
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  try {
    const { status, body, elapsedMs } = await requestJson(port);
    console.log(JSON.stringify({
      responseMs: body.responseMs,
      elapsedMs,
      rss: body.process.memory.rss,
      projectBytes: body.disk.paths.project.bytes,
      dbBytes: body.disk.database.bytes,
      sessions: body.app.counts.sessions,
    }, null, 2));

    const dbStatBytes = fs.statSync(dbPath).size;
    const expectedDistBytes = fs.statSync(path.join(projectRoot, 'client', 'dist', 'bundle.js')).size;

    check('stats endpoint returns 200', status === 200, String(status));
    check('Markdown graph objects do not inflate CLI session counts', body.app.counts.sessions === 0);
    check('stats endpoint returns promptly', elapsedMs < 1_500, `${elapsedMs}ms`);
    check('process memory includes rss/heap values',
      body.process.memory.rss > 0 &&
      body.process.memory.heapUsed > 0 &&
      body.process.memory.heapTotal >= body.process.memory.heapUsed,
      JSON.stringify(body.process.memory));
    check('uptime is reported', body.process.uptimeSeconds >= 0, String(body.process.uptimeSeconds));
    check('database file size matches fs.statSync',
      body.disk.database.files[0].bytes === dbStatBytes,
      `${body.disk.database.files[0].bytes} vs ${dbStatBytes}`);
    check('project size includes fixture files',
      body.disk.paths.project.bytes >= expectedDistBytes,
      String(body.disk.paths.project.bytes));
    check('client dist hot spot is reported',
      body.disk.paths.clientDist.bytes >= expectedDistBytes,
      String(body.disk.paths.clientDist.bytes));
    check('workspace hot spot is reported',
      body.disk.paths.workspaces.bytes > 0,
      String(body.disk.paths.workspaces.bytes));
    check('app counts include seeded general tab and agents',
      body.app.counts.tabs >= 1 && body.app.counts.agents >= 1,
      JSON.stringify(body.app.counts));
    check('child process summary is present',
      body.app.childProcesses.trackedTerminalProcesses >= 0 &&
      Array.isArray(body.app.childProcesses.live),
      JSON.stringify(body.app.childProcesses));

    const health = await requestJson(port, '/api/health');
    check('health says alive when the database answers',
      health.status === 200 && health.body.alive === true && health.body.database === 'ok' &&
      health.body.pid === process.pid,
      JSON.stringify(health));

    const broken = express();
    broken.use(createStatsRouter({ databaseProbe: () => { throw new Error('database is locked'); } }));
    const brokenServer = broken.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => brokenServer.once('listening', resolve));
    try {
      const brokenAddress = brokenServer.address();
      const brokenPort = typeof brokenAddress === 'object' && brokenAddress ? brokenAddress.port : 0;
      const down = await requestJson(brokenPort, '/api/health');
      check('health reports 503 when the database cannot answer',
        down.status === 503 && down.body.alive === false && down.body.error === 'database is locked',
        JSON.stringify(down));
    } finally {
      await new Promise<void>((resolve) => brokenServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error?: Error) => error ? reject(error) : resolve());
    });
  }
}

main()
  .catch((error) => {
    failed++;
    console.error(error);
  })
  .finally(() => {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
    console.log(`\n${total - failed}/${total} stats checks passed`);
    process.exit(failed === 0 ? 0 : 1);
  });
