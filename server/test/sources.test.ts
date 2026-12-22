import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-sources-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'sources.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');

const { getDb } = require('../src/db/db');
const { createTab, closeTab, getGeneralTabId, getSessionIdsOnTab } = require('../src/projects/tabs');
const { createSession, deleteSession, getSessionToken } = require('../src/nodes/sessions/sessions');
const { createDocument } = require('../src/nodes/documents/documents');
const { getMessagingState } = require('../src/teamwork/messaging');
const {
  SourceError, agentSourcesRouter, checkSourceUrl, createSource, deleteSource, detectProvider, getSource, initSources,
  listSources, removeSourceLink, setSourceLink, setSourceSessionsChangedHandler, sourcesForSession, updateSource,
} = require('../src/nodes/sources');
const { prepareSessionWorkspace } = require('../src/nodes/sessions/session-workspace');
const { copyProject } = require('../src/projects/project-templates');
const { exportSpace, importSpace, readSpaceFile, summarizeSpaceFile } = require('../src/projects/space-transfer');

function rejects(fn: () => unknown, status: number, pattern: RegExp) {
  assert.throws(fn, (error: any) => error instanceof SourceError && error.status === status && pattern.test(error.message));
}
const onSpace = (tabId: string) => listSources().filter((s: any) => s.tab_id === tabId);

