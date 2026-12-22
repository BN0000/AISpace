import fs from 'fs';
import path from 'path';
import net from 'net';
import zlib from 'zlib';
import { spawn, execFileSync, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const WebSocket = require('ws') as typeof import('ws');

const preferredChromeBinary = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chromeCandidates = [
  process.env.CHROME_PATH,
  preferredChromeBinary,
  '/Applications/Google Chrome 2.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter((value): value is string => !!value);
function resolveChromeBinary() {
  const found = chromeCandidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error(`Google Chrome was not found. Set CHROME_PATH, or install it at ${preferredChromeBinary}.`);
  return found;
}
const viewport = { width: 1800, height: 1000, deviceScaleFactor: 2 };
type Json = Record<string, any>;

interface FeatureEntry {
  key: string;
  name: string;
  group: string;
  file: string;
  description: string;
  bytes?: number;
  width?: number;
  height?: number;
  verified?: boolean;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
function sleep(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function findFreePort(start: number): Promise<number> {
  if (start === 3001) throw new Error('The screenshot harness must never use production port 3001.');
  for (let port = start; port < start + 100; port++) {
    if (port === 3001) continue;
    const free = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.once('listening', () => server.close(() => resolve(true)));
      server.listen(port, '127.0.0.1');
    });
    if (free) return port;
  }
  throw new Error(`No free high port found at or above ${start}`);
}

function runtimePaths() {
  const runtimeDir = path.resolve(repoRoot, argValue('--runtime-dir') ?? '.screenshot-harness');
  if (!runtimeDir.startsWith(repoRoot + path.sep)) throw new Error(`Refusing to use runtime directory outside repository: ${runtimeDir}`);
  return {
    runtimeDir,
    dbPath: path.join(runtimeDir, 'ai-space-demo.db'),
    copilotStorePath: path.join(runtimeDir, 'copilot-store-demo.db'),
    copilotAppPath: path.join(runtimeDir, 'copilot-app-demo.db'),
    flowDir: path.join(runtimeDir, 'flows'),
    sessionStateDir: path.join(runtimeDir, 'session-state'),
    workspacesDir: path.join(runtimeDir, 'workspaces'),
    chromeProfile: path.join(runtimeDir, 'chrome-profile'),
    outDir: path.resolve(repoRoot, argValue('--out-dir') ?? '.screenshot-harness/screenshots'),
  };
}

function readProcessRows() {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8' });
  return out.split('\n').flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }] : [];
  });
}
function descendantsOf(rootPid: number): ReturnType<typeof readProcessRows> {
  const rows = readProcessRows();
  const byParent = new Map<number, ReturnType<typeof readProcessRows>>();
  for (const row of rows) byParent.set(row.ppid, [...(byParent.get(row.ppid) ?? []), row]);
  const result: ReturnType<typeof readProcessRows> = [];
  const stack = [...(byParent.get(rootPid) ?? [])];
  while (stack.length) {
    const row = stack.pop()!;
    result.push(row);
    stack.push(...(byParent.get(row.pid) ?? []));
  }
  return result;
}
function assertNoForbiddenChildren(label: string, pid: number | undefined) {
  if (!pid) return;
  const offenders = descendantsOf(pid).filter((row) => /(^|\/|\s)(Terminal|copilot)(\s|$)/i.test(row.args));
  if (offenders.length > 0) throw new Error(`${label} spawned forbidden child process(es): ${offenders.map((o) => `${o.pid}:${o.args}`).join('; ')}`);
}
async function stopTree(child: ChildProcess | null, label: string) {
  if (!child?.pid) return;
  const rows = [...descendantsOf(child.pid), { pid: child.pid, ppid: 0, args: label }];
  for (const row of rows.sort((a, b) => b.pid - a.pid)) { try { process.kill(row.pid, 'SIGTERM'); } catch {} }
  await sleep(800);
  for (const row of rows.sort((a, b) => b.pid - a.pid)) { try { process.kill(row.pid, 0); process.kill(row.pid, 'SIGKILL'); } catch {} }
}
async function waitFor<T>(label: string, fn: () => Promise<T | null> | T | null, timeoutMs = 30_000): Promise<T> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < timeoutMs) {
    try { const value = await fn(); if (value) return value; } catch (error) { last = error; }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`);
}

class CdpClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private socket: InstanceType<typeof WebSocket>;
  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw: Buffer) => {
      const message = JSON.parse(raw.toString('utf8'));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
  }
  ready() {
    return new Promise<void>((resolve, reject) => {
      if (this.socket.readyState === this.socket.OPEN) return resolve();
      this.socket.once('open', resolve);
      this.socket.once('error', reject);
    });
  }
  send(method: string, params: Json = {}) {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`CDP ${method} timed out`)); }, 20_000).unref();
    });
  }
  close() { this.socket.close(); }
}

async function evalValue<T>(cdp: CdpClient, expression: string): Promise<T> {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value as T;
}
async function waitForSelector(cdp: CdpClient, selector: string) {
  await waitFor(`selector ${selector}`, () => evalValue<boolean>(cdp, `!!document.querySelector(${JSON.stringify(selector)})`));
}
async function waitForText(cdp: CdpClient, text: string) {
  await waitFor(`text ${text}`, () => evalValue<boolean>(cdp, `document.body.innerText.includes(${JSON.stringify(text)})`));
}
async function press(cdp: CdpClient, key: string) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  await sleep(200);
}
async function clickSelector(cdp: CdpClient, selector: string) {
  const clicked = await evalValue<boolean>(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Could not click ${selector}`);
  await sleep(300);
}
async function clickButtonText(cdp: CdpClient, text: string) {
  const clicked = await evalValue<boolean>(cdp, `(() => {
    const button = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes(${JSON.stringify(text)}));
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'center' });
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Could not click button containing ${text}`);
  await sleep(300);
}
async function clickButtonTextIn(cdp: CdpClient, rootSelector: string, text: string) {
  const clicked = await evalValue<boolean>(cdp, `(() => {
    const root = document.querySelector(${JSON.stringify(rootSelector)});
    if (!root) return false;
    const button = [...root.querySelectorAll('button')].find((el) => (el.textContent || '').includes(${JSON.stringify(text)}));
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'center' });
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Could not click button containing ${text} in ${rootSelector}`);
  await sleep(300);
}
async function clickAria(cdp: CdpClient, labelPart: string, rootSelector?: string) {
  const clicked = await evalValue<boolean>(cdp, `(() => {
    const root = ${rootSelector ? `document.querySelector(${JSON.stringify(rootSelector)})` : 'document'};
    if (!root) return false;
    const button = [...root.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || '').includes(${JSON.stringify(labelPart)}));
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'center' });
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Could not click aria-label containing ${labelPart}`);
  await sleep(300);
}
async function selectOptionText(cdp: CdpClient, selectSelector: string, text: string) {
  const ok = await evalValue<boolean>(cdp, `(() => {
    const select = document.querySelector(${JSON.stringify(selectSelector)});
    if (!select) return false;
    const option = [...select.options].find((item) => item.textContent?.includes(${JSON.stringify(text)}));
    if (!option) return false;
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`Could not select option containing ${text}`);
  await sleep(700);
}
async function scrollPanel(cdp: CdpClient, panel: string, top: number) {
  await evalValue<void>(cdp, `(() => {
    const panel = document.querySelector(${JSON.stringify(panel)});
    const scroller = panel?.querySelector('.overflow-y-auto, [class*="overflow-y-auto"]');
    if (scroller) scroller.scrollTop = ${top};
  })()`);
  await sleep(300);
}
async function dismissVisibleToasts(cdp: CdpClient) {
  await evalValue<void>(cdp, `(() => {
    for (const button of [...document.querySelectorAll('button[aria-label^="Dismiss "]')]) button.click();
  })()`);
  await sleep(300);
}
async function openActivityDetailsFor(cdp: CdpClient, text: string) {
  const ok = await evalValue<boolean>(cdp, `(() => {
    const item = [...document.querySelectorAll('li')].find((el) => (el.textContent || '').includes(${JSON.stringify(text)}));
    const summary = item?.querySelector('summary[aria-label^="Inspect execution details"]');
    if (!summary) return false;
    summary.scrollIntoView({ block: 'center', inline: 'nearest' });
    summary.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Could not open activity details for ${text}`);
  await sleep(400);
}
async function elementClip(cdp: CdpClient, selector: string, padding = 0) {
  return await evalValue<{ x: number; y: number; width: number; height: number }>(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing element: ${selector.replace(/'/g, '')}');
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, rect.x - ${padding});
    const y = Math.max(0, rect.y - ${padding});
    return { x, y, width: Math.min(window.innerWidth, rect.right + ${padding}) - x, height: Math.min(window.innerHeight, rect.bottom + ${padding}) - y };
  })()`);
}
async function unionClip(cdp: CdpClient, selectors: string[], padding = 0) {
  return await evalValue<{ x: number; y: number; width: number; height: number }>(cdp, `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const rects = selectors.flatMap((selector) => [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect()));
    if (rects.length === 0) throw new Error('Missing elements for union clip');
    const left = Math.max(0, Math.min(...rects.map((r) => r.left)) - ${padding});
    const top = Math.max(0, Math.min(...rects.map((r) => r.top)) - ${padding});
    const right = Math.min(window.innerWidth, Math.max(...rects.map((r) => r.right)) + ${padding});
    const bottom = Math.min(window.innerHeight, Math.max(...rects.map((r) => r.bottom)) + ${padding});
    return { x: left, y: top, width: right - left, height: bottom - top };
  })()`);
}
function clip(x: number, y: number, width: number, height: number) {
  return { x, y, width, height };
}
function clipLimit(captureClip: { x: number; y: number; width: number; height: number }, limits: { width?: number; height?: number }) {
  return {
    ...captureClip,
    width: limits.width ? Math.min(captureClip.width, limits.width) : captureClip.width,
    height: limits.height ? Math.min(captureClip.height, limits.height) : captureClip.height,
  };
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function validatePng(file: string) {
  const buffer = fs.readFileSync(file);
  if (buffer.length < 33 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`${file} is not a PNG`);
  let offset = 8, width = 0, height = 0, bitDepth = 0, colorType = 0; const idat: Buffer[] = [];
  while (offset + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(offset); offset += 4;
    const type = buffer.subarray(offset, offset + 4).toString('ascii'); offset += 4;
    const data = buffer.subarray(offset, offset + len); offset += len + 4;
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    if (type === 'IDAT') idat.push(Buffer.from(data));
    if (type === 'IEND') break;
  }
  if (bitDepth !== 8 || ![2, 6].includes(colorType)) throw new Error(`${file} uses unsupported PNG encoding (bitDepth=${bitDepth}, colorType=${colorType})`);
  const channels = colorType === 6 ? 4 : 3, stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const previous = Buffer.alloc(stride), current = Buffer.alloc(stride);
  let cursor = 0, first: string | null = null; const seen = new Set<string>();
  for (let y = 0; y < height; y++) {
    const filter = raw[cursor++]; raw.copy(current, 0, cursor, cursor + stride); cursor += stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x]; const upLeft = x >= channels ? previous[x - channels] : 0;
      if (filter === 1) current[x] = (current[x] + left) & 255;
      else if (filter === 2) current[x] = (current[x] + up) & 255;
      else if (filter === 3) current[x] = (current[x] + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) current[x] = (current[x] + paeth(left, up, upLeft)) & 255;
      else if (filter !== 0) throw new Error(`${file} has unsupported PNG filter ${filter}`);
    }
    for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 80))) {
      const i = x * channels;
      const rgba = `${current[i]},${current[i + 1]},${current[i + 2]},${channels === 4 ? current[i + 3] : 255}`;
      first ??= rgba; seen.add(rgba); if (seen.size > 1) break;
    }
    current.copy(previous); if (seen.size > 1) break;
  }
  if (seen.size <= 1) throw new Error(`${file} appears blank/uniform (${first ?? 'no pixels'})`);
  return { file, bytes: buffer.length, width, height, colorsSampled: seen.size };
}

