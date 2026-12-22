import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-releases-ui-')));
const capability = 'releases-ui-test-capability-00000000001';
const bin = path.join(root, 'bin');
const promptLog = path.join(root, 'prompts.log');
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
fs.mkdirSync(path.join(root, 'home', '.copilot'), { recursive: true });
fs.mkdirSync(bin);
// Fake Copilot for scheduled runs: waits a moment, then reports with a release-status block.
fs.writeFileSync(path.join(bin, 'copilot'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1] || '';
fs.appendFileSync(${JSON.stringify(promptLog)}, prompt + '\\n=====\\n');
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
emit({ type: 'session.start', data: { sessionId: require('node:crypto').randomUUID() } });
setTimeout(() => {
  const status = {
    health: 'action_needed', currentRing: 'Beta', nextRing: 'Canary 1', nextDate: '2026-12-07',
    nextAction: 'Turn the flag on for Canary 1', summary: 'Beta has been **on** for 3 days. Canary 1 is next.',
    rings: { Dev: 'on', Beta: { state: 'on', date: '2026-11-30' }, C1: { state: 'planned', date: '2026-12-07' } },
  };
  const report = ['RELEASE_UI report: Beta is healthy.', '', '\`\`\`release-status', JSON.stringify(status), '\`\`\`', 'NOTIFY: Turn on Canary 1'].join('\\n');
  emit({ type: 'assistant.message', data: { content: report } });
  emit({ type: 'result', exitCode: 0 });
}, 1200);
`);
fs.chmodSync(path.join(bin, 'copilot'), 0o755);
fs.writeFileSync(path.join(bin, 'osascript'), '#!/bin/sh\necho 4242\n');
fs.chmodSync(path.join(bin, 'osascript'), 0o755);
const env = {
  ...process.env, HOME: path.join(root, 'home'), PORT: '0',
  CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_ALLOWED_ORIGINS: '',
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_SCHEDULED_AGENTS_DIR: path.join(root, 'agents'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'home', '.copilot', 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
};

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
let base = '';
type Release = { id: string; name: string; health: string; nextRing: string | null; agent: { id: string } | null; lastRunId: string | null };

async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: { 'X-CLI-Manager-Capability': capability, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.ok(response.ok, `${method} ${url}: ${response.status} ${response.ok ? '' : await response.text()}`);
  return response.status === 204 ? (undefined as T) : response.json() as Promise<T>;
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the releases browser integration check');
  server = spawn(process.execPath, ['dist/index.js'], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${serverLog}`)), 10000);
    const read = (chunk: Buffer) => {
      serverLog += String(chunk);
      const match = serverLog.match(/AI Space server running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('error', (error) => { clearTimeout(timer); reject(error); });
    server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exit ${code}: ${serverLog}`)); });
  });

  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  const has = (css: string) => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(css)})`) as Promise<boolean>;
  const spaceText = (value: string) => until(`releases show ${value}`, () => cdp!.evaluate(
    `document.querySelector('[role="dialog"][aria-label="Releases"]')?.innerText.includes(${JSON.stringify(value)}) ?? false`));
  const rowText = (name: string) => cdp!.evaluate(`document.querySelector('tr[data-release=${JSON.stringify(name)}]')?.innerText ?? ''`) as Promise<string>;
  const click = async (css: string) => {
    await until(`click ${css}`, () => cdp!.evaluate(`!!document.querySelector(${JSON.stringify(css)}) && !document.querySelector(${JSON.stringify(css)}).disabled`));
    await cdp!.evaluate(`document.querySelector(${JSON.stringify(css)}).click()`);
  };
  const clickButton = async (label: string) => {
    const find = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`;
    await until(`button ${label}`, () => cdp!.evaluate(`!!${find}`));
    await cdp!.evaluate(`${find}.click()`);
  };
  const type = (css: string, value: string) => cdp!.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(css)});
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  })()`);
  const screenshot = async (name: string) => {
    const directory = process.env.AI_SPACE_UI_SCREENSHOT_DIR;
    if (!directory) return;
    const { data } = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(directory, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const releases = async () => (await api<{ releases: Release[] }>('/api/releases')).releases;
  const name = 'newCheckoutFlow';

  // Open the view from the toolbar; it starts empty.
  await click('button[aria-label="Releases"]');
  await spaceText('No releases yet.');

  // Add a feature switch with a new agent; it checks right away and fills the row.
  await clickButton('New release');
  await until('editor', () => has('[role="dialog"][aria-label="New release"]'));
  await type('[aria-label="New release"] input[placeholder="newCheckoutFlow"]', name);
  await type('[aria-label="New release"] input[placeholder="https://…"]', 'https://dev.azure.com/contoso/Web/_workitems/edit/2373045');
  const ringNames = () => cdp!.evaluate(`[...document.querySelectorAll('[aria-label="New release"] input[aria-label^="Ring "][aria-label$=" name"]')].map((i) => i.value).join()`);
  assert.equal(await cdp.evaluate(`document.querySelector('select[aria-label="Ring preset"]').value`), 'percent');
  assert.equal(await ringNames(), 'Dev,Staging,1%,10%,50%,100%');
  await type('select[aria-label="Ring preset"]', 'canary');
  await until('Canary rings', async () => (await ringNames()) === 'Dev,Beta,Canary 1,Canary 2,Production');
  await screenshot('release-new');
  await clickButton('Add and check now');
  await until('editor closed', async () => !(await has('[role="dialog"][aria-label="New release"]')));
  await until('row', async () => (await rowText(name)).includes('Not checked') || (await rowText(name)).includes('Action needed'));
  await until('row filled by the agent', async () => (await rowText(name)).includes('Action needed'));
  const row = await rowText(name);
  assert.match(row, /Beta/);
  assert.match(row, /Canary 1/);
  assert.match(row, /Turn the flag on for Canary 1/);
  assert.match(row, /FS release: newCheckoutFlow/);
  assert.match(row, /Checked (just now|\d+ min ago)/);
  const prompts = fs.readFileSync(promptLog, 'utf8');
  assert.match(prompts, /## Release status table/);
  assert.match(prompts, /2373045/);
  await until('toolbar badge', () => has('button[aria-label="Releases, 1 need you"]'));
  const c1 = await cdp.evaluate(`document.querySelector('tr[data-release="${name}"] [aria-label^="Canary 1: Planned"]')?.getAttribute('aria-label') ?? ''`) as string;
  assert.match(c1, /Canary 1: Planned/);

  // Details show the summary; the stored report has no status block.
  await click(`tr[data-release="${name}"] button[aria-label="Show details"]`);
  await spaceText('Beta has been on for 3 days');
  const [created] = await releases();
  const run = await api<{ output: string }>(`/api/scheduled-agents/runs/${created.lastRunId}`);
  assert.ok(run.output.startsWith('RELEASE_UI report') && !run.output.includes('release-status'), run.output);
  await screenshot('release-table');

  // Check now runs the agent again and shows it is working.
  await clickButton('Check now');
  await until('checking shown', async () => (await rowText(name)).includes('Checking'));
  await until('check finished', async () => !(await rowText(name)).includes('Checking'));
  assert.equal(fs.readFileSync(promptLog, 'utf8').split('=====').length - 1, 2);

  // Mark it done by hand: it leaves Active and shows under Done; the badge clears.
  await click(`button[aria-label="Edit ${name}"]`);
  await until('edit dialog', () => has(`[role="dialog"][aria-label="Edit release"]`));
  await cdp.evaluate(`document.querySelector('[aria-label="Edit release"] details').open = true`);
  const healthSelect = `[aria-label="Edit release"] details select`;
  await type(healthSelect, 'done');
  await clickButton('Save');
  await until('row left Active', async () => !(await rowText(name)));
  await until('badge cleared', () => has('button[aria-label="Releases"]'));
  await clickButton('Done 1');
  await until('row under Done', async () => (await rowText(name)).includes('Done'));
  assert.equal((await releases())[0].health, 'done');

  // The report link opens the agent's run in Scheduled agents.
  await clickButton('Report');
  await until('scheduled space', () => has('[role="dialog"][aria-label="Scheduled agents"]'));
  assert.equal(await has('[role="dialog"][aria-label="Releases"]'), false);
  await cdp.evaluate(`document.querySelector('button[aria-label="Close scheduled agents"]').click()`);

  // Remove it together with its agent.
  await click('button[aria-label="Releases"]');
  await clickButton('All 1');
  await click(`button[aria-label="Remove ${name}"]`);
  await until('delete dialog', () => has('[role="dialog"][aria-label="Remove release"]'));
  assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Remove release"] input[type=checkbox]').checked`), true);
  await clickButton('Remove');
  await spaceText('No releases yet.');
  const agents = await api<{ agents: unknown[] }>('/api/scheduled-agents');
  assert.equal(agents.agents.length, 0);
  console.log('PASS  releases UI: add FS with a new agent, first check fills the row (rings, next step, health, badge), check now, mark done by hand, open report, remove with agent');
}

main().catch(async (error) => {
  console.error(error);
  if (cdp) console.error(await cdp.evaluate('document.body?.innerText').catch(() => 'Browser unavailable'));
  console.error(serverLog.slice(-4000));
  console.error(browserLog.slice(-2000));
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
