import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDb } from '../db/db';
import type { ReviewRound, ReviewComment } from './session-reviews';
import {
  managedMarkdownPath, readManagedMarkdown, writeManagedMarkdown, MarkdownFileError,
} from '../nodes/documents/markdown-files';

interface FileLink {
  round_id: string;
  nonce: string;
  template: string;
  file_hash: string;
  base_version: number;
  error: string | null;
}

function linkFor(roundId: string): FileLink | undefined {
  return getDb().prepare('SELECT * FROM review_round_files WHERE round_id = ?').get(roundId) as FileLink | undefined;
}

export function reviewFileInfo(sessionId: string, roundId: string) {
  const link = linkFor(roundId);
  return link ? { path: managedMarkdownPath(sessionId, roundId), error: link.error, version: link.base_version } : null;
}

function renderFile(round: ReviewRound, nonce: string): string {
  const slot = (key: string, text = '') => `<!-- ag:${nonce}:${key}:start -->\n${text}\n<!-- ag:${nonce}:${key}:end -->`;
  return [
    '# Review feedback', '',
    `Revision: ${round.position} | Saved version: ${round.version}`, '',
    'Edit only the marked comment, follow-up, state, and general-feedback blocks.',
    'Save, then choose "Reload from file" in Review. Saving this file never starts AI.',
    'Adding a follow-up reopens its discussion, even if its state block says resolved.',
    'Keep reference text, AI replies, headings, and marker lines unchanged.', '',
    '## Reviewed text (reference)', '', round.content, '',
    '## Discussions', '',
    ...round.comments.flatMap((comment) => [
      `### Line ${comment.line}`, '', `Comment: ${comment.id}`, '', '**You**', '',
      comment.replies?.length ? comment.text : slot(`comment-${comment.id}`, comment.text),
      ...(comment.replies ?? []).flatMap((reply) => [
        '', `**${reply.role === 'assistant' ? 'AI' : 'You'}**`, '', reply.text,
      ]),
      '', 'State: use `open` or `resolved`.', '', slot(`state-${comment.id}`, comment.resolved ? 'resolved' : 'open'),
      '', '**Your next reply** (leave empty if none)', '', slot(`reply-${comment.id}`), '',
    ]),
    '## New line comments', '',
    'Inside this block, start each new comment with `### Line N` and put its text below. Leave empty if none.', '',
    slot('new-comments'), '',
    '## General feedback', '', slot('note', round.note), '',
  ].join('\n');
}

function extractSlots(content: string, template: string, nonce: string): Map<string, string> {
  const starts = [...template.matchAll(new RegExp(`<!-- ag:${nonce}:([a-zA-Z0-9-]+):start -->`, 'g'))];
  const normalize = (text: string) => text.replace(/\r\n/g, '\n');
  const extract = (text: string) => {
    let skeleton = normalize(text);
    const values = new Map<string, string>();
    for (const match of starts) {
      const key = match[1];
      const start = `<!-- ag:${nonce}:${key}:start -->`;
      const end = `<!-- ag:${nonce}:${key}:end -->`;
      const from = skeleton.indexOf(start);
      const to = skeleton.indexOf(end, from + start.length);
      if (from < 0 || to < from || skeleton.indexOf(start, from + start.length) >= 0
        || skeleton.indexOf(end, to + end.length) >= 0) {
        throw new MarkdownFileError(400, 'A review marker is missing or duplicated. Restore its marker lines before reloading.');
      }
      values.set(key, skeleton.slice(from + start.length, to).replace(/^\n/, '').replace(/\n$/, ''));
      skeleton = skeleton.slice(0, from + start.length) + `\n[${key}]\n` + skeleton.slice(to);
    }
    return { skeleton, values };
  };
  const actual = extract(content);
  if (actual.skeleton !== extract(template).skeleton) {
    throw new MarkdownFileError(409, 'Reference text or review history was edited. Only marked feedback blocks can be imported.');
  }
  return actual.values;
}

export function writeReviewFile(sessionId: string, round: ReviewRound, replace = false): void {
  const previous = linkFor(round.id);
  const nonce = randomUUID();
  const file = managedMarkdownPath(sessionId, round.id);
  let expected = previous?.file_hash ?? null;
  if (replace) {
    expected = null;
    if (fs.existsSync(file)) {
      const local = readManagedMarkdown(file);
      writeManagedMarkdown(path.join(path.dirname(file), `review-backup-${randomUUID()}.md`), local.content, null);
      expected = local.hash;
    }
  }
  const template = renderFile(round, nonce);
  const hash = writeManagedMarkdown(file, template, expected);
  getDb().prepare(`INSERT INTO review_round_files (round_id, nonce, template, file_hash, base_version)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(round_id) DO UPDATE SET
    nonce = excluded.nonce, template = excluded.template, file_hash = excluded.file_hash,
    base_version = excluded.base_version, error = NULL`).run(round.id, nonce, template, hash, round.version);
}

export function syncReviewFile(sessionId: string, round: ReviewRound): void {
  if (!linkFor(round.id)) return;
  try { writeReviewFile(sessionId, round); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[review] Local feedback file was not updated:', message);
    getDb().prepare('UPDATE review_round_files SET error = ? WHERE round_id = ?').run(message, round.id);
  }
}

export function readReviewFile(sessionId: string, round: ReviewRound): {
  comments: ReviewComment[]; note: string; replies: { id: string; text: string }[];
  states: { id: string; resolved: boolean }[]; hash: string;
} {
  const link = linkFor(round.id);
  if (!link) throw new MarkdownFileError(409, 'Link a local feedback file first');
  if (link.base_version !== round.version) {
    throw new MarkdownFileError(409, 'Both Review and the local file changed. Merge your edits in Review, then replace the file; a backup will be kept.');
  }
  const local = readManagedMarkdown(managedMarkdownPath(sessionId, round.id));
  const slots = extractSlots(local.content, link.template, link.nonce);
  const comments = round.comments.map((comment) => ({
    ...comment, text: slots.get(`comment-${comment.id}`) ?? comment.text,
  }));
  const replies: { id: string; text: string }[] = [];
  const states: { id: string; resolved: boolean }[] = [];
  for (const comment of comments) {
    const state = slots.get(`state-${comment.id}`)?.trim();
    if (state !== 'open' && state !== 'resolved') throw new MarkdownFileError(400, 'A discussion state must be open or resolved.');
    if ((state === 'resolved') !== !!comment.resolved) states.push({ id: comment.id, resolved: state === 'resolved' });
    const text = slots.get(`reply-${comment.id}`)?.trim();
    if (text) replies.push({ id: comment.id, text });
  }
  const additions = slots.get('new-comments')?.trim() ?? '';
  if (additions) {
    const headings = [...additions.matchAll(/^### Line ([1-9]\d*)[ \t]*$/gm)];
    if (!headings.length || additions.slice(0, headings[0].index).trim()) {
      throw new MarkdownFileError(400, 'Start each new comment with "### Line N", followed by its text.');
    }
    for (let index = 0; index < headings.length; index++) {
      const heading = headings[index];
      const text = additions.slice(heading.index! + heading[0].length, headings[index + 1]?.index).trim();
      comments.push({ id: randomUUID(), line: Number(heading[1]), text });
    }
  }
  return { comments, note: slots.get('note') ?? '', replies, states, hash: local.hash };
}

export function acceptImportedFile(roundId: string, hash: string): void {
  getDb().prepare('UPDATE review_round_files SET file_hash = ? WHERE round_id = ?').run(hash, roundId);
}
