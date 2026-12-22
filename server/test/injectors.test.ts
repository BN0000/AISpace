import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-injectors-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'injectors.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');

const { getDb } = require('../src/db/db');
const { createTab, getAllTabs } = require('../src/projects/tabs');
const { createSession, deleteSession, forkSession, getSession } = require('../src/nodes/sessions/sessions');
const {
  InjectorError, createInjector, deleteInjector, injectorMessage, injectorsForSession, listInjectors,
  renderInjectorSection, sessionIdsUsingInjector, setSessionInjectors, setTabInjectors, updateInjector,
} = require('../src/instructions/injectors');
const { prepareSessionWorkspace } = require('../src/nodes/sessions/session-workspace');
const { copyProject } = require('../src/projects/project-templates');
const { exportSpace, importSpace, readSpaceFile, summarizeSpaceFile } = require('../src/projects/space-transfer');

function rejects(fn: () => unknown, status: number, pattern: RegExp) {
  assert.throws(fn, (error: any) => error instanceof InjectorError && error.status === status && pattern.test(error.message));
}

async function main() {
  getDb();
  const tab = createTab('Injected space');
  const a = createSession({ name: 'A', tabId: tab.id });
  const b = createSession({ name: 'B', tabId: tab.id });

  // Library: names are unique without case, and bodies are required.
  const short = createInjector({ name: 'Answer short', body: 'Answer in short, plain words.' });
  const tests = createInjector({ name: 'Run tests', body: 'Always run the tests.' });
  const house = createInjector({ name: 'House style', body: 'Use tabs.' });
  rejects(() => createInjector({ name: 'answer SHORT', body: 'x' }), 409, /already/i);
  rejects(() => createInjector({ name: 'Empty', body: '   ' }), 400, /./);
  rejects(() => createInjector({ name: '', body: 'x' }), 400, /./);
  assert.equal(listInjectors().length, 3);

  // A session's list keeps its order and on/off state, and drops duplicates.
  setSessionInjectors(a.id, [{ id: tests.id, enabled: true }, { id: short.id, enabled: false }, { id: tests.id, enabled: false }]);
  assert.deepEqual(getSession(a.id).injectors.map((r: any) => [r.name, r.enabled]), [['Run tests', true], ['Answer short', false]]);
  rejects(() => setSessionInjectors(a.id, [{ id: 'missing', enabled: true }]), 404, /not found/i);
  rejects(() => setSessionInjectors(a.id, 'nope'), 400, /list/);

  // Space injectors come first; the session's own choice wins for one on both.
  setTabInjectors(tab.id, [{ id: house.id, enabled: true }, { id: short.id, enabled: true }]);
  assert.deepEqual(getAllTabs().find((t: any) => t.id === tab.id).injectors.map((r: any) => r.name), ['House style', 'Answer short']);
  assert.deepEqual(injectorsForSession(a.id).map((i: any) => [i.name, i.from]), [['House style', 'space'], ['Run tests', 'session']]);
  assert.deepEqual(injectorsForSession(b.id).map((i: any) => i.name), ['House style', 'Answer short']);
  setSessionInjectors(a.id, [{ id: tests.id, enabled: true }, { id: short.id, enabled: true }]);
  assert.deepEqual(injectorsForSession(a.id).map((i: any) => i.name), ['House style', 'Run tests', 'Answer short']);
  assert.deepEqual(sessionIdsUsingInjector(short.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(sessionIdsUsingInjector(tests.id), [a.id]);

  // The instruction files carry the section, and only when something is on.
  const section = renderInjectorSection(injectorsForSession(a.id));
  assert.match(section, /## Injected instructions[\s\S]*### House style \(for every session in this space\)[\s\S]*### Run tests\n\nAlways run the tests\.[\s\S]*### Answer short/);
  assert.equal(renderInjectorSection([]), '');
  const dir = prepareSessionWorkspace(a.id, 'A', [], null, { injectors: injectorsForSession(a.id) });
  for (const file of ['AGENTS.md', path.join('.github', 'copilot-instructions.md')]) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.match(text, /## Injected instructions/, file);
    assert.ok(text.indexOf('Use tabs.') < text.indexOf('Always run the tests.'), file);
  }
  const plain = prepareSessionWorkspace(b.id, 'B', [], null, {});
  assert.doesNotMatch(fs.readFileSync(path.join(plain, 'AGENTS.md'), 'utf8'), /Injected instructions/);

  // "Send now" text lists what is on, or nothing.
  assert.match(injectorMessage(a.id), /House style[\s\S]*Run tests[\s\S]*Answer short/);
  const c = createSession({ name: 'C' });
  assert.equal(injectorMessage(c.id), null);

  // Editing changes every place; renaming into a taken name fails.
  updateInjector(tests.id, { body: 'Run the full test suite.' });
  assert.match(renderInjectorSection(injectorsForSession(a.id)), /Run the full test suite\./);
  rejects(() => updateInjector(tests.id, { name: 'HOUSE style' }), 409, /already/i);
  assert.equal(listInjectors().find((i: any) => i.id === short.id).session_count, 1);
  assert.equal(listInjectors().find((i: any) => i.id === short.id).space_count, 1);

  // A fork keeps the session's injectors.
  const fork = forkSession(a.id);
  assert.deepEqual(getSession(fork.session.id).injectors.map((r: any) => r.name), ['Run tests', 'Answer short']);

  // Copy project keeps the space's and sessions' injectors.
  const copy = copyProject(tab.id, 'Injected copy');
  assert.deepEqual(copy.tab.injectors?.map((r: any) => r.name) ?? getAllTabs().find((t: any) => t.id === copy.tab.id).injectors.map((r: any) => r.name), ['House style', 'Answer short']);
  const copiedA = getDb().prepare("SELECT id FROM sessions WHERE tab_id = ? AND name = 'A'").get(copy.tab.id) as { id: string };
  assert.deepEqual(getSession(copiedA.id).injectors.map((r: any) => r.name), ['Run tests', 'Answer short']);

  // Export and import: matching injectors are reused, a different text gets a new name.
  const file = JSON.parse(JSON.stringify(await exportSpace(tab.id)));
  assert.deepEqual(file.injectors.map((i: any) => i.name).sort(), ['Answer short', 'House style', 'Run tests']);
  assert.deepEqual(file.space.injectors, [{ id: house.id, enabled: true }, { id: short.id, enabled: true }]);
  assert.equal(summarizeSpaceFile(readSpaceFile(file).file).counts.injectors, 3);
  updateInjector(house.id, { body: 'Use spaces.' });
  const before = listInjectors().length;
  const imported = await importSpace(file, { name: 'Imported injected' });
  assert.equal(listInjectors().length, before + 1);
  const renamed = listInjectors().find((i: any) => i.name === 'House style (2)');
  assert.equal(renamed?.body, 'Use tabs.');
  assert.ok(imported.notes.some((n: string) => /House style \(2\)/.test(n)), imported.notes.join('\n'));
  assert.deepEqual(getAllTabs().find((t: any) => t.id === imported.tab.id).injectors.map((r: any) => r.name), ['House style (2)', 'Answer short']);
  const importedA = getDb().prepare("SELECT id FROM sessions WHERE tab_id = ? AND name = 'A'").get(imported.tab.id) as { id: string };
  assert.deepEqual(getSession(importedA.id).injectors.map((r: any) => r.name), ['Run tests', 'Answer short']);

  // Files from before injectors still import.
  const old = JSON.parse(JSON.stringify(file));
  delete old.injectors;
  delete old.space.injectors;
  for (const s of old.sessions) delete s.injectors;
  const oldImport = await importSpace(old, { name: 'Old file' });
  assert.deepEqual(getAllTabs().find((t: any) => t.id === oldImport.tab.id).injectors, []);

  // Deleting cleans every attachment and reports who changed.
  const affected = deleteInjector(short.id).sort();
  assert.ok(affected.includes(a.id) && affected.includes(b.id));
  assert.deepEqual(getSession(a.id).injectors.map((r: any) => r.name), ['Run tests']);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM tab_injectors WHERE injector_id = ?').get(short.id) as any).n, 0);
  rejects(() => deleteInjector(short.id), 404, /not found/i);

  // Deleting a session drops its rows.
  deleteSession(a.id);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM session_injectors WHERE session_id = ?').get(a.id) as any).n, 0);

  console.log('injectors tests passed');
}

main().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch((error) => {
  console.error(error);
  process.exit(1);
});
