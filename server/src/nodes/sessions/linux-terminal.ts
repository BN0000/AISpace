/**
 * Launching a session command in a Linux desktop terminal.
 *
 * The command is always passed as an argument vector, never interpolated
 * into shell code, so session names, prompts and paths cannot inject shell
 * syntax. The terminal process stays attached until its window (or the
 * command inside it) exits — `--wait`, `--disable-server`, `--nofork` and
 * friends — so the caller can track that one process as the session's
 * runtime identity, the same way the Codex launch already does.
 */

import fs from 'fs';
import path from 'path';

export interface LinuxTerminalCommand {
  file: string;
  args: string[];
  /** The terminal emulator that was selected, e.g. `gnome-terminal`. */
  terminal: string;
}

export interface LinuxTerminalOptions {
  /** Window title; control characters are stripped. */
  title?: string;
  /** Working directory for the command inside the terminal. */
  cwd: string;
  /** Command to run: a bare name resolved on PATH, or an absolute path. */
  executable: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
}

/**
 * Resolve a bare executable name on PATH. Only absolute PATH entries are
 * searched, so a relative entry can never smuggle in a binary from whatever
 * directory the server happens to sit in.
 */
export function findLinuxExecutable(
  name: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (path.isAbsolute(name)) {
    try {
      fs.accessSync(name, fs.constants.X_OK);
      return name;
    } catch {
      return null;
    }
  }
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return null;
  for (const dir of (env.PATH ?? '').split(':').filter((entry) => path.isAbsolute(entry))) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch { /* next directory */ }
  }
  return null;
}

type TerminalSpec = (title: string, cwd: string, command: string[]) => string[];

/**
 * Argument conventions per emulator. Each one keeps the launched process
 * attached until the window closes, so its exit means the session ended.
 */
const TERMINALS: Record<string, TerminalSpec> = {
  'gnome-terminal': (title, cwd, command) => [
    '--wait',
    `--working-directory=${cwd}`,
    ...(title ? [`--title=${title}`] : []),
    '--',
    ...command,
  ],
  'xfce4-terminal': (title, cwd, command) => [
    '--disable-server',
    `--working-directory=${cwd}`,
    ...(title ? [`--title=${title}`] : []),
    '-x',
    ...command,
  ],
  'mate-terminal': (title, cwd, command) => [
    '--disable-factory',
    `--working-directory=${cwd}`,
    ...(title ? [`--title=${title}`] : []),
    '-x',
    ...command,
  ],
  konsole: (title, cwd, command) => [
    '--nofork',
    '--workdir', cwd,
    ...(title ? ['-p', `tabtitle=${title}`] : []),
    '-e',
    ...command,
  ],
  // Debian's alternatives wrapper; the underlying emulator is unknown, so
  // only the portable `-e command...` form is used and the caller's spawn
  // cwd provides the working directory.
  'x-terminal-emulator': (_title, _cwd, command) => ['-e', ...command],
  xterm: (title, _cwd, command) => [
    ...(title ? ['-title', title] : []),
    '-e',
    ...command,
  ],
};

export const LINUX_TERMINAL_NAMES = Object.keys(TERMINALS);

/**
 * A `$TERMINAL` value is honoured only when it names a known emulator,
 * either as a bare name or an absolute path to one. Anything else (flags,
 * shell syntax, an unknown binary) is ignored rather than executed.
 */
function terminalFromEnv(env: NodeJS.ProcessEnv): { name: string; file: string } | null {
  const raw = env.TERMINAL?.trim();
  if (!raw) return null;
  const name = path.basename(raw);
  if (!(name in TERMINALS)) return null;
  if (raw !== name && !path.isAbsolute(raw)) return null;
  const file = findLinuxExecutable(raw, env);
  return file ? { name, file } : null;
}

function preferredTerminal(env: NodeJS.ProcessEnv): string {
  const desktop = env.XDG_CURRENT_DESKTOP ?? '';
  if (/xfce/i.test(desktop)) return 'xfce4-terminal';
  if (/mate/i.test(desktop)) return 'mate-terminal';
  if (/kde|plasma/i.test(desktop)) return 'konsole';
  return 'gnome-terminal';
}

function cleanTitle(title: string | undefined): string {
  return (title ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 120);
}

/**
 * Build the terminal invocation for one session command.
 *
 * Throws with a user-facing message when the command or every known
 * terminal emulator is missing, so the caller can report it before marking
 * the session as started.
 */
export function buildLinuxTerminalCommand(options: LinuxTerminalOptions): LinuxTerminalCommand {
  const env = options.env ?? process.env;
  const executable = findLinuxExecutable(options.executable, env);
  if (!executable) {
    throw new Error(`${path.basename(options.executable)} CLI is missing from AI Space's PATH.`);
  }
  const title = cleanTitle(options.title);
  const command = [executable, ...options.args];

  const fromEnv = terminalFromEnv(env);
  if (fromEnv) {
    return {
      file: fromEnv.file,
      args: TERMINALS[fromEnv.name](title, options.cwd, command),
      terminal: fromEnv.name,
    };
  }

  const order = [...new Set([preferredTerminal(env), ...LINUX_TERMINAL_NAMES])];
  for (const name of order) {
    const file = findLinuxExecutable(name, env);
    if (file) {
      return { file, args: TERMINALS[name](title, options.cwd, command), terminal: name };
    }
  }
  throw new Error(
    'Install GNOME Terminal, Xfce Terminal, MATE Terminal, Konsole or xterm to open session terminals.'
  );
}

/**
 * A process's start-time stamp from /proc, used with its pid as an identity
 * that a recycled pid cannot accidentally match. Null when it is gone.
 */
export function linuxProcessStart(pid: number | null): string | null {
  if (!pid) return null;
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || null;
  } catch {
    return null;
  }
}
