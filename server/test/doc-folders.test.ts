import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-doc-folders-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'folders.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');

const { getDb } = require('../src/db/db');
const { createTab, closeTab, getGeneralTabId, getSessionIdsOnTab, moveSessionToTab } = require('../src/projects/tabs');
const { createSession, deleteSession, getSession } = require('../src/nodes/sessions/sessions');
const { createDocument } = require('../src/nodes/documents/documents');
const { createContextLink } = require('../src/relationships/context');
const {
  DocFolderError, autoFileDocument, createDocFolder, deleteDocFolder, fileDocuments, filedDocumentIds,
  gatherSessionDocuments, getDocFolder, listDocFolders, takeOutDocument, updateDocFolder,
} = require('../src/nodes/documents/doc-folders');
const { nodePositionBeside } = require('../src/agents/cognition');
const { copyProject } = require('../src/projects/project-templates');
const { exportSpace, importSpace, readSpaceFile, summarizeSpaceFile } = require('../src/projects/space-transfer');

function rejects(fn: () => unknown, status: number, pattern: RegExp) {
  assert.throws(fn, (error: any) => error instanceof DocFolderError && error.status === status && pattern.test(error.message));
}
const doc = (name: string, tabId: string, posX = 0, posY = 0) => createDocument({ name, content: `# ${name}`, tabId, posX, posY }).session_id;
const onSpace = (tabId: string) => listDocFolders().filter((f: any) => f.tab_id === tabId);

