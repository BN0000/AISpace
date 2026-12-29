import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { PermissionMode } from '../nodes/sessions/terminal-status';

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

function executable(name: string) {
  for (const dir of (process.env.PATH ?? '').split(':').filter(p => path.isAbsolute(p))) {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); return file; } catch { /* next directory */ }
  }
  return null;
}

// Each terminal must stay attached until the child exits. Never interpolate a prompt into shell code.
export function linuxCodexCommand(cwd: string, args: string[]) {
  const cli = executable('codex');
  if (!cli) throw new Error('Codex CLI is missing from AI Space’s PATH.');
  const terminals: Record<string, string[]> = {
    'gnome-terminal': ['--wait', '--'],
    'xfce4-terminal': ['--disable-server', '-x'],
    'mate-terminal': ['--disable-factory', '-x'],
    konsole: ['--nofork', '-e'],
    xterm: ['-e'],
  };
  const desktop = process.env.XDG_CURRENT_DESKTOP ?? '';
  const preferred = /xfce/i.test(desktop) ? 'xfce4-terminal' : /mate/i.test(desktop) ? 'mate-terminal'
    : /kde/i.test(desktop) ? 'konsole' : 'gnome-terminal';
  for (const name of [preferred, ...Object.keys(terminals)]) {
    const file = executable(name);
    if (file) return { file, args: [...terminals[name], cli, '-C', cwd, ...args] };
  }
  throw new Error('Install GNOME Terminal, Xfce Terminal, MATE Terminal, Konsole or xterm.');
}

export function linuxStart(pid: number | null) {
  if (!pid) return null;
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || null;
  } catch { return null; }
}
