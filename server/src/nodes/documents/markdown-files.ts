import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { getWorkspaceDir } from '../sessions/session-workspace';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE = 1024 * 1024;
export class MarkdownFileError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function markdownHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function managedMarkdownPath(sessionId: string, roundId?: string): string {
  if (!ID.test(sessionId) || roundId !== undefined && !ID.test(roundId)) {
    throw new MarkdownFileError(400, 'Invalid document or review identity');
  }
  const root = path.dirname(getWorkspaceDir(sessionId));
  fs.mkdirSync(root, { recursive: true });
  let directory = fs.realpathSync(root);
  for (const part of [sessionId, '.markdown', ...(roundId ? [roundId] : [])]) {
    directory = path.join(directory, part);
    if (!fs.existsSync(directory)) fs.mkdirSync(directory);
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory) {
      throw new MarkdownFileError(409, 'The managed Markdown directory is unsafe. No file was changed.');
    }
  }
  return path.join(directory, roundId ? 'review.md' : 'document.md');
}

export function readManagedMarkdown(file: string): { content: string; hash: string } {
  let descriptor: number;
  try { descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new MarkdownFileError(404, 'The linked Markdown file is missing.');
    throw new MarkdownFileError(409, 'Could not safely open the linked Markdown file.');
  }
  try {
    const before = fs.fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1 || before.size > MAX_FILE) throw new MarkdownFileError(400, 'Use a regular, unlinked Markdown file smaller than 1 MB.');
    const bytes = Buffer.alloc(before.size + 1);
    const length = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
    const after = fs.fstatSync(descriptor);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || length !== before.size) {
      throw new MarkdownFileError(409, 'The file changed while being read. Save it and try again.');
    }
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)); }
    catch { throw new MarkdownFileError(400, 'The Markdown file must use UTF-8 text.'); }
    if (content.includes('\0')) throw new MarkdownFileError(400, 'The file contains binary data, not Markdown text.');
    return { content, hash: markdownHash(content) };
  } finally { fs.closeSync(descriptor); }
}

export function writeManagedMarkdown(file: string, content: string, expectedHash: string | null): string {
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE) throw new MarkdownFileError(400, 'The Markdown file exceeds the 1 MB limit.');
  const assertUnchanged = () => {
    if (expectedHash === null) {
      let exists = false;
      try { fs.lstatSync(file); exists = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (exists || fs.lstatSync(path.dirname(file)).isSymbolicLink()) {
        throw new MarkdownFileError(409, 'A local file already exists. It was not overwritten.');
      }
    } else if (readManagedMarkdown(file).hash !== expectedHash) {
      throw new MarkdownFileError(409, 'The local file has edits. Reload it before writing changes from Review.');
    }
  };
  assertUnchanged();
  const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    assertUnchanged();
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  return markdownHash(content);
}

export async function openManagedMarkdown(file: string): Promise<void> {
  readManagedMarkdown(file);
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'notepad.exe' : 'xdg-open';
  const args = process.platform === 'darwin' ? ['-t', file] : [file];
  try {
    if (process.platform === 'win32') {
      const child = spawn(command, args, { detached: true, stdio: 'ignore' });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', reject);
      });
      child.unref();
    } else await promisify(execFile)(command, args);
  }
  catch { throw new MarkdownFileError(500, `The file is linked at ${file}, but the default editor could not open it. Open that path manually.`); }
}
