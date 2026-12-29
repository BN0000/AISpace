import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { PermissionMode } from '../nodes/sessions/terminal-status';
import { buildLinuxTerminalCommand, linuxProcessStart } from '../nodes/sessions/linux-terminal';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Codex assigns the thread id. Only discover threads in this card's private workspace.
export function codexThread(cwd: string, saved: string | null): string | null {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const file = path.join(home, 'state_5.sqlite');
  if (!fs.existsSync(file) && !saved) return null;
  const db = new Database(file, { readonly: true, timeout: 500 });
  try {
    const rows = db.prepare(`SELECT id FROM threads WHERE cwd = ? AND archived = 0
      AND source = 'cli' AND (? IS NULL OR id = ?) LIMIT 2`)
      .all(fs.realpathSync(cwd), saved, saved) as { id: string }[];
    if (rows.length > 1) throw new Error('Multiple Codex threads in this workspace. Use codex resume here to select one.');
    if (!rows.length && saved) throw new Error('The saved Codex thread is unavailable in this workspace.');
    return rows[0]?.id ?? null;
  } finally { db.close(); }
}

export function codexArgs(id: string | null, mode: PermissionMode, dirs: string[], prompt: string | null) {
  if (id && !uuid.test(id)) throw new Error('Invalid Codex thread id');
  const writable = mode === 'workspace_tools' || mode === 'workspace_tools_network' || mode === 'full_access';
  const args = id ? ['resume', id] : [];
  args.push('-c', 'forced_login_method="chatgpt"', '--sandbox', writable ? 'workspace-write' : 'read-only',
    '--ask-for-approval', 'on-request');
  if (writable) {
    for (const dir of dirs) args.push('--add-dir', dir);
    args.push('-c', 'sandbox_workspace_write.network_access=' + (mode !== 'workspace_tools'));
  }
  if (prompt) args.push('--', prompt);
  return args;
}

// Each terminal must stay attached until the child exits. Never interpolate a prompt into shell code.
export function linuxCodexCommand(cwd: string, args: string[]) {
  const command = buildLinuxTerminalCommand({
    cwd,
    executable: 'codex',
    args: ['-C', cwd, ...args],
  });
  return { file: command.file, args: command.args };
}

export const linuxStart = linuxProcessStart;
