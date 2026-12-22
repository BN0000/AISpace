import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import express from 'express';
import Database from 'better-sqlite3';
import type { Review, ReviewExecutor } from '../src/reviews/session-reviews';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicp-markdown-test-')));
process.env.HOME = root;
process.env.COPILOT_HOME = path.join(root, '.copilot');
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'app.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'workspaces');
process.env.CLI_MANAGER_FLOW_DIR = path.join(root, 'flows');
process.env.COPILOT_SESSION_STORE_PATH = path.join(root, 'missing-copilot.db');
const { getDb, closeDb } = require('../src/db/db') as typeof import('../src/db/db');
const { createSession, getSession, forkSession } = require('../src/nodes/sessions/sessions') as typeof import('../src/nodes/sessions/sessions');
const {
  createDocument, getDocument, saveDocument, prepareDocumentFile, reloadDocumentFile, documentsRouter,
} = require('../src/nodes/documents/documents') as typeof import('../src/nodes/documents/documents');
const { createReview, getReview, saveReviewDraft, sessionReviewsRouter } = require('../src/reviews/session-reviews') as typeof import('../src/reviews/session-reviews');
const { writeReviewFile } = require('../src/reviews/review-files') as typeof import('../src/reviews/review-files');
const { managedMarkdownPath, readManagedMarkdown, writeManagedMarkdown, openManagedMarkdown } = require('../src/nodes/documents/markdown-files') as typeof import('../src/nodes/documents/markdown-files');
const { createContextLink, getIncomingLinks } = require('../src/relationships/context') as typeof import('../src/relationships/context');
const { createTab } = require('../src/projects/tabs') as typeof import('../src/projects/tabs');
const { copyProject, saveProjectTemplate, createProjectFromTemplate } = require('../src/projects/project-templates') as typeof import('../src/projects/project-templates');
const { createFlow, addFlowNode, buildAgentFlowCopilotArgs } = require('../src/automation/agent-flows') as typeof import('../src/automation/agent-flows');
let calls = 0;
const prompts: string[] = [];
const execute: ReviewExecutor = async (prompt) => {
  calls++; prompts.push(prompt);
  const targets = prompt.match(/^Target comment IDs: (.+)$/m);
  return targets
    ? JSON.stringify({ replies: (JSON.parse(targets[1]) as string[]).map((commentId) => ({ commentId, text: `Explanation ${calls}` })) })
    : '# Revised design\nKeep explicit approval before applying changes.';
};
const app = express();
app.use(express.json());
app.use('/api/documents', documentsRouter());
app.use('/api/sessions/:id/reviews', sessionReviewsRouter(execute, undefined, () => '{"allowed_context":"permitted fixture"}'));
const server = app.listen(0, '127.0.0.1');
let base = '';
let count = 0;
async function check(name: string, run: () => void | Promise<void>) {
  await run(); console.log(`  PASS  ${name}`); count++;
}
async function request<T>(url: string, value?: unknown, method = 'POST'): Promise<{ status: number; body: T }> {
  const response = await fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json' }, body: value === undefined ? undefined : JSON.stringify(value),
  });
  return { status: response.status, body: await response.json() as T };
}
async function finish(sessionId: string, reviewId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const review = getReview(sessionId, reviewId);
    if (review.rounds.every((round) => round.state !== 'running')) return review;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Review did not finish');
}
function setSlot(text: string, key: string, value: string): string {
  const nonce = text.match(/<!-- ag:([a-f0-9-]+):note:start -->/)?.[1];
  assert.ok(nonce);
  const start = `<!-- ag:${nonce}:${key}:start -->\n`, end = `\n<!-- ag:${nonce}:${key}:end -->`;
  const from = text.indexOf(start), to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, key);
  return text.slice(0, from + start.length) + value + text.slice(to);
}
async function main() {
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;
  let document = createDocument({ name: 'Design', content: '# Design\nKeep the original.\nRequire approval.' });
  await check('creates non-runnable Markdown graph objects, validates imports, and protects concurrent saves', async () => {
    const session = getSession(document.session_id)!;
    assert.equal(session.kind, 'document');
    assert.equal(session.copilot_session_id, null);
    assert.equal(session.document?.line_count, 3);
    const review = await createReview(session.id);
    assert.equal(review.source_kind, 'document');
    assert.equal(review.copilot_session_id, null);
    assert.equal(review.rounds[0].content, document.content);
    document = saveDocument(session.id, { content: document.content + '\nPreserve history.', version: document.version });
    assert.throws(() => saveDocument(session.id, { content: 'stale', version: document.version - 1 }), /changed elsewhere/);
    assert.equal(getReview(session.id, review.id).rounds[0].content, '# Design\nKeep the original.\nRequire approval.');
    assert.throws(() => createDocument({ name: 'Binary', content: '\0' }), /binary/);
    assert.throws(() => createDocument({ name: 'Too big', content: 'x'.repeat(65537) }), /64 KB/);
    assert.throws(() => forkSession(session.id), /cannot be forked/);
    assert.throws(() => buildAgentFlowCopilotArgs(session, 'run'), /cannot run/);
    const flow = createFlow(session.tab_id!, 'Non-runtime check', '');
    assert.throws(() => addFlowNode(flow.id, { sessionId: session.id, name: 'MD', role: 'worker' }), /must use a session/);
    const peer = createSession('Peer');
    assert.throws(() => createContextLink(document.session_id, peer.id, 'worktree'), /not Git worktrees/);
    createContextLink(document.session_id, peer.id, 'full_history');
    assert.equal(getIncomingLinks(peer.id)[0].source_kind, 'document');
    createContextLink(document.session_id, peer.id, 'boundary');
    assert.equal(getIncomingLinks(peer.id).length, 0);
    assert.equal(calls, 0);
  });
  await check('round-trips an editable document file, preserves conflicting local edits, and backs up explicit replacement', () => {
    document = prepareDocumentFile(document.session_id);
    const file = document.local_file!.path;
    fs.writeFileSync(file, '# Local design\nChanged in an editor.');
    document = reloadDocumentFile(document.session_id);
    assert.equal(document.content, '# Local design\nChanged in an editor.');
    document = saveDocument(document.session_id, { content: '# Saved design\nChanged in the app.', version: document.version });
    assert.equal(fs.readFileSync(file, 'utf8'), document.content);
    fs.writeFileSync(file, '# Unimported local edits');
    document = saveDocument(document.session_id, { content: '# Another saved version', version: document.version });
    assert.match(document.local_file!.error!, /local file has edits/);
    assert.equal(fs.readFileSync(file, 'utf8'), '# Unimported local edits');
    assert.throws(() => reloadDocumentFile(document.session_id), /Both the document and local file changed/);
    document = prepareDocumentFile(document.session_id, true);
    const backups = fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith('document-backup-'));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(file), backups[0]), 'utf8'), '# Unimported local edits');
    fs.unlinkSync(file);
    assert.throws(() => reloadDocumentFile(document.session_id), /missing/);
    document = prepareDocumentFile(document.session_id, true);
    assert.equal(fs.readFileSync(file, 'utf8'), document.content);
    assert.equal(calls, 0, 'file edits never start AI');
  });
  let review = await createReview(document.session_id);
  const reviewBase = `/api/sessions/${document.session_id}/reviews/${review.id}`;
  const roundUrl = () => `${reviewBase}/rounds/${review.rounds[0].id}`;
  await check('imports marked line comments and guidance without modifying source text or starting AI', async () => {
    review = (await request<Review>(`${roundUrl()}/file`, { version: review.rounds[0].version })).body;
    const file = review.rounds[0].local_file!.path;
    let text = fs.readFileSync(file, 'utf8');
    text = setSlot(text, 'new-comments', '### Line 1\nIs approval explicit?');
    text = setSlot(text, 'note', 'Keep the design concise.');
    fs.writeFileSync(file, text);
    const imported = await request<Review>(`${roundUrl()}/file/reload`, { version: review.rounds[0].version });
    assert.equal(imported.status, 200);
    review = imported.body;
    assert.equal(review.rounds[0].comments[0].text, 'Is approval explicit?');
    assert.equal(review.rounds[0].note, 'Keep the design concise.');
    assert.equal(getDocument(document.session_id).content, document.content);
    assert.equal(calls, 0);
    const again = await request<Review>(`${roundUrl()}/file/reload`, { version: review.rounds[0].version });
    assert.equal(again.body.rounds[0].comments.length, 1, 'reloading does not duplicate imported comments');
    review = again.body;
  });
  await check('AI replies write back to the file, follow-ups remain threaded, and history cannot be rewritten', async () => {
    assert.equal((await request(`${roundUrl()}/discuss`, review.rounds[0])).status, 202);
    review = await finish(document.session_id, review.id);
    const round = review.rounds[0], file = round.local_file!.path, comment = round.comments[0];
    assert.equal(comment.replies![0].text, 'Explanation 1');
    assert.match(fs.readFileSync(file, 'utf8'), /Explanation 1/);
    assert.match(prompts[0], /permitted fixture/);
    assert.match(prompts[0], /whole document/);
    const canonical = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, canonical.replace('Explanation 1', 'Forged history'));
    const forged = await request<{ error: string }>(`${roundUrl()}/file/reload`, { version: round.version });
    assert.equal(forged.status, 409);
    assert.match(forged.body.error, /history was edited/);
    assert.equal(getReview(document.session_id, review.id).rounds[0].comments[0].replies!.length, 1);
    fs.writeFileSync(file, setSlot(setSlot(canonical, `reply-${comment.id}`, 'Who gives approval?'), `state-${comment.id}`, 'resolved'));
    const imported = await request<Review>(`${roundUrl()}/file/reload`, { version: round.version });
    assert.equal(imported.status, 200);
    review = imported.body;
    assert.equal(review.rounds[0].comments[0].replies![1].role, 'user');
    assert.equal(review.rounds[0].comments[0].resolved, false, 'a follow-up reopens a thread');
    assert.equal(calls, 1);
    assert.equal((await request(`${roundUrl()}/discuss`, review.rounds[0])).status, 202);
    review = await finish(document.session_id, review.id);
    assert.equal(review.rounds[0].comments[0].replies!.length, 3);
    assert.match(fs.readFileSync(file, 'utf8'), /Explanation 2/);
    assert.equal(getDocument(document.session_id).content, document.content);
  });
  await check('rejects invalid anchors and duplicate markers atomically and preserves UI/file conflicts for explicit reconciliation', async () => {
    const file = review.rounds[0].local_file!.path, canonical = fs.readFileSync(file, 'utf8');
    const original = getReview(document.session_id, review.id);
    for (const invalid of [
      setSlot(canonical, 'new-comments', '### Line 999\nOutside the document.'),
      canonical + canonical.match(/<!-- ag:[a-f0-9-]+:note:start -->/)![0],
      canonical.replace(original.rounds[0].content, '# Edited reference'),
    ]) {
      fs.writeFileSync(file, invalid);
      assert.ok((await request(`${roundUrl()}/file/reload`, { version: original.rounds[0].version })).status >= 400);
      assert.deepEqual(getReview(document.session_id, review.id).rounds[0].comments, original.rounds[0].comments);
    }
    const local = setSlot(canonical, 'note', 'Unsynced local guidance');
    fs.writeFileSync(file, local);
    review = (await request<Review>(roundUrl(), { ...review.rounds[0], note: 'Saved UI guidance' }, 'PUT')).body;
    assert.match(review.rounds[0].local_file!.error!, /local file has edits/);
    assert.equal(fs.readFileSync(file, 'utf8'), local);
    assert.equal((await request(`${roundUrl()}/file/reload`, { version: review.rounds[0].version })).status, 409);
    review = (await request<Review>(`${roundUrl()}/file`, { version: review.rounds[0].version, replace: true })).body;
    const backups = fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith('review-backup-'));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(file), backups[0]), 'utf8'), local);
    assert.match(fs.readFileSync(file, 'utf8'), /Saved UI guidance/);
    assert.equal((await request(`${roundUrl()}/file`, undefined)).status, 400);
    assert.equal(calls, 2);
  });
  await check('keeps AI revisions separate until explicitly applied and rejects stale source and stale apply requests', async () => {
    assert.equal((await request(`${roundUrl()}/iterate`, review.rounds[0])).status, 202);
    review = await finish(document.session_id, review.id);
    assert.equal(review.rounds.length, 2);
    assert.equal(getDocument(document.session_id).content, document.content);
    const revised = review.rounds[1];
    const url = `${reviewBase}/rounds/${revised.id}/apply-document`;
    const value = { version: revised.version, documentVersion: review.document_version };
    const applied = await request<Review>(url, value);
    assert.equal(applied.status, 200);
    assert.equal(getDocument(document.session_id).content, revised.content);
    assert.equal(getReview(document.session_id, review.id).rounds[0].content, document.content);
    assert.equal((await request(url, value)).status, 409);
    document = getDocument(document.session_id);
    document = saveDocument(document.session_id, { content: '# Newer human edit', version: document.version });
    assert.equal((await request(url, { version: revised.version, documentVersion: applied.body.document_version })).status, 409);
    assert.equal(getDocument(document.session_id).content, '# Newer human edit');
  });
  await check('copies Markdown content and graph links into fresh projects and templates without copying local-file identities', () => {
    const tab = createTab('Document project');
    const source = createDocument({ name: 'Design source', content: '# Copied design', tabId: tab.id });
    prepareDocumentFile(source.session_id);
    const peer = createSession({ name: 'Architect', tabId: tab.id });
    createContextLink(source.session_id, peer.id, 'full_history');
    const template = saveProjectTemplate(tab.id, 'Design template');
    for (const cloned of [copyProject(tab.id, 'Copied project'), createProjectFromTemplate(template.id, 'Template project')]) {
      const rows = getDb().prepare("SELECT id FROM sessions WHERE tab_id = ? AND kind = 'document'").all(cloned.tab.id) as { id: string }[];
      assert.equal(rows.length, 1);
      const copy = getDocument(rows[0].id);
      assert.notEqual(copy.session_id, source.session_id);
      assert.equal(copy.content, source.content);
      assert.equal(copy.local_file, null);
      assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM context_links WHERE source_session_id = ?').get(copy.session_id) as { n: number }).n, 1);
    }
  });
  await check('rejects symlinks, hardlinks, binary, oversized and special files and reports native-editor failures without losing the saved file', async () => {
    const file = managedMarkdownPath(randomUUID());
    const target = path.join(root, 'outside.md');
    fs.symlinkSync(target, file);
    assert.throws(() => writeManagedMarkdown(file, 'never overwrite a broken link', null), /already exists/);
    assert.ok(fs.lstatSync(file).isSymbolicLink());
    fs.writeFileSync(target, 'outside');
    assert.throws(() => readManagedMarkdown(file), /safely open/);
    fs.unlinkSync(file);
    fs.linkSync(target, file);
    assert.throws(() => readManagedMarkdown(file), /regular, unlinked/);
    fs.unlinkSync(file);
    fs.writeFileSync(file, Buffer.from([0xc3, 0x28]));
    assert.throws(() => readManagedMarkdown(file), /UTF-8/);
    fs.writeFileSync(file, Buffer.alloc(1024 * 1024 + 1));
    assert.throws(() => readManagedMarkdown(file), /1 MB/);
    fs.unlinkSync(file);
    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [file]);
      assert.throws(() => readManagedMarkdown(file), /regular, unlinked/);
      fs.unlinkSync(file);
    }
    writeManagedMarkdown(file, '# Saved file', null);
    const previousPath = process.env.PATH;
    try {
      process.env.PATH = path.join(root, 'no-editor');
      await assert.rejects(() => openManagedMarkdown(file), /default editor could not open/);
      assert.equal(fs.readFileSync(file, 'utf8'), '# Saved file');
    } finally { process.env.PATH = previousPath; }
    assert.throws(() => managedMarkdownPath('../outside'), /Invalid/);
  });
  await check('follows a repository file on disk or on its remote branch, stays read-only, and never changes the checkout', async () => {
    const { syncDocumentSource, stopAllDocumentSources, setDocumentSourceListener } = require('../src/nodes/documents/document-sources') as typeof import('../src/nodes/documents/document-sources');
    const changed: string[] = [];
    setDocumentSourceListener((id) => changed.push(id));
    const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, {
      cwd, encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'f@x', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'f@x' },
    });
    const remote = path.join(root, 'specs-remote.git');
    const clone = path.join(root, 'specs');
    const other = path.join(root, 'specs-other');
    gitIn(root, 'init', '--quiet', '--bare', '-b', 'main', remote);
    gitIn(root, 'clone', '--quiet', remote, clone);
    fs.mkdirSync(path.join(clone, 'docs'));
    const file = path.join(clone, 'docs', 'spec.md');
    fs.writeFileSync(file, '# Spec v1\n');
    gitIn(clone, 'add', '.');
    gitIn(clone, 'commit', '--quiet', '-m', 'v1');
    gitIn(clone, 'push', '--quiet', 'origin', 'HEAD:main');

    const working = createDocument({ name: 'Followed spec', content: '' });
    let response = await request<{ document: { content: string; source: { mode: string; commit: string | null } } }>(
      `/api/documents/${working.session_id}/source`, { path: file, mode: 'working' });
    assert.equal(response.status, 200);
    assert.equal(response.body.document.content, '# Spec v1\n');
    assert.equal(response.body.document.source.mode, 'working');
    assert.ok(response.body.document.source.commit);
    fs.writeFileSync(file, '# Spec v2 (local edit)\n');
    assert.equal(await syncDocumentSource(working.session_id), true);
    assert.equal(getDocument(working.session_id).content, '# Spec v2 (local edit)\n');
    assert.ok(changed.includes(working.session_id));
    assert.throws(() => saveDocument(working.session_id, { content: '# Edited here', version: getDocument(working.session_id).version }), /follows/);
    saveDocument(working.session_id, { content: getDocument(working.session_id).content, version: getDocument(working.session_id).version, name: 'Renamed spec' });
    assert.equal(getDocument(working.session_id).name, 'Renamed spec');
    assert.equal((await request(`/api/documents/${working.session_id}/file`, { replace: true })).status, 409);

    const remoteDoc = createDocument({ name: 'Remote spec', content: '' });
    response = await request(`/api/documents/${remoteDoc.session_id}/source`, { path: file, mode: 'remote' });
    assert.equal(response.status, 200);
    assert.equal(response.body.document.content, '# Spec v1\n', 'remote mode reads the pushed version, not local edits');
    gitIn(root, 'clone', '--quiet', remote, other);
    fs.writeFileSync(path.join(other, 'docs', 'spec.md'), '# Spec v3 (pushed by a teammate)\n');
    gitIn(other, 'commit', '--quiet', '-am', 'v3');
    gitIn(other, 'push', '--quiet', 'origin', 'HEAD:main');
    const before = gitIn(clone, 'rev-parse', 'HEAD');
    assert.equal(await syncDocumentSource(remoteDoc.session_id), true);
    assert.equal(getDocument(remoteDoc.session_id).content, '# Spec v3 (pushed by a teammate)\n');
    assert.equal(gitIn(clone, 'rev-parse', 'HEAD'), before, 'the checkout is not moved');
    assert.equal(fs.readFileSync(file, 'utf8'), '# Spec v2 (local edit)\n', 'local edits are untouched');

    fs.rmSync(file);
    assert.equal(await syncDocumentSource(working.session_id), false);
    assert.match(getDocument(working.session_id).source!.error!, /moved or deleted/);
    assert.equal(getDocument(working.session_id).content, '# Spec v2 (local edit)\n', 'the last synced text is kept');
    assert.equal((await request(`/api/documents/${working.session_id}/source`, { path: path.join(root, 'nope.txt') })).status, 400);
    response = await request(`/api/documents/${working.session_id}/source`, undefined, 'DELETE');
    assert.equal(response.status, 200);
    assert.equal(response.body.document.source, null);
    saveDocument(working.session_id, { content: '# Editable again', version: getDocument(working.session_id).version });
    stopAllDocumentSources();
  });
  await check('migrates existing non-null answer reviews without losing rounds, reply history or linked feedback files', () => {
    const old = createSession('Legacy answer');
    const id = randomUUID(), roundId = randomUUID(), created = new Date().toISOString();
    getDb().prepare('INSERT INTO session_reviews (id, session_id, copilot_session_id, question, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, old.id, randomUUID(), 'Legacy question', created);
    getDb().prepare('INSERT INTO session_review_rounds (id, review_id, position, content, created_at) VALUES (?, ?, 1, ?, ?)')
      .run(roundId, id, 'Legacy answer', created);
    const saved = saveReviewDraft(old.id, id, roundId, { version: 0, comments: [{ id: 'legacy', line: 1, text: 'Keep history' }], note: '' });
    getDb().prepare('UPDATE session_review_rounds SET comments = ? WHERE id = ?').run(JSON.stringify([{
      ...saved.rounds[0].comments[0], replies: [{ id: randomUUID(), role: 'assistant', text: 'Preserved legacy reply', created_at: created }],
    }]), roundId);
    writeReviewFile(old.id, getReview(old.id, id).rounds[0]);
    const expected = getReview(old.id, id);
    const file = fs.readFileSync(expected.rounds[0].local_file!.path, 'utf8');
    closeDb();
    const legacy = new Database(process.env.CLI_MANAGER_DB_PATH!);
    legacy.pragma('foreign_keys = OFF');
    legacy.exec(`
      CREATE TABLE legacy_reviews (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        copilot_session_id TEXT NOT NULL, question TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO legacy_reviews SELECT id, session_id, copilot_session_id, question, created_at
        FROM session_reviews WHERE copilot_session_id IS NOT NULL;
      DELETE FROM session_review_rounds WHERE review_id NOT IN (SELECT id FROM legacy_reviews);
      DELETE FROM review_round_files WHERE round_id NOT IN (SELECT id FROM session_review_rounds);
      DELETE FROM session_review_runs WHERE round_id NOT IN (SELECT id FROM session_review_rounds);
      DROP TABLE session_reviews;
      ALTER TABLE legacy_reviews RENAME TO session_reviews;
    `);
    legacy.close();
    const migrated = JSON.parse(execFileSync(process.execPath, ['--require', 'tsx/cjs', '-e', `
      const { getDb, closeDb } = require('./src/db/db');
      const { getReview } = require('./src/reviews/session-reviews');
      const review = getReview(${JSON.stringify(old.id)}, ${JSON.stringify(id)});
      process.stdout.write(JSON.stringify({
        review, foreignKeys: getDb().pragma('foreign_keys', { simple: true }), checks: getDb().pragma('foreign_key_check'),
      }));
      closeDb();
    `], { encoding: 'utf8' })) as { review: Review; foreignKeys: number; checks: unknown[] };
    assert.deepEqual(migrated.review, expected);
    assert.equal(fs.readFileSync(expected.rounds[0].local_file!.path, 'utf8'), file);
    assert.equal(migrated.foreignKeys, 1);
    assert.deepEqual(migrated.checks, []);
  });
  console.log(`\n${count} Markdown document and file-sync checks passed.`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});