async function main() {
  const paths = runtimePaths();
  if (!fs.existsSync(paths.dbPath)) throw new Error(`Missing seeded DB at ${paths.dbPath}. Run npm run screenshots:seed first.`);
  if (!fs.existsSync(path.join(repoRoot, 'client/dist/index.html'))) throw new Error('Missing client/dist. Run npm run build first.');
  if (!fs.existsSync(path.join(repoRoot, 'server/dist/index.js'))) throw new Error('Missing server/dist. Run npm run build first.');
  fs.mkdirSync(paths.outDir, { recursive: true });
  for (const name of fs.readdirSync(paths.outDir)) if (name.endsWith('.png') || name === 'manifest.json') fs.rmSync(path.join(paths.outDir, name));
  fs.mkdirSync(paths.chromeProfile, { recursive: true });

  const serverPort = await findFreePort(Number(argValue('--server-port') ?? 4310));
  const chromePort = await findFreePort(Number(argValue('--chrome-port') ?? 4410));
  if (serverPort === 3001 || chromePort === 3001) throw new Error('Refusing to use production port 3001.');

  let serverProcess: ChildProcess | null = null;
  let chromeProcess: ChildProcess | null = null;
  let cdp: CdpClient | null = null;
  const features: FeatureEntry[] = [];

  async function captureFeature(key: string, name: string, group: string, description: string, captureClip?: Json, requiredText?: string) {
    if (!cdp) throw new Error('CDP not connected');
    if (requiredText) await waitForText(cdp, requiredText);
    await sleep(250);
    const result = await cdp.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, optimizeForSpeed: false,
      ...(captureClip ? { clip: { ...captureClip, scale: 1 } } : {}),
    });
    const file = path.join(paths.outDir, `${key}.png`);
    const rel = path.relative(repoRoot, file);
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
    const validation = validatePng(file);
    features.push({ key, name, group, file: rel, description, bytes: validation.bytes, width: validation.width, height: validation.height, verified: true });
  }

  try {
    serverProcess = spawn('node', ['dist/index.js'], {
      cwd: path.join(repoRoot, 'server'), stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(serverPort), CLI_MANAGER_HOST: '127.0.0.1', CLI_MANAGER_DB_PATH: paths.dbPath, CLI_MANAGER_FLOW_DIR: paths.flowDir, CLI_MANAGER_SESSION_STATE_DIR: paths.sessionStateDir, CLI_MANAGER_WORKSPACES_DIR: paths.workspacesDir, COPILOT_SESSION_STORE_PATH: paths.copilotStorePath, COPILOT_APP_DB_PATH: paths.copilotAppPath },
    });
    serverProcess.stdout?.on('data', (chunk) => process.stdout.write(`[server] ${chunk}`));
    serverProcess.stderr?.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
    const capabilityInfo = await waitFor<{ capability: string; header: string }>('harness server', async () => {
      const res = await fetch(`http://127.0.0.1:${serverPort}/api/local-capability`, { headers: { 'X-CLI-Manager-Bootstrap': '1' } });
      return res.ok ? await res.json() as { capability: string; header: string } : null;
    });
    const apiHeaders = { 'Content-Type': 'application/json', [capabilityInfo.header]: capabilityInfo.capability };
    assertNoForbiddenChildren('server', serverProcess.pid);

    const chromeBinary = resolveChromeBinary();
    console.log(`Chrome: ${chromeBinary}`);
    chromeProcess = spawn(chromeBinary, [
      '--headless=new', `--remote-debugging-port=${chromePort}`, `--user-data-dir=${paths.chromeProfile}`,
      `--window-size=${viewport.width},${viewport.height}`, `--force-device-scale-factor=${viewport.deviceScaleFactor}`,
      '--no-first-run', '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--disable-sync', 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    chromeProcess.once('error', (error) => process.stderr.write(`[chrome] ${error.message}\n`));
    chromeProcess.stderr?.on('data', (chunk) => process.stderr.write(`[chrome] ${chunk}`));
    const wsUrl = await waitFor<string>('Chrome DevTools endpoint', async () => {
      const targets = await fetch(`http://127.0.0.1:${chromePort}/json/list`).then((r) => r.json()) as Json[];
      return targets.find((target) => target.type === 'page')?.webSocketDebuggerUrl ?? null;
    });
    cdp = new CdpClient(wsUrl);
    await cdp.ready();
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...viewport, mobile: false });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${serverPort}/` });
    await waitForSelector(cdp, '[data-screenshot-target="canvas"] .react-flow__node');
    await waitForText(cdp, 'README screenshot intake');
    await sleep(1200);

    await captureFeature('toolbar-status-actions', 'AI Space toolbar, status, and creation actions', 'Canvas & layout', 'The top bar shows the AI Space brand, live running/waiting/idle counts, notifications, Agent Flow mode, container creation controls, and New Session entry point.', await elementClip(cdp, '[data-screenshot-target="toolbar"]', 4), 'AI Space');
    await captureFeature('project-tabs-management', 'Project tabs and settings entry', 'Tabs / projects', 'Project tabs show General, regular projects, session counts, context indicators, close affordances, reordering/renaming behavior, and the Project settings entry point.', await elementClip(cdp, '[data-screenshot-target="tabbar"]', 4), 'README feature tour');
    await captureFeature('sessions-left-rail', 'Default collapsed sessions rail', 'Sessions', 'The sessions pane starts collapsed and still summarizes total, running, and waiting work without covering the canvas.', clipLimit(await elementClip(cdp, '[data-screenshot-target="sessions-rail"]', 4), { height: 190 }));
    await clickSelector(cdp, '[data-screenshot-target="sessions-rail"] button');
    await waitForSelector(cdp, '[data-screenshot-target="sessions-panel"]');
    await clickButtonText(cdp, 'Status');
    await captureFeature('sessions-panel-filters-groups', 'Sessions panel filtering and grouping', 'Sessions', 'The expanded sessions pane supports search, status/container/agent filters, live-only filtering, grouping, and focusing sessions from a compact outline.', await elementClip(cdp, '[data-screenshot-target="sessions-panel"]', 4), 'GROUP BY');
    await clickAria(cdp, 'Collapse the sessions panel');
    await captureFeature('canvas-navigation-controls', 'Canvas navigation and connection controls', 'Canvas & layout', 'The canvas exposes relationship-type controls, Pan map mode, and drag-selection guidance for panning, multi-selecting, and moving groups.', clip(0, 100, 785, 95), 'CONNECT AS:');
    await evalValue<void>(cdp, `(() => {
      for (const el of document.querySelectorAll('[data-screenshot-target="canvas"] > div.absolute.top-14.left-3')) {
        el.style.display = 'none';
      }
    })()`);
    await captureFeature('visual-canvas-layout', 'Full AI Space canvas layout', 'Canvas & layout', 'The full canvas shows non-overlapping sessions, containers, labels, context edges, flow edges, and a minimap parked over empty canvas space.', clip(35, 92, 1755, 870), 'Executive Review Lane');
    await captureFeature('session-card-status-actions', 'Session card status, metadata, actions, and sub-agents', 'Sessions', 'A session node shows status, Copilot binding, branch/repo metadata, assigned agents, allowed sub-agent warnings, sub-agent previews, flow state, and action icons for terminal, agents, forking, timeline, answer review, and deletion.', await elementClip(cdp, '.react-flow__node[data-id="session-intake"]', 10), 'SUB-AGENTS');
    await captureFeature('container-overview', 'Container kinds, membership, resize/delete/memory controls', 'Containers', 'Context, boundary, skills, agent-pool, and custom containers are visible with membership counts, memory buttons, delete controls, persisted sizing, and custom instructions.', await unionClip(cdp, ['[data-container-name="Launch Context"]', '[data-container-name="Customer Data Boundary"]', '[data-container-name="Reusable Skills"]', '[data-container-name="Agent Pool"]', '[data-container-name="Executive Review Lane"]'], 12), 'Customer Data Boundary');
    await captureFeature('context-container', 'Context container', 'Containers', 'A context container groups trusted sessions so they can inherit one another\'s context and use a writable shared-memory scratchpad.', await elementClip(cdp, '[data-container-name="Launch Context"]', 10), 'Launch Context');
    await captureFeature('boundary-container', 'Boundary / isolated container', 'Containers', 'A boundary container isolates its sessions from outside inherited history while still allowing explicit links and shared memory inside the boundary.', await elementClip(cdp, '[data-container-name="Customer Data Boundary"]', 10), 'Customer Data Boundary');
    await captureFeature('skills-container', 'Skills container', 'Containers', 'A skills container shows the reusable skills attached to the project tab and the sessions grouped under that skills lane.', await elementClip(cdp, '[data-container-name="Reusable Skills"]', 10), 'Reusable Skills');
    await captureFeature('agent-pool-container', 'Agent pool container', 'Containers', 'An agent-pool container shows the project tab\'s allowed agent roster, including custom and merged agents, plus the sessions using that lane.', await elementClip(cdp, '[data-container-name="Agent Pool"]', 10), 'Agent Pool');
    await captureFeature('custom-container', 'Custom container', 'Containers', 'A custom container is a white, user-defined lane with reusable instructions that apply to its member sessions.', await elementClip(cdp, '[data-container-name="Executive Review Lane"]', 10), 'Executive Review Lane');
    await captureFeature('relationship-types-routing', 'Relationship types and routed edges', 'Relationships / edges', 'History, summary, boundary, worktree, and custom relationship edges coexist on the same board with labels and routing that keep arrows readable and clickable.', clip(35, 140, 1755, 760), 'Launch brief');

    await clickAria(cdp, 'Create a new CLI session');
    await waitForSelector(cdp, '[role="dialog"]');
    await captureFeature('new-session-inline-create', 'New session permission dialog', 'Sessions', 'The New Session action opens the session name, working style, and permission presets without creating a session or launching a real terminal in the screenshot harness.', await elementClip(cdp, '[role="dialog"]', 8));
    await press(cdp, 'Escape');

    await clickButtonTextIn(cdp, '[data-screenshot-target="canvas"]', 'Custom');
    await waitForText(cdp, 'Custom relationship');
    await captureFeature('custom-definition-dialog', 'Custom relationship and container definitions', 'Relationships / edges', 'The custom definition dialog lets users choose saved templates, name a white relationship/container, write reusable instructions, save templates, and delete template definitions.', await elementClip(cdp, '[role="dialog"]', 8), 'Saved relationships');
    await press(cdp, 'Escape');

    await clickAria(cdp, 'Create a new project tab');
    await waitForText(cdp, 'Create project');
    await captureFeature('create-project-template-dialog', 'Create project from blank or template', 'Tabs / projects', 'The create-project dialog supports blank projects and reusable templates that carry sessions, containers, flows, skills, repositories, and agent pools into a new tab.', await elementClip(cdp, '[role="dialog"]', 8), 'Feature tour screenshot project');
    await press(cdp, 'Escape');

    await clickButtonText(cdp, 'Project');
    await waitForSelector(cdp, '[data-panel="project-settings"]');
    await captureFeature('project-settings-global-context', 'Project settings global context', 'Tabs / projects', 'Project settings edits the page-level brief that is written into every session workspace and exposes save, save-template, and copy-project actions.', await elementClip(cdp, '[data-panel="project-settings"]', 0));
    await scrollPanel(cdp, '[data-panel="project-settings"]', 260);
    await captureFeature('repos-skills-agent-pool-settings', 'Repositories, skills, and agent pool libraries', 'Skills / repositories / instructions', 'The same settings panel links repository records, attaches reusable skills, and narrows the agent roster offered by the active project.', clipLimit(await elementClip(cdp, '[data-panel="project-settings"]', 0), { height: 850 }));
    await clickAria(cdp, 'Close project settings');

    await clickAria(cdp, 'Close project');
    await waitForText(cdp, 'Close “README feature tour”?');
    await captureFeature('close-project-dialog', 'Close project preserve-or-terminate dialog', 'Tabs / projects', 'Closing a non-empty project requires choosing whether to move sessions and flows to General or terminate project work while keeping immutable run history.', await elementClip(cdp, '[role="dialog"]', 8), 'Move to General and close');
    await press(cdp, 'Escape');

    await clickSelector(cdp, '.react-flow__node[data-id="session-ui"]');
    await waitForSelector(cdp, '[data-panel="session-context"]');
    await captureFeature('session-context-overview', 'Session context overview', 'Context / memory / activity / timelines', 'The session context panel summarizes the selected session, project assignment, status, branch, agents, container, and Copilot work.', await elementClip(cdp, '[data-panel="session-context"]', 0));
    await scrollPanel(cdp, '[data-panel="session-context"]', 260);
    await captureFeature('instruction-sources-linked-context', 'Instruction sources and inherited context', 'Skills / repositories / instructions', 'Session context expands into generated workspace sources, repository instruction sources, inbound links, container context, summaries, and boundary notices.', await elementClip(cdp, '[data-panel="session-context"]', 0));
    await clickAria(cdp, 'Close session context');

    await clickAria(cdp, 'Manage agents assigned to this session', '.react-flow__node[data-id="session-intake"]');
    await waitForSelector(cdp, '[data-panel="session-manager"]');
    await captureFeature('session-manager-agents-binding', 'Session manager agents and Copilot binding', 'Agent management / agent pool', 'The Session Manager links or unlinks Copilot conversations, shows assigned agents, changes primary/sub roles, assigns project agents, and supports custom and merged agent workflows.', await elementClip(cdp, '[data-panel="session-manager"]', 0));
    await scrollPanel(cdp, '[data-panel="session-manager"]', 420);
    await clickButtonTextIn(cdp, '[data-panel="session-manager"]', 'New');
    await sleep(300);
    await captureFeature('agent-editor-merge-delete', 'Create, edit, merge, and delete agents', 'Agent management / agent pool', 'The agent-management UI exposes custom agent editing, merge selection, merged-agent previews, delete controls for non-built-in roles, and assignment actions.', await elementClip(cdp, '[data-panel="session-manager"]', 0));
    await clickAria(cdp, 'Close session manager');

    await clickAria(cdp, 'Open this container\'s shared memory', '[data-container-name="Launch Context"]');
    await waitForSelector(cdp, '[data-panel="memory"]');
    await captureFeature('shared-memory-panel', 'Container shared memory panel', 'Context / memory / activity / timelines', 'The shared memory panel shows container scratchpad entries with authorship and timestamps so grouped sessions can coordinate durable facts.', clipLimit(await elementClip(cdp, '[data-panel="memory"]', 0), { height: 330 }));
    await clickAria(cdp, 'Close shared memory');

    await clickSelector(cdp, '.react-flow__node[data-id="session-intake"]');
    await waitForSelector(cdp, '[data-panel="session-context"]');
    await scrollPanel(cdp, '[data-panel="session-context"]', 780);
    await captureFeature('subagent-graph-panel', 'Nested sub-agent graph', 'Context / memory / activity / timelines', 'Sub-agent activity renders as a graph of parent/child relationships, outcomes, lineage warnings, and policy violations inside the session details panel.', await elementClip(cdp, '[data-panel="session-context"]', 0));
    await clickAria(cdp, 'Close session context');

    for (const res of [
      await fetch(`http://127.0.0.1:${serverPort}/api/sessions/session-data`, { method: 'PATCH', headers: apiHeaders, body: JSON.stringify({ status: 'running' }) }),
      await fetch(`http://127.0.0.1:${serverPort}/api/sessions/session-ui`, { method: 'PATCH', headers: apiHeaders, body: JSON.stringify({ status: 'idle' }) }),
    ]) {
      if (!res.ok) throw new Error(`Could not trigger notification status update: HTTP ${res.status} ${await res.text()}`);
    }
    await sleep(800);
    await captureFeature('notification-toasts', 'Realtime notification toasts', 'Notifications / realtime / sync', 'Realtime status transitions generate bounded, dismissible toast cards with severity, timestamps, and open-session actions.', clip(1170, 555, 420, 430));
    await clickAria(cdp, 'Notifications');
    await waitForText(cdp, 'Notifications');
    await captureFeature('notification-center', 'Notification center', 'Notifications / realtime / sync', 'The notification center collects recent session updates, unread badges, dismiss actions, clear-all controls, and direct navigation to affected sessions.', await elementClip(cdp, '#notification-center-panel', 8), 'Clear all');
    await press(cdp, 'Escape');
    await dismissVisibleToasts(cdp);

    await clickAria(cdp, 'Open this session\'s context timeline', '.react-flow__node[data-id="session-intake"]');
    await waitForText(cdp, 'Context timeline');
    await clickButtonTextIn(cdp, '[role="dialog"]', 'Blocks');
    await captureFeature('conversation-timeline-blocks', 'Conversation timeline blocks and live messages', 'Context / memory / activity / timelines', 'The context timeline has Blocks (saved Copilot turns grouped into logical blocks), Live (messages recorded live while the saved transcript catches up) and Activity tabs.', clipLimit(await elementClip(cdp, '[role="dialog"]', 0), { height: 690 }), 'Blocks');
    await clickButtonText(cdp, 'Block 1');
    await sleep(300);
    await captureFeature('timeline-expanded-fork', 'Expanded context block and fork from here', 'Context / memory / activity / timelines', 'Expanded timeline blocks reveal goals, decisions, outcomes, underlying messages, direction of latest context, and the Fork from here action.', clipLimit(await elementClip(cdp, '[role="dialog"]', 0), { height: 790 }), 'Fork from here');
    await clickButtonText(cdp, 'Activity');
    await captureFeature('activity-timeline-events', 'Activity timeline newest-first events', 'Context / memory / activity / timelines', 'The Activity view shows sanitized newest-first status, link, turn, process, and tool lifecycle events with snapshot limits and privacy notes.', await elementClip(cdp, '[role="dialog"]', 0), 'Newest first');
    await openActivityDetailsFor(cdp, 'task completed');
    await captureFeature('activity-execution-details', 'Activity execution details', 'Context / memory / activity / timelines', 'Expanded activity events expose recorded command/tool metadata, identifiers, correlations, timings, redaction/truncation indicators, and structured fields.', clipLimit(await elementClip(cdp, '[role="dialog"]', 0), { height: 845 }));
    await press(cdp, 'Escape');

    await clickAria(cdp, 'Open this session\'s context timeline', '.react-flow__node[data-id="session-review"]');
    await captureFeature('boundary-timeline-isolation', 'Boundary timeline isolation', 'Context / memory / activity / timelines', 'Boundary-contained sessions can be inspected, but fork-from-history is disabled so old history cannot bypass isolation.', clipLimit(await elementClip(cdp, '[role="dialog"]', 0), { height: 830 }));
    await press(cdp, 'Escape');

    await clickButtonText(cdp, 'Agent Flow');
    await waitForSelector(cdp, '[data-panel="agent-flow"]');
    await selectOptionText(cdp, '[data-panel="agent-flow"] select', 'README screenshot factory');
    await captureFeature('agent-flow-canvas-mode', 'Agent Flow mode on the canvas', 'Agent flow', 'Agent Flow mode overlays workflow trigger edges and per-session flow run badges on the canvas while the workflow panel is open.', clip(45, 100, 1110, 900), 'SUCCESS');
    await captureFeature('agent-flow-editor-nodes-edges', 'Agent Flow editor nodes and trigger edges', 'Agent flow', 'The Agent Flow panel defines session-backed nodes with roles, instructions, retry limits, optional approval, and success/reject/failure trigger edges.', await elementClip(cdp, '[data-panel="agent-flow"]', 0));
    await scrollPanel(cdp, '[data-panel="agent-flow"]', 720);
    await captureFeature('flow-run-inspection-output', 'Flow run inspection, output, logs, and artifacts', 'Agent flow', 'Run inspection shows recent runs, per-node status, bounded output previews, stdout/stderr/system logs, artifact-backed output, and persisted history.', await elementClip(cdp, '[data-panel="agent-flow"]', 0));
    await scrollPanel(cdp, '[data-panel="agent-flow"]', 0);
    await selectOptionText(cdp, '[data-panel="agent-flow"] select', 'Human-gated release');
    await waitForText(cdp, 'waiting approval');
    await captureFeature('flow-approval-gates', 'Human approval gates', 'Agent flow', 'A running flow can pause at a node marked approval-required and expose Approve/Reject controls before scheduling downstream work.', await elementClip(cdp, '[data-panel="agent-flow"]', 0), 'Approve');
    await selectOptionText(cdp, '[data-panel="agent-flow"] select', 'Paused incident triage');
    await waitForText(cdp, 'Resume');
    await captureFeature('flow-pause-resume-controls', 'Pause and resume flow controls', 'Agent flow', 'Paused flows keep active run state visible and replace start controls with a Resume action while preserving logs and node progress.', await elementClip(cdp, '[data-panel="agent-flow"]', 0), 'Resume');

    assertNoForbiddenChildren('server', serverProcess.pid);
    assertNoForbiddenChildren('chrome', chromeProcess.pid);
    const totalBytes = features.reduce((sum, item) => sum + (item.bytes ?? 0), 0);
    const manifest = {
      generatedAt: new Date().toISOString(),
      serverPort, chromePort, viewport, runtimeDir: paths.runtimeDir,
      totalBytes,
      features,
      uncaptured: [
        {
          key: 'copilot-canvas-plugin-in-copilot-app',
          name: 'Copilot canvas plugin inside GitHub Copilot App',
          group: 'Notifications / realtime / sync',
          reason: 'Not captured by the local harness because it would require opening the real GitHub Copilot App/plugin host outside the isolated browser harness.',
        },
      ],
      safety: { productionPort3001Used: false, serverForbiddenChildren: [], chromeForbiddenChildren: [], isolatedRuntime: paths.runtimeDir },
    };
    fs.writeFileSync(path.join(paths.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    for (const feature of features) console.log(`${feature.file} ${feature.bytes} bytes ${feature.width}x${feature.height}`);
    console.log(`Total PNG bytes: ${totalBytes}`);
    console.log('Safety: harness used isolated DB/state/workspace/flow paths and did not bind to or target port 3001.');
  } finally {
    cdp?.close();
    await stopTree(chromeProcess, 'chrome');
    await stopTree(serverProcess, 'server');
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.stack || error.message : error); process.exitCode = 1; });