async function main() {
  getDb();
  initSources();
  const synced: string[][] = [];
  setSourceSessionsChangedHandler((ids: string[]) => synced.push(ids));
  const tab = createTab('Sources space');
  const other = createTab('Other space');
  const worker = createSession({ name: 'Worker', tabId: tab.id, posX: 0, posY: 0 });
  const stranger = createSession({ name: 'Stranger', tabId: other.id });
  const doc = createDocument({ name: 'Notes', content: '# Notes', tabId: tab.id }).session_id;

  // Links: http(s) only, no sign-in details, scheme added when missing.
  assert.equal(checkSourceUrl('example.com/page', 'web'), 'https://example.com/page');
  rejects(() => checkSourceUrl('', 'web'), 400, /required/);
  assert.equal(checkSourceUrl('', 'other'), '', 'other may have no link');
  rejects(() => checkSourceUrl('javascript:alert(1)', 'web'), 400, /https/);
  rejects(() => checkSourceUrl('ftp://example.com', 'api'), 400, /https/);
  rejects(() => checkSourceUrl('https://user:pat@dev.azure.com/org', 'repo'), 400, /password/);

  // Repositories: GitHub and Azure DevOps are recognised from the link.
  assert.equal(detectProvider('https://github.com/a/b'), 'github');
  assert.equal(detectProvider('https://dev.azure.com/contoso/Web/_git/repo'), 'azure_devops');
  assert.equal(detectProvider('https://contoso.visualstudio.com/_git/repo'), 'azure_devops');
  assert.equal(detectProvider('https://gitlab.com/a/b'), null);

  const repo = createSource({ kind: 'repo', url: 'https://github.com/acme/app', tabId: tab.id, posX: 10, posY: 20 });
  assert.equal(repo.name, 'github.com', 'name falls back to the host');
  assert.equal(repo.provider, 'github');
  assert.deepEqual([repo.position_x, repo.position_y], [10, 20]);
  const article = createSource({ kind: 'web', name: 'Design article', url: 'https://example.com/post', notes: 'Read the intro', tabId: tab.id });
  assert.equal(article.provider, null, 'only repositories get a provider');
  rejects(() => createSource({ kind: 'book', url: 'https://x.com', tabId: tab.id }), 400, /kind/);
  rejects(() => createSource({ kind: 'web', url: 'https://x.com', tabId: 'nope' }), 400, /project/);

  // Changing the link or kind updates the provider.
  const moved = updateSource(repo.id, { url: 'https://dev.azure.com/org/proj/_git/app', name: 'App repo' });
  assert.equal(moved.provider, 'azure_devops');
  assert.equal(updateSource(repo.id, { kind: 'web' }).provider, null);
  assert.equal(updateSource(repo.id, { kind: 'repo' }).provider, 'azure_devops');
  rejects(() => updateSource(repo.id, { url: 'http://' }), 400, /web address|host/);
  rejects(() => updateSource(repo.id, { name: '  ' }), 400, /required/);

  // Linking: sessions in the same space only, not documents.
  synced.length = 0;
  setSourceLink(repo.id, worker.id);
  setSourceLink(repo.id, worker.id);
  assert.deepEqual(synced, [[worker.id]], 'instructions refresh once per new link');
  rejects(() => setSourceLink(repo.id, doc), 409, /document/);
  rejects(() => setSourceLink(repo.id, stranger.id), 400, /same project/);
  rejects(() => setSourceLink(repo.id, 'missing'), 404, /not found/);
  assert.deepEqual(getSource(repo.id).links.map((l: any) => l.session_name), ['Worker']);
  assert.deepEqual(sourcesForSession(worker.id).map((s: any) => s.id), [repo.id]);
  synced.length = 0;
  updateSource(repo.id, { notes: 'Main code' });
  assert.deepEqual(synced, [[worker.id]], 'a content change refreshes linked sessions');
  synced.length = 0;
  updateSource(repo.id, { posX: 5, card_color: 'green' });
  assert.deepEqual(synced, [], 'moving or styling does not');
  assert.ok(getMessagingState().sources.some((s: any) => s.id === repo.id), 'sources reach the browser with messaging state');

  // The instructions list connected sources.
  const ws = prepareSessionWorkspace(worker.id, 'Worker', [], 'tok', {
    sources: [{ name: 'App repo', kind: 'repo', provider: 'azure_devops', url: 'https://dev.azure.com/org/proj/_git/app', notes: 'Main code' }],
  });
  const md = fs.readFileSync(path.join(ws, '.github', 'copilot-instructions.md'), 'utf8');
  assert.match(md, /## Sources/);
  assert.match(md, /\*\*App repo\*\* \(Repository · Azure DevOps\) — https:\/\/dev\.azure\.com\/org\/proj\/_git\/app\n  Main code/);
  assert.match(md, /GET \/api\/agent\/sources/);
  const none = fs.readFileSync(path.join(prepareSessionWorkspace(stranger.id, 'Stranger', [], 'tok', {}), '.github', 'copilot-instructions.md'), 'utf8');
  assert.doesNotMatch(none, /## Sources/);

  // Agent route: only the sources connected to the caller.
  const app = express();
  app.use('/api/agent/sources', agentSourcesRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as any).port;
  const get = async (route: string, token?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/agent/sources${route}`, { headers: token ? { 'X-CLI-Manager-Token': token } : {} });
    return { status: res.status, body: await res.json() as any };
  };
  try {
    assert.equal((await get('/')).status, 401);
    const mine = await get('/', getSessionToken(worker.id));
    assert.deepEqual(mine.body.sources.map((s: any) => [s.name, s.kind, s.provider]), [['App repo', 'repo', 'azure_devops']]);
    assert.equal((await get(`/${repo.id}`, getSessionToken(worker.id))).status, 200);
    assert.equal((await get(`/${article.id}`, getSessionToken(worker.id))).status, 404, 'not connected');
    assert.deepEqual((await get('/', getSessionToken(stranger.id))).body.sources, []);
  } finally {
    server.close();
  }

  // Copy, export and import keep sources and their lines.
  const copy = copyProject(tab.id, 'Sources copy');
  const copied = onSpace(copy.tab.id);
  assert.deepEqual(copied.map((s: any) => [s.name, s.links.length]).sort(), [['App repo', 1], ['Design article', 0]]);
  assert.notEqual(copied.find((s: any) => s.name === 'App repo').links[0].session_id, worker.id);
  const file = JSON.parse(JSON.stringify(await exportSpace(tab.id)));
  assert.equal(file.sources.length, 2);
  assert.equal(summarizeSpaceFile(file).counts.sources, 2);
  const bad = JSON.parse(JSON.stringify(file));
  bad.sources.push({ name: 'Evil', kind: 'web', url: 'javascript:alert(1)' }, { name: 'Secret', kind: 'repo', url: 'https://u:p@github.com/a' }, 'junk');
  assert.equal(readSpaceFile(bad).file.sources.length, 2, 'unsafe links are dropped on import');
  const imported = await importSpace(bad, { name: 'Imported sources' });
  const importedSources = onSpace(imported.tab.id);
  assert.deepEqual(importedSources.map((s: any) => [s.name, s.provider, s.links.length]).sort(), [['App repo', 'azure_devops', 1], ['Design article', null, 0]]);
  const old = JSON.parse(JSON.stringify(file));
  delete old.sources;
  assert.deepEqual(onSpace((await importSpace(old, { name: 'Old file' })).tab.id), []);

  // Unlink, delete session, close space, delete source.
  removeSourceLink(repo.id, worker.id);
  rejects(() => removeSourceLink(repo.id, worker.id), 404, /Link not found/);
  setSourceLink(repo.id, worker.id);
  deleteSession(worker.id);
  assert.deepEqual(getSource(repo.id).links, [], 'links go with the session');
  const closing = createTab('Closing space');
  const kept = createSource({ kind: 'api', url: 'https://api.example.com/v1', tabId: closing.id });
  const result = closeTab(closing.id, 'move', getSessionIdsOnTab(closing.id), []);
  assert.ok(!('error' in result), JSON.stringify(result));
  assert.equal(getSource(kept.id).tab_id, getGeneralTabId(), 'moved with the space');
  deleteSource(article.id);
  rejects(() => getSource(article.id), 404, /not found/);
  const gone = createTab('Gone space');
  const goneSource = createSource({ kind: 'other', name: 'Anything', tabId: gone.id });
  assert.equal(goneSource.url, '');
  getDb().prepare('DELETE FROM tabs WHERE id = ?').run(gone.id);
  rejects(() => getSource(goneSource.id), 404, /not found/);

  console.log('sources tests passed');
}

main().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch((error) => {
  console.error(error);
  process.exit(1);
});
