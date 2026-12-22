import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import { Cdp, startBrowser, stop, until } from './browser-helpers';

// A long group chat opens on its newest 40 posts; older ones load a page at a time.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicp-hub-pages-ui-')));
const serverRoot = path.resolve('.');
const capability = 'hub-pages-ui-test-capability-00000000001';
const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
const env = {
  ...process.env,
  HOME: path.join(root, 'home'),
  CLI_MANAGER_DB_PATH: path.join(root, 'app.db'),
  CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
  CLI_MANAGER_WORKSPACES_DIR: path.join(root, 'workspaces'),
  CLI_MANAGER_CAPABILITY_TOKEN: capability,
  CLI_MANAGER_SESSION_STATE_DIR: path.join(root, 'session-state'),
  COPILOT_APP_DB_PATH: path.join(root, 'copilot-app.db'),
  COPILOT_SESSION_STORE_PATH: path.join(root, 'copilot.db'),
};
Object.assign(process.env, env);

const { closeDb } = require('../src/db/db');
const { createTab } = require('../src/projects/tabs');
const { createHub } = require('../src/teamwork/hubs');
const tab = createTab('Long chat project');
const longHub = createHub({ name: 'Long chat', tabId: tab.id, posX: 100, posY: 100 });
closeDb();
const POSTS = 95;
const start = Date.now() - 200_000;
const database = new Database(env.CLI_MANAGER_DB_PATH);
const insert = database.prepare(
  "INSERT INTO hub_posts (id, hub_id, author_session_id, author_name, kind, body, round, created_at) VALUES (?, ?, NULL, 'You', 'message', ?, 0, ?)"
);
for (let i = 1; i <= POSTS; i++) insert.run(randomUUID(), longHub.id, `Post ${i}`, new Date(start + i * 1000).toISOString());
database.close();

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let serverLog = '';
let browserLog = '';
async function startServer() {
  server = spawn(process.execPath, ['dist/index.js'], {
    cwd: serverRoot, env: { ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  return new Promise<number>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 10_000);
    const read = (chunk: Buffer) => {
      output += String(chunk);
      serverLog += String(chunk);
      const match = output.match(/AI Space server running on http:\/\/.+:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    };
    server!.stdout!.on('data', read);
    server!.stderr!.on('data', read);
    server!.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exit ${code}: ${output}`)); });
  });
}

async function main() {
  assert.ok(browserPath, 'Set CHROME_PATH to run the browser integration check');
  const port = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const snapshot = await (await fetch(`${base}/api/hubs`, { headers: { 'X-CLI-Manager-Capability': capability } })).json();
  assert.equal(snapshot[0].posts.length, 40, 'the app gets only the newest page');
  assert.equal(snapshot[0].has_older_posts, true);

  ({ browser, cdp } = await startBrowser(browserPath, path.join(root, 'browser'), env, (chunk) => { browserLog += chunk; }));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: `${base}/` });
  const evaluate = <T>(script: string) => cdp!.evaluate<T>(script);
  const bodies = () => evaluate<string[]>(`[...document.querySelectorAll('[data-panel="hub"] [aria-label="Group chat"] [data-post-id] p')].map(el => el.textContent)`);
  const olderButton = `[...document.querySelectorAll('[data-panel="hub"] button')].find(el => el.textContent.trim() === 'Show older messages')`;
  const panelText = () => evaluate<string>(`document.querySelector('[data-panel="hub"]')?.innerText ?? ''`);
  const expected = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Post ${from + i}`);

  await until('project tab', () => evaluate(`[...document.querySelectorAll('span')].some(el => el.textContent === ${JSON.stringify(tab.name)})`));
  await evaluate(`[...document.querySelectorAll('span')].find(el => el.textContent === ${JSON.stringify(tab.name)}).click()`);
  await until('hub node', () => evaluate(`!!document.querySelector('[data-hub-id="${longHub.id}"]')`));
  await evaluate(`document.querySelector('[data-hub-id="${longHub.id}"]').click()`);
  await until('newest page', async () => (await bodies()).length === 40);
  assert.deepEqual(await bodies(), expected(56, 95), 'opens on the newest 40, oldest at the top');
  assert.match(await panelText(), /Showing the latest 40/);
  assert.ok(await evaluate(`!!${olderButton}`));

  await evaluate(`${olderButton}.click()`);
  await until('second page', async () => (await bodies()).length === 80);
  assert.deepEqual(await bodies(), expected(16, 95));
  assert.ok(await evaluate(`!!${olderButton}`), 'more is still there');

  await evaluate(`${olderButton}.click()`);
  await until('start of the chat', async () => (await panelText()).includes('Start of the chat'));
  assert.deepEqual(await bodies(), expected(1, POSTS), 'every post once, in order');
  assert.equal(await evaluate(`!!${olderButton}`), false);

  // A new post lands at the bottom and the older pages stay open.
  const posted = await fetch(`${base}/api/hubs/${longHub.id}/posts`, {
    method: 'POST', headers: { 'X-CLI-Manager-Capability': capability, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: 'Fresh note' }),
  });
  assert.equal(posted.status, 201);
  await until('fresh note', async () => (await bodies()).at(-1) === 'Fresh note');
  assert.deepEqual(await bodies(), [...expected(1, POSTS), 'Fresh note']);
  if (process.env.HUB_PAGES_SHOT) {
    await evaluate(`document.querySelector('[data-panel="hub"] [aria-label="Group chat"]').scrollIntoView()`);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
    fs.writeFileSync(process.env.HUB_PAGES_SHOT, Buffer.from(shot.data, 'base64'));
  }
  console.log('\nPASS  group chat pages: newest 40 first, older pages on request down to the start, new posts keep older pages open');
}

main().catch((error) => {
  console.error(error);
  console.error(serverLog);
  console.error(browserLog);
  process.exitCode = 1;
}).finally(async () => {
  cdp?.close();
  await stop(browser);
  await stop(server);
  fs.rmSync(root, { recursive: true, force: true });
});