async function main() {
  getDb();
  const tab = createTab('Docs space');
  const other = createTab('Other space');
  const writer = createSession({ name: 'Writer', tabId: tab.id, posX: 0, posY: 0 });
  const d1 = doc('One', tab.id, 400, 0);
  const d2 = doc('Two', tab.id, 400, 200);
  const d3 = doc('Three', tab.id, 400, 400);
  const far = doc('Far', other.id);
  for (const id of [d1, d2, d3]) createContextLink(writer.id, id, 'summary');

  // Create, defaults and checks.
  const plain = createDocFolder({ tabId: tab.id, posX: 900, posY: 100 });
  assert.equal(plain.name, 'Folder 1');
  assert.equal(plain.auto_file, false, 'no owner, so it cannot collect');
  rejects(() => createDocFolder({ tabId: tab.id, name: '   ' }), 400, /name/);
  rejects(() => createDocFolder({ tabId: 'nope' }), 404, /Space/);
  rejects(() => createDocFolder({ tabId: other.id, ownerSessionId: writer.id }), 400, /same space/);
  rejects(() => createDocFolder({ tabId: tab.id, ownerSessionId: d1 }), 404, /session/);
  rejects(() => updateDocFolder(plain.id, { autoFile: true }), 400, /belongs to a session/);

  // Filing: docs only, same space only, one folder at a time.
  fileDocuments(plain.id, [d1, d2, d1]);
  assert.deepEqual(getDocFolder(plain.id).document_ids, [d1, d2]);
  rejects(() => fileDocuments(plain.id, [writer.id]), 404, /Markdown/);
  rejects(() => fileDocuments(plain.id, [far]), 400, /same space/);
  rejects(() => fileDocuments(plain.id, 'x'), 400, /list/);
  const second = createDocFolder({ tabId: tab.id, name: '  Second   one ' });
  assert.equal(second.name, 'Second one');
  fileDocuments(second.id, [d2]);
  assert.deepEqual(getDocFolder(plain.id).document_ids, [d1]);
  assert.deepEqual(getDocFolder(second.id).document_ids, [d2]);
  assert.deepEqual([...filedDocumentIds()].sort(), [d1, d2].sort());

  // Folders are map-only: the links stay on the documents.
  const links = getDb().prepare('SELECT COUNT(*) AS n FROM context_links WHERE source_session_id = ?').get(writer.id) as any;
  assert.equal(links.n, 3);

  // Taking out stands the doc beside the folder.
  const out = takeOutDocument(d1);
  assert.equal(out.folderId, plain.id);
  assert.equal(getSession(d1).position_x, 900 + 260 + 60);
  assert.equal(getSession(d1).position_y, 100);
  rejects(() => takeOutDocument(d1), 404, /not in a folder/);

  // Deleting a folder keeps its documents and lays them out where it stood.
  updateDocFolder(second.id, { posX: 50, posY: 60, name: 'Renamed' });
  assert.deepEqual(deleteDocFolder(second.id).documentIds, [d2]);
  assert.ok(getSession(d2), 'document survives');
  assert.deepEqual([getSession(d2).position_x, getSession(d2).position_y], [50, 60]);
  rejects(() => getDocFolder(second.id), 404, /not found/);

  // Gather: makes "<name> docs" beside the session, files loose docs, then collects new ones.
  const gathered = gatherSessionDocuments(writer.id);
  assert.equal(gathered.created, true);
  assert.equal(gathered.folder.name, 'Writer docs');
  assert.equal(gathered.folder.owner_name, 'Writer');
  assert.equal(gathered.folder.auto_file, true);
  assert.deepEqual(gathered.folder.document_ids, [d1, d2, d3]);
  const d4 = doc('Four', tab.id);
  assert.equal(autoFileDocument(writer.id, d4), gathered.folder.id);
  assert.ok(getDocFolder(gathered.folder.id).document_ids.includes(d4));
  updateDocFolder(gathered.folder.id, { autoFile: false });
  const d5 = doc('Five', tab.id);
  assert.equal(autoFileDocument(writer.id, d5), null);
  const again = gatherSessionDocuments(writer.id);
  assert.equal(again.created, false);
  assert.equal(again.folder.id, gathered.folder.id);
  assert.equal(again.folder.auto_file, true);
  assert.equal(again.filed, 0, 'd5 has no link to the writer');
  rejects(() => gatherSessionDocuments(d1), 404, /Session/);

  // New cards placed beside a session skip spots of filed (hidden) documents.
  // New cards beside a session reuse spots of filed (hidden) docs but step around folder cards.
  const spot = nodePositionBeside(getSession(writer.id));
  assert.deepEqual([spot.posX, spot.posY], [340, 0]);
  updateDocFolder(gathered.folder.id, { posX: 340, posY: 0 });
  assert.ok(nodePositionBeside(getSession(writer.id)).posY >= 220, 'the folder card is skipped');

  // A filed document moved to another space leaves the folder.
  moveSessionToTab(d3, other.id);
  assert.ok(!getDocFolder(gathered.folder.id).document_ids.includes(d3));
  assert.ok(!filedDocumentIds().has(d3));
  moveSessionToTab(d3, tab.id);

  // Deleting a document removes it from its folder; deleting the owner keeps the folder.
  deleteSession(d4);
  assert.ok(!getDocFolder(gathered.folder.id).document_ids.includes(d4));

  // Copy project keeps folders, owners and contents.
  const copy = copyProject(tab.id, 'Docs copy');
  const copied = onSpace(copy.tab.id);
  assert.deepEqual(copied.map((f: any) => [f.name, f.document_ids.length]).sort(), [['Folder 1', 0], ['Writer docs', 3]]);
  const copiedWriter = copied.find((f: any) => f.name === 'Writer docs');
  assert.equal(copiedWriter.owner_name, 'Writer');
  assert.notEqual(copiedWriter.owner_session_id, writer.id);
  assert.equal(copiedWriter.auto_file, true);

  // Export and import keep folders; folders whose documents were left out are dropped.
  const file = JSON.parse(JSON.stringify(await exportSpace(tab.id)));
  assert.equal(file.doc_folders.length, 2);
  assert.equal(summarizeSpaceFile(readSpaceFile(file).file).counts.doc_folders, 2);
  const imported = await importSpace(file, { name: 'Imported docs' });
  const importedFolders = onSpace(imported.tab.id);
  assert.deepEqual(importedFolders.map((f: any) => [f.name, f.document_ids.length]).sort(), [['Folder 1', 0], ['Writer docs', 3]]);
  const only = JSON.parse(JSON.stringify(await exportSpace(tab.id, { exclude: [d1, d2, d3, d5] })));
  assert.deepEqual(only.doc_folders.map((f: any) => f.name), ['Folder 1'], 'the empty folder stays, the emptied one goes');
  const bad = JSON.parse(JSON.stringify(file));
  bad.doc_folders = [{ name: 'Broken', document_keys: ['nope', 42], owner_key: 'zzz', position_x: 'x' }, 'junk', { name: '' }];
  const badImport = await importSpace(bad, { name: 'Bad folders' });
  assert.deepEqual(onSpace(badImport.tab.id).map((f: any) => [f.name, f.document_ids.length, f.owner_session_id, f.position_x]), [['Broken', 0, null, 0]]);
  const old = JSON.parse(JSON.stringify(file));
  delete old.doc_folders;
  const oldImport = await importSpace(old, { name: 'Old file' });
  assert.deepEqual(onSpace(oldImport.tab.id), []);

  // Closing a space with "move" takes its folders along; deleting the owner clears it.
  const closing = createTab('Closing space');
  const owner = createSession({ name: 'Owner', tabId: closing.id });
  const kept = doc('Kept', closing.id);
  createContextLink(owner.id, kept, 'summary');
  const moved = gatherSessionDocuments(owner.id).folder;
  const result = closeTab(closing.id, 'move', getSessionIdsOnTab(closing.id), []);
  assert.ok(!('error' in result), JSON.stringify(result));
  assert.equal(getDocFolder(moved.id).tab_id, getGeneralTabId());
  assert.deepEqual(getDocFolder(moved.id).document_ids, [kept]);
  deleteSession(owner.id);
  assert.equal(getDocFolder(moved.id).owner_session_id, null);
  assert.equal(getDocFolder(moved.id).auto_file, false);

  // Deleting a space deletes its folders, not other spaces' folders.
  const gone = createTab('Gone space');
  const goneFolder = createDocFolder({ tabId: gone.id });
  getDb().prepare('DELETE FROM tabs WHERE id = ?').run(gone.id);
  rejects(() => getDocFolder(goneFolder.id), 404, /not found/);
  assert.ok(getDocFolder(plain.id));

  console.log('doc folders tests passed');
}

main().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch((error) => {
  console.error(error);
  process.exit(1);
});
