import { execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { dataRoot } from '../db/data-root';

/**
 * Where AI Space keeps passwords (for example of remote databases).
 * - macOS: the login Keychain, through the `security` tool. The password goes in on stdin,
 *   hex-encoded, so it never shows in the process list.
 * - Elsewhere, or with CLI_MANAGER_SECRET_STORE=file: a JSON file only the user can read.
 * Secrets never leave the server: no route returns them.
 */

const SERVICE = 'AI Space';

export type SecretStoreKind = 'keychain' | 'file';

export function secretStoreKind(): SecretStoreKind {
  const forced = process.env.CLI_MANAGER_SECRET_STORE;
  if (forced === 'file' || forced === 'keychain') return forced;
  return process.platform === 'darwin' ? 'keychain' : 'file';
}

export function secretStoreLabel(): string {
  return secretStoreKind() === 'keychain' ? 'macOS Keychain' : 'a private file on this computer';
}

function secretsFile(): string {
  return path.join(dataRoot(), 'secrets.json');
}

function readFileStore(): Record<string, string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(secretsFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {};
  } catch { return {}; }
}

function writeFileStore(values: Record<string, string>): void {
  const file = secretsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(values), { mode: 0o600 });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}

function checkKey(key: string): void {
  if (!/^[\w.:-]{1,200}$/.test(key)) throw new Error('Bad secret key.');
}

function runSecurity(args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('security', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: error.message }));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

const KEYCHAIN_PREFIX = 'b64:';

export async function setSecret(key: string, value: string): Promise<void> {
  checkKey(key);
  if (secretStoreKind() === 'file') {
    writeFileStore({ ...readFileStore(), [key]: value });
    return;
  }
  // `security -w` prints non-ASCII values back as hex, so the Keychain only ever holds ASCII: base64 of the UTF-8 bytes.
  const hex = Buffer.from(KEYCHAIN_PREFIX + Buffer.from(value, 'utf8').toString('base64'), 'utf8').toString('hex');
  const result = await runSecurity(['-i'], `add-generic-password -U -s "${SERVICE}" -a ${key} -l "${SERVICE}: ${key}" -X ${hex}\n`);
  if (result.code !== 0 || /error|fail/i.test(result.stderr)) {
    throw new Error(`Could not save the password in the Keychain: ${result.stderr.trim() || `exit ${result.code}`}`);
  }
}

export function getSecret(key: string): Promise<string | null> {
  checkKey(key);
  if (secretStoreKind() === 'file') return Promise.resolve(readFileStore()[key] ?? null);
  return new Promise((resolve) => {
    execFile('security', ['find-generic-password', '-s', SERVICE, '-a', key, '-w'], { timeout: 10_000 }, (error, stdout) => {
      if (error) return resolve(null);
      const stored = stdout.replace(/\n$/, '');
      resolve(stored.startsWith(KEYCHAIN_PREFIX) ? Buffer.from(stored.slice(KEYCHAIN_PREFIX.length), 'base64').toString('utf8') : stored);
    });
  });
}

export async function deleteSecret(key: string): Promise<void> {
  checkKey(key);
  if (secretStoreKind() === 'file') {
    const values = readFileStore();
    if (key in values) {
      delete values[key];
      writeFileStore(values);
    }
    return;
  }
  await runSecurity(['delete-generic-password', '-s', SERVICE, '-a', key]);
}
