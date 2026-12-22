import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceContext, WorkspaceWorktree } from '../src/nodes/sessions/session-workspace';

const projectRoot = path.resolve(__dirname, '../..');
const read = (relativePath: string) =>
  fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');

for (const [directory, name] of [
  ['', 'ai-space'],
  ['client', 'ai-space-client'],
  ['server', 'ai-space-server'],
]) {
  const manifest = JSON.parse(read(path.join(directory, 'package.json')));
  const lock = JSON.parse(read(path.join(directory, 'package-lock.json')));
  assert.equal(manifest.name, name);
  assert.equal(manifest.private, true);
  assert.equal(lock.name, name);
  assert.equal(lock.packages[''].name, name);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    assert.deepEqual(lock.packages[''][key], manifest[key]);
  }
}

const html = read('client/index.html');
assert.match(html, /<title>AI Space<\/title>/);
assert.match(read('client/src/components/graph/Toolbar.tsx'), />AI Space<\/span>/);

const server = read('server/src/index.ts');
// The launch banner lives in the tested AppleScript/shell builder rather than
// being interpolated inline, so accept it from either module.
const terminalStatus = read('server/src/nodes/sessions/terminal-status.ts');
assert.ok(
  server.includes('── AI Space: ${sessionName} ──') ||
    terminalStatus.includes('── AI Space: ${title} ──')
);
assert.ok(server.includes('AI Space server running on http://${displayHost}:${actualPort}'));
assert.ok(server.includes("req.header('X-CLI-Manager-Token')"));
const flows = read('server/src/automation/agent-flows.ts');
assert.ok(flows.includes('AI Space restarted while this node was running'));
assert.ok(flows.includes('process.env.CLI_MANAGER_FLOW_DIR'));
assert.ok(flows.includes("path.join(dataRoot(), 'flows')"));
assert.ok(read('server/src/db/data-root.ts').includes("path.join(os.homedir(), '.cli-manager')"));
assert.ok(flows.includes("'.clicp-flow'"));
const db = read('server/src/db/db.ts');
assert.ok(db.includes('process.env.CLI_MANAGER_DB_PATH'));
assert.ok(db.includes("'cli-manager.db'"));
const localSecurity = read('server/src/system/local-security.ts');
for (const expected of [
  'X-CLI-Manager-Token',
  'X-CLI-Manager-Capability',
  'X-CLI-Manager-Bootstrap',
  'CLI_MANAGER_HOST',
  'CLI_MANAGER_CAPABILITY_TOKEN',
  'CLI_MANAGER_ALLOWED_ORIGINS',
  'cli-manager.realtime.v1',
  'cli-manager.capability.',
]) {
  assert.ok(server.includes(expected) || localSecurity.includes(expected));
}
for (const expected of [
  'CLI_MANAGER_DB_PATH',
  'CLI_MANAGER_FLOW_DIR',
  'CLI_MANAGER_SESSION_STATE_DIR',
]) {
  assert.ok(
    read('server/src/db/db.ts').includes(expected) ||
      read('server/src/automation/agent-flows.ts').includes(expected) ||
      read('server/src/relationships/containers.ts').includes(expected) ||
      read('server/src/nodes/sessions/session-activity.ts').includes(expected),
    `${expected} remains supported`
  );
}
const plugin = read('copilot-plugin/plugin.json');
const marketplace = read('.github/plugin/marketplace.json');
const canvasManifest = JSON.parse(read('copilot-plugin/extensions/ai-space/extension.json'));
const canvasExtension = read('copilot-plugin/extensions/ai-space/extension.mjs');
const canvasClient = read('copilot-plugin/extensions/ai-space/lib/ai-space.mjs');
assert.match(plugin, /"name": "ai-space"/);
assert.match(plugin, /"name": "AI Space"/);
assert.match(marketplace, /"name": "ai-space-marketplace"/);
assert.match(marketplace, /"name": "ai-space"/);
assert.doesNotMatch(plugin + marketplace + canvasExtension + canvasClient, /clicp/i);
assert.equal(canvasManifest.canvases[0].id, 'ai-space');
assert.equal(canvasManifest.canvases[0].displayName, 'AI Space');
assert.match(canvasExtension, /AI_SPACE_URL/);
assert.match(canvasClient, /x-cli-manager-capability/);
assert.match(canvasClient, /x-cli-manager-bootstrap/);

