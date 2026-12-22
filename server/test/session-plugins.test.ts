import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildCopilotLaunchCommand } from '../src/nodes/sessions/terminal-status';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-plugins-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');
process.env.CLI_MANAGER_PLUGINS_DIR = path.join(TMP, 'plugin-clones');

const { closeDb } = require('../src/db/db');
const {
  createSession, forkSession, getSession, markSessionTerminalClosed, markSessionTerminalStarted,
} = require('../src/nodes/sessions/sessions');
const {
  addPluginSource, attachPlugin, deletePluginSource, detachPlugin, discoverPlugins,
  azureDevOpsOrigin, getPluginLibrary, resolveSessionPluginLaunch,
} = require('../src/instructions/plugins');
const { buildAgentFlowCopilotArgs } = require('../src/automation/agent-flows');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

async function rejects(promise: Promise<unknown>, pattern: RegExp): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (error) {
    return pattern.test(error instanceof Error ? error.message : String(error));
  }
}

async function main() {
  // A team marketplace repo.
  const hub = path.join(TMP, 'hub');
  write(path.join(hub, '.github/plugin/marketplace.json'), JSON.stringify({
    name: 'hub',
    plugins: [
      { name: 'team-tools', description: 'from catalog', version: '0.0.1', source: 'team/team-tools' },
      { name: 'escape', source: '../outside' },
      { name: 'remote', source: { source: 'github', repo: 'x/y' } },
    ],
  }));
  write(path.join(hub, 'team/team-tools/plugin.json'), JSON.stringify({
    name: 'team-tools', description: 'Team skills', version: '0.1.8', skills: ['skills/'],
  }));
  write(path.join(hub, 'team/team-tools/skills/release-plan/SKILL.md'), '---\nname: release-plan\n---\n');
  write(path.join(TMP, 'outside/plugin.json'), JSON.stringify({ name: 'escape' }));

  check('Azure DevOps token is only offered to real Azure DevOps hosts',
    azureDevOpsOrigin('https://dev.azure.com/contoso/Web/_git/plugins') === 'https://dev.azure.com/' &&
    azureDevOpsOrigin('https://contoso.visualstudio.com/x/_git/y') === 'https://contoso.visualstudio.com/' &&
    azureDevOpsOrigin('https://attacker.example?.dev.azure.com/x') === null &&
    azureDevOpsOrigin('https://attacker.example#.dev.azure.com/x') === null &&
    azureDevOpsOrigin('https://dev.azure.com.attacker.example/x') === null &&
    azureDevOpsOrigin('https://user@dev.azure.com/x') === null &&
    azureDevOpsOrigin('http://dev.azure.com/x') === null);

  const found = discoverPlugins('src', hub);
  check('marketplace lists only local plugin folders inside the source',
    found.length === 1 && found[0].name === 'team-tools');
  check('plugin manifest wins over catalog metadata and lists skills',
    found[0].version === '0.1.8' && found[0].skills.join() === 'release-plan');

  const single = path.join(TMP, 'single');
  write(path.join(single, '.github/plugin/plugin.json'), JSON.stringify({ name: 'solo' }));
  check('a folder with its own plugin.json is one plugin',
    discoverPlugins('s', single).map((p: any) => p.name).join() === 'solo');

  check('empty folders are rejected',
    await rejects(addPluginSource({ location: fs.mkdtempSync(path.join(TMP, 'empty-')) }), /No plugins found/));
  check('missing folders are rejected',
    await rejects(addPluginSource({ location: path.join(TMP, 'nope') }), /does not exist/));
  check('branches are only accepted for git sources',
    await rejects(addPluginSource({ location: hub, ref: 'main' }), /git URL/));

  const source = await addPluginSource({ location: hub });
  check('adding a local marketplace stores it with its plugins',
    source.kind === 'local' && source.plugins.map((p: any) => p.name).join() === 'team-tools');
  check('the same source cannot be added twice',
    await rejects(addPluginSource({ location: hub }), /already/));

  // Git sources are cloned into the plugins directory.
  const { execFileSync } = require('child_process');
  execFileSync('git', ['init', '-q', '-b', 'main', hub]);
  execFileSync('git', ['-C', hub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.']);
  execFileSync('git', ['-C', hub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
  const gitSource = await addPluginSource({ location: `file://${hub}`, ref: 'main' });
  check('git sources are cloned under the plugins directory',
    gitSource.kind === 'git' &&
    gitSource.checkout_path.startsWith(process.env.CLI_MANAGER_PLUGINS_DIR!) &&
    gitSource.plugins.length === 1);
  check('unknown branches fail with the git error',
    await rejects(addPluginSource({ location: `file://${hub}`, ref: 'missing' }), /missing|not found/i));

  const session = createSession('Plugin user');
  check('new sessions have no plugins', session.plugins.length === 0 && session.active_plugins === null);

  attachPlugin(session.id, source.id, 'team-tools');
  attachPlugin(session.id, source.id, 'team-tools');
  check('attaching is idempotent', getSession(session.id).plugins.length === 1);
  check('attaching an unknown plugin fails',
    (() => { try { attachPlugin(session.id, source.id, 'nope'); return false; } catch { return true; } })());

  const launch = resolveSessionPluginLaunch(session.id);
  const pluginDir = path.join(hub, 'team/team-tools');
  check('launch resolves attached plugins to their folders',
    launch.dirs.join() === pluginDir && launch.keys.join() === `${source.id}/team-tools`);
  const command = buildCopilotLaunchCommand(null, 'abc-123', { mode: 'ask', noAskUser: false }, launch.dirs);
  check('terminal command loads each plugin with --plugin-dir',
    command === `copilot --resume=abc-123 --plugin-dir ${pluginDir}`);
  const flowArgs = buildAgentFlowCopilotArgs(
    { name: 'n', copilot_app_managed: 0, permission_mode: 'workspace_tools', no_ask_user: 0 },
    'hi', null, launch.dirs
  );
  check('agent flow runs load attached plugins too',
    flowArgs.includes('--plugin-dir') && flowArgs.includes(pluginDir));

  const started = markSessionTerminalStarted(session.id, {
    permissionMode: 'ask', noAskUser: false, pluginKeys: launch.keys,
  });
  check('launch records the plugins it started with',
    started.active_plugins.join() === `${source.id}/team-tools`);
  detachPlugin(session.id, source.id, 'team-tools');
  const detached = getSession(session.id);
  check('detaching changes next launch but keeps the active record',
    detached.plugins.length === 0 && detached.active_plugins.length === 1);
  check('closing the terminal clears the active plugin record',
    markSessionTerminalClosed(session.id).active_plugins === null);

  attachPlugin(session.id, gitSource.id, 'team-tools');
  const fork = forkSession(session.id);
  check('forks keep attached plugins', fork.session.plugins.map((p: any) => p.source_id).join() === gitSource.id);

  const checkout = gitSource.checkout_path;
  const affected = deletePluginSource(gitSource.id);
  check('removing a source reports and detaches affected sessions',
    affected.sort().join() === [session.id, fork.session.id].sort().join() &&
    getSession(session.id).plugins.length === 0);
  check('removing a git source deletes its clone', !fs.existsSync(checkout));
  check('removing a local source never deletes the folder', (() => {
    deletePluginSource(source.id);
    return fs.existsSync(hub) && getPluginLibrary().length === 0;
  })());

  closeDb();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} passed`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
