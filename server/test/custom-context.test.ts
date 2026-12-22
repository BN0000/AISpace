import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-custom-'));
const originalHome = process.env.HOME;
process.env.HOME = temp;
process.env.CLI_MANAGER_DB_PATH = path.join(temp, 'test.db');

const definitions: typeof import('../src/relationships/custom-definitions') = require('../src/relationships/custom-definitions');
const context: typeof import('../src/relationships/context') = require('../src/relationships/context');
const containers: typeof import('../src/relationships/containers') = require('../src/relationships/containers');
const sessions: typeof import('../src/nodes/sessions/sessions') = require('../src/nodes/sessions/sessions');
const workspace: typeof import('../src/nodes/sessions/session-workspace') = require('../src/nodes/sessions/session-workspace');
const { getDb }: typeof import('../src/db/db') = require('../src/db/db');
const db = getDb();

try {
  assert.deepEqual(definitions.validateCustomDefinition({ name: ' Review ', definition: ' Check findings.\n ' }),
    { name: 'Review', definition: 'Check findings.' });
  for (const value of [
    null, [], 'Review', {}, { name: 1, definition: 'Read.' },
    { name: ' ', definition: 'Read.' }, { name: 'Two\nlines', definition: 'Read.' },
    { name: 'x'.repeat(81), definition: 'Read.' }, { name: 'Review', definition: '' },
    { name: 'Review', definition: null }, { name: 'Review', definition: 'x'.repeat(4001) },
  ]) {
    assert.throws(() => definitions.validateCustomDefinition(value), definitions.CustomDefinitionError);
  }
  assert.throws(() => definitions.saveCustomDefinitionTemplate('unknown', { name: 'Test', definition: 'Test.' }));
  const value = { name: 'Review', definition: 'Review the source summary and identify missing evidence.' };
  const saved = definitions.saveCustomDefinitionTemplate('relationship', value);
  assert.equal(saved.created, true);
  assert.equal(definitions.saveCustomDefinitionTemplate('relationship', { ...value, name: 'review' }).template.id, saved.template.id);
  assert.throws(() => definitions.saveCustomDefinitionTemplate('relationship', { ...value, definition: 'Different.' }),
    (error) => error instanceof definitions.CustomDefinitionError && error.status === 409);
  const containerTemplate = definitions.saveCustomDefinitionTemplate('container', value);
  assert.notEqual(containerTemplate.template.id, saved.template.id);

  const a = sessions.createSession('Author');
  const b = sessions.createSession('Reviewer');
  const c = sessions.createSession('Consumer');
  db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run('copilot-author', a.id);
  const first = context.createContextLink(a.id, b.id, 'custom', saved.template).link;
  assert.equal(first.custom_name, value.name);
  assert.equal(first.custom_definition, value.definition);
  assert.equal(context.createContextLink(a.id, b.id, 'custom', value).created, false);
  const second = context.createContextLink(a.id, b.id, 'custom', { name: 'Audit', definition: 'Audit assumptions.' }).link;
  assert.notEqual(first.id, second.id);
  assert.equal(context.createContextLink(a.id, b.id, 'summary').created, true);
  assert.equal(context.getIncomingLinks(b.id).filter((link) => link.link_type === 'custom').length, 2);
  assert.equal(context.canAccessCopilotSession(b.id, 'copilot-author'), true);
  assert.equal(context.canAccessCopilotSession(c.id, 'copilot-author'), false);
  assert.throws(() => context.createContextLink(a.id, b.id, 'custom'), definitions.CustomDefinitionError);
  assert.throws(() => context.createContextLink(a.id, b.id, 'summary', value), definitions.CustomDefinitionError);
  assert.throws(() => context.createContextLink(a.id, b.id, 'custom', { ...value, definition: 'Different.' }),
    definitions.CustomDefinitionError);
  assert.throws(() => context.updateCustomContextLink(first.id, { name: 'Audit', definition: 'Other.' }),
    definitions.CustomDefinitionError);
  const edited = context.updateCustomContextLink(first.id, { name: 'Review v2', definition: 'List evidence gaps.' });
  assert.equal(edited?.custom_definition, 'List evidence gaps.');
  assert.equal(context.updateCustomContextLink('missing', value), null);

  context.createContextLink(b.id, c.id, 'custom', { name: 'Handoff', definition: 'Use the review conclusions.' });
  const fork = sessions.forkSession(b.id);
  assert.ok(fork);
  assert.ok(fork.links.some((link) => link.target_session_id === fork.session.id &&
    link.custom_name === 'Review v2' && link.custom_definition === 'List evidence gaps.'));
  assert.ok(fork.links.some((link) => link.source_session_id === fork.session.id &&
    link.target_session_id === c.id && link.custom_name === 'Handoff'));
  assert.equal(definitions.deleteCustomDefinitionTemplate(saved.template.id), true);
  assert.equal(context.getAllContextLinks().find((link) => link.id === second.id)?.custom_name, 'Audit');
  assert.equal(context.getAllContextLinks().find((link) => link.id === first.id)?.custom_definition, 'List evidence gaps.');
  assert.equal(definitions.deleteCustomDefinitionTemplate(saved.template.id), false);

  const custom = containers.createContainer(containerTemplate.template.name, 'custom',
    { custom_definition: containerTemplate.template.definition, width: 900, height: 700 });
  assert.equal(custom.color, '#ffffff');
  assert.equal(custom.custom_definition, value.definition);
  const member = sessions.createSession('Member');
  const peer = sessions.createSession('Peer');
  const emptySummary = containers.withSubagentPolicy(member.id, {
    live: false, running: 0, completed: 0, failed: 0, subagents: [],
  });
  assert.deepEqual(emptySummary.allowed, []);
  assert.deepEqual(emptySummary.violations, []);
  assert.equal(containers.setSessionContainer(member.id, custom.id), true);
  assert.equal(containers.setSessionContainer(peer.id, custom.id), true);
  db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run('copilot-peer', peer.id);
  assert.equal(context.canAccessCopilotSession(member.id, 'copilot-peer'), true);
  const implicit = context.getContainerSources(member.id);
  assert.equal(implicit[0].link_type, 'custom');
  assert.equal(implicit[0].custom_name, custom.name);
  assert.equal(implicit[0].custom_definition, value.definition);
  containers.setSharedMemory(custom.id, 'decision', 'Keep the existing flow.', member.id);
  assert.equal(containers.getSharedMemory(custom.id)[0].value, 'Keep the existing flow.');
  assert.throws(() => containers.createContainer('Bad', 'custom'), definitions.CustomDefinitionError);
  assert.throws(() => containers.createContainer('Bad', 'custom', { custom_definition: 'Work.', color: '#ff0000' }));
  assert.throws(() => containers.updateContainer(custom.id, { color: '#ff0000' }));
  assert.throws(() => containers.updateContainer(custom.id, JSON.parse('{"custom_definition":null}')));
  assert.equal(containers.updateContainer(custom.id, { name: 'Team', custom_definition: 'Share evidence first.' })?.custom_definition,
    'Share evidence first.');
  definitions.deleteCustomDefinitionTemplate(containerTemplate.template.id);
  assert.equal(containers.getContainer(custom.id)?.custom_definition, 'Share evidence first.');

  const memberFork = sessions.forkSession(member.id);
  assert.ok(memberFork);
  assert.equal(memberFork.session.container_id, custom.id);
  assert.ok(memberFork.session.position_x >= custom.position_x &&
    memberFork.session.position_x <= custom.position_x + custom.width);
  assert.ok(memberFork.session.position_y >= custom.position_y &&
    memberFork.session.position_y <= custom.position_y + custom.height);
  context.createContextLink(peer.id, member.id, 'custom', value);
  context.createContextLink(peer.id, member.id, 'boundary');
  assert.equal(context.canAccessCopilotSession(member.id, 'copilot-peer'), false);
  assert.equal(context.getIncomingLinks(member.id).length, 0);
  assert.ok(!context.getContainerSources(member.id).some((link) => link.source_session_id === peer.id));

  const boundary = containers.createContainer('Isolated', 'boundary');
  const inside = sessions.createSession('Inside');
  const insidePeer = sessions.createSession('Inside peer');
  containers.setSessionContainer(inside.id, boundary.id);
  containers.setSessionContainer(insidePeer.id, boundary.id);
  db.prepare('UPDATE sessions SET copilot_session_id = ? WHERE id = ?').run('inside-history', insidePeer.id);
  context.createContextLink(insidePeer.id, inside.id, 'custom', value);
  assert.equal(context.canAccessCopilotSession(inside.id, 'inside-history'), true);
  assert.equal(context.canSessionsRelate(a.id, inside.id), false);
  context.createContextLink(a.id, inside.id, 'custom', value);
  assert.equal(context.canAccessCopilotSession(inside.id, 'copilot-author'), false);
  assert.ok(!context.getIncomingLinks(inside.id).some((link) => link.source_session_id === a.id));

  const workspacePath = workspace.getWorkspaceDir(member.id);
  assert.ok(workspacePath.startsWith(path.join(temp, '.cli-manager', 'workspaces')));
  workspace.prepareSessionWorkspace(member.id, member.name, [], 'test-token', {
    containerName: 'Team',
    containerDefinition: 'Share evidence first.',
    customRelationships: [{ name: 'Review v2', definition: 'List evidence gaps.', sourceName: 'Author' }],
  });
  for (const file of ['AGENTS.md', '.github/copilot-instructions.md']) {
    const text = fs.readFileSync(path.join(workspacePath, file), 'utf8');
    assert.ok(text.includes('Share evidence first.'));
    assert.ok(text.includes('Review v2 (from Author)'));
    assert.ok(text.includes('List evidence gaps.'));
    assert.ok(text.includes('do not override access boundaries'));
  }
  workspace.refreshSessionWorkspace(member.id, member.name);
  assert.ok(!fs.readFileSync(path.join(workspacePath, 'AGENTS.md'), 'utf8').includes('List evidence gaps.'));
  assert.equal((db.pragma('foreign_key_check') as unknown[]).length, 0);
  const persisted = new Database(process.env.CLI_MANAGER_DB_PATH);
  assert.equal((persisted.prepare('SELECT custom_definition FROM containers WHERE id = ?').get(custom.id) as
    { custom_definition: string }).custom_definition, 'Share evidence first.');
  persisted.close();
  console.log('Custom definitions, templates, links, containers, forks, boundaries, and workspace instructions passed.');
} finally {
  db.close();
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  fs.rmSync(temp, { recursive: true, force: true });
}