const fixtureDir = `.ai-space-branding-${randomUUID()}`;
fs.mkdirSync(fixtureDir);
const fixtureRoot = path.resolve(fixtureDir);
const originalHome = process.env.HOME;
const originalDb = process.env.CLI_MANAGER_DB_PATH;
process.env.HOME = fixtureRoot;
process.env.CLI_MANAGER_DB_PATH = path.join(fixtureRoot, 'branding.db');

try {
  const workspace: typeof import('../src/nodes/sessions/session-workspace') = require('../src/nodes/sessions/session-workspace');
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const expectedDir = path.join(fixtureRoot, '.cli-manager', 'workspaces', sessionId);
  assert.equal(workspace.getWorkspaceDir(sessionId), expectedDir);
  fs.mkdirSync(expectedDir, { recursive: true });
  const retainedFile = path.join(expectedDir, 'existing-user-work.txt');
  fs.writeFileSync(retainedFile, 'Keep existing workspace content.');

  const worktree: WorkspaceWorktree = {
    sessionId,
    linked: true,
    groupSessionIds: [sessionId],
    sessions: [{ id: sessionId, name: 'Branding fixture' }],
    status: 'no_local_repo',
    worktreePath: null,
    repo: null,
    localRepos: [],
    detail: 'No fixture repository selected.',
  };
  const scenarios: WorkspaceContext[] = [
    {},
    { containerName: 'Shared fixture', allowedSubagents: ['explore'] },
    { containerName: 'Isolated fixture', isolated: true },
    { worktree },
    {
      worktree: {
        ...worktree,
        status: 'ambiguous_local_repos',
        localRepos: [{ name: 'Fixture repository', repo_path: path.join(fixtureRoot, 'repo') }],
      },
    },
    {
      worktree: {
        ...worktree,
        status: 'resolved',
        worktreePath: path.join(fixtureRoot, 'repo'),
      },
    },
  ];

  for (const context of scenarios) {
    assert.equal(
      workspace.prepareSessionWorkspace(sessionId, 'Branding fixture', [], 'fixture-token', context),
      expectedDir
    );
    for (const file of ['AGENTS.md', '.github/copilot-instructions.md']) {
      const instructions = fs.readFileSync(path.join(expectedDir, file), 'utf8');
      assert.match(instructions, /^# AI Space Session/);
      assert.match(instructions, /in the AI Space UI/);
      assert.ok(instructions.includes('X-CLI-Manager-Token: fixture-token'));
      assert.ok(instructions.includes('http://localhost:3001/api/agent/context'));
      if (context.worktree) {
        assert.match(instructions, /AI Space does not create or remove git worktrees/);
        if (context.worktree.status !== 'resolved') {
          assert.match(instructions, /AI Space could not resolve one shared checkout/);
        }
      }
    }
    assert.equal(fs.readFileSync(retainedFile, 'utf8'), 'Keep existing workspace content.');
  }
  workspace.refreshSessionWorkspace(sessionId, 'Renamed fixture');
  assert.match(
    fs.readFileSync(path.join(expectedDir, 'AGENTS.md'), 'utf8'),
    /^# AI Space Session: Renamed fixture/
  );
  assert.equal(fs.readFileSync(retainedFile, 'utf8'), 'Keep existing workspace content.');
  workspace.cleanupSessionWorkspace(sessionId);
  assert.equal(fs.existsSync(expectedDir), false);
} finally {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalDb === undefined) delete process.env.CLI_MANAGER_DB_PATH;
  else process.env.CLI_MANAGER_DB_PATH = originalDb;
  fs.rmSync(fixtureDir, { recursive: true, force: true });
}

console.log('AI Space package metadata, UI identity, runtime banners, and six workspace compatibility scenarios passed.');
