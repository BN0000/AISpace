import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { codexArgs, codexThread, linuxCodexCommand, linuxStart } from '../src/cli/codex';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-codex-'));
process.env.CODEX_HOME = root;
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'ai.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
process.env.COPILOT_SESSION_STORE_PATH = path.join(root, 'missing.db');
const { createSession, forkSession, getSession, updateSession } = require('../src/nodes/sessions/sessions');
const { closeDb } = require('../src/db/db');
const id = '12345678-1234-1234-1234-123456789abc';
try {
  const card = createSession({ name: 'Codex', cli: 'codex' });
  assert.equal(card.cli, 'codex');
  assert.equal(codexThread(root, null), null);
  const db = new Database(path.join(root, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, source TEXT, archived INTEGER)');
  const add = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)');
  add.run('other', '/other', 'cli', 0);
  add.run('agent', root, 'subagent', 0);
  add.run('archived', root, 'cli', 1);
  assert.equal(codexThread(root, null), null);
  add.run(id, root, 'cli', 0);
  assert.equal(codexThread(root, null), id);
  updateSession(card.id, { copilot_session_id: id });
  const linked = getSession(card.id);
  assert.equal(linked.cli_locked, true);
  const fork = forkSession(card.id);
  assert.equal(getSession(fork.id ?? fork.session.id).cli, 'codex');
  add.run('another', root, 'cli', 0);
  db.close();
  assert.throws(() => codexThread(root, null), /Multiple/);
  assert.throws(() => codexThread(root, 'missing'), /unavailable/);
  const prompt = '--help $(touch injected) "quoted"';
  const args = codexArgs(codexThread(root, linked.copilot_session_id), 'ask', [root], prompt);
  assert.deepEqual(args.slice(0, 2), ['resume', id]);
  assert.deepEqual(args.slice(-2), ['--', prompt]);
  assert.ok(args.includes('read-only') && !args.includes('--add-dir'));
  assert.throws(() => codexArgs('--last', 'ask', [], null));
  for (const mode of ['ask','assisted','workspace_tools','workspace_tools_network','full_access'] as const) {
    const fresh = codexArgs(null, mode, [root], null);
    assert.ok(!fresh.includes('resume') && fresh.includes('on-request'));
    assert.ok(!fresh.includes('never') && !fresh.includes('danger-full-access'));
    assert.equal(fresh.includes('--add-dir'), !['ask','assisted'].includes(mode));
  }
  process.env.PATH = root;
  for (const name of ['codex', 'gnome-terminal','xfce4-terminal','mate-terminal','konsole','xterm']) {
    const file = path.join(root, name);
    fs.writeFileSync(file, '', {mode: 0o700});
    if (name === 'codex') continue;
    const command = linuxCodexCommand(root, args);
    assert.equal(command.file, file);
    assert.deepEqual(command.args.slice(-args.length), args);
    fs.unlinkSync(file);
  }
  assert.throws(() => linuxCodexCommand(root, args), /Install/);
  if (process.platform === 'linux') assert.ok(linuxStart(process.pid));
  console.log('Codex CLI tests passed');
} finally {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
