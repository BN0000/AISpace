#!/usr/bin/env node
// Build the installable `aispace` package: release/aispace-cli-<version>.tgz.
// Users install it with `npm install -g <tgz path or URL>` (or `npm install -g aispace-cli` once published).
//
//   npm run package                     # build, then pack with the latest git tag's version
//   npm run package -- --version 1.2.3  # pick the version
//   npm run package -- --skip-build     # reuse client/dist and server/dist
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'release');
const STAGE = path.join(OUT, 'aispace');
const NAME = 'aispace-cli';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const run = (command, commandArgs, cwd = ROOT) =>
  execFileSync(command, commandArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

function releaseVersion() {
  const chosen = value('--version');
  if (chosen) return chosen.replace(/^v/, '');
  try {
    const tag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], { cwd: ROOT, encoding: 'utf8' }).trim();
    return tag.replace(/^v/, '');
  } catch {
    throw new Error('No git tag found. Pass --version <x.y.z>.');
  }
}

const version = releaseVersion();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`"${version}" is not a valid version.`);

if (!flag('--skip-build')) {
  run('npm', ['run', 'build'], path.join(ROOT, 'client'));
  run('npm', ['run', 'build'], path.join(ROOT, 'server'));
}
for (const required of ['client/dist/index.html', 'server/dist/index.js']) {
  if (!fs.existsSync(path.join(ROOT, required))) throw new Error(`${required} is missing. Build first.`);
}

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });
const copy = (from, filter) => fs.cpSync(path.join(ROOT, from), path.join(STAGE, from), { recursive: true, filter });
copy('bin/aispace.mjs');
copy('server/dist', (src) => !/\.d\.ts(\.map)?$/.test(src));
copy('client/dist');
copy('runner/ai-space-runner.mjs');
copy('.github/skills');
copy('README.md');
copy('LICENSE');

const server = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'package.json'), 'utf8'));
const pkg = {
  name: NAME,
  version,
  description: 'AI Space: a space for agentic AI work with GitHub Copilot CLI and Claude Code sessions, in your browser.',
  license: 'Apache-2.0',
  bin: { aispace: 'bin/aispace.mjs' },
  engines: { node: '>=20' },
  dependencies: server.dependencies,
};
fs.writeFileSync(path.join(STAGE, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

run('npm', ['pack', '--pack-destination', OUT], STAGE);
const tgz = path.join(OUT, `${NAME}-${version}.tgz`);
console.log(`\nPackage: ${tgz}\nInstall: npm install -g "${tgz}"\nThen run: aispace`);
