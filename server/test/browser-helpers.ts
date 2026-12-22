import { spawn, type ChildProcess } from 'node:child_process';
import WebSocket from 'ws';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function until(label: string, predicate: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await sleep(100);
  }
  throw new Error(`Timed out: ${label}`);
}

/** Wait until React Flow's first zoom-to-fit is over, so on-screen positions stay put. */
export async function canvasSettled(cdp: Cdp) {
  let last = '';
  let steady = 0;
  for (let i = 0; i < 60; i++) {
    const now = await cdp.evaluate(`document.querySelector('.react-flow__viewport')?.style.transform ?? ''`) as string;
    steady = now && now === last ? steady + 1 : 0;
    last = now;
    if (steady >= 3) return;
    await sleep(250);
  }
  throw new Error('Timed out: canvas settled');
}

export async function stop(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await sleep(100);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  }
}

export class Cdp {
  private socket: WebSocket;
  private next = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw) => {
      const event = JSON.parse(String(raw));
      const job = this.pending.get(event.id);
      if (!job) return;
      this.pending.delete(event.id);
      if (event.error) job.reject(new Error(event.error.message));
      else job.resolve(event.result);
    });
  }
  ready() { return new Promise<void>((resolve, reject) => { this.socket.once('open', resolve); this.socket.once('error', reject); }); }
  send(method: string, params = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 20_000).unref();
    });
  }
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  close() { this.socket.close(); }
}

export async function startBrowser(
  executable: string, userDataDir: string, env: NodeJS.ProcessEnv, log: (chunk: string) => void
): Promise<{ browser: ChildProcess; cdp: Cdp }> {
  const browser = spawn(executable, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-extensions', '--disable-gpu', 'about:blank',
  ], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let cdp: Cdp | undefined;
  try {
    const browserUrl = await new Promise<string>((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error(`Browser startup timed out: ${output}`)), 10_000);
      browser.stderr!.on('data', (chunk) => {
        output += String(chunk);
        log(String(chunk));
        const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
      browser.once('error', (error) => { clearTimeout(timeout); reject(error); });
    });
    let pageUrl = '';
    await until('isolated blank browser page', async () => {
      const pages = await (await fetch(`http://127.0.0.1:${new URL(browserUrl).port}/json/list`)).json() as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
      pageUrl = pages.find((page) => page.type === 'page' && page.url === 'about:blank')?.webSocketDebuggerUrl ?? '';
      return !!pageUrl;
    });
    cdp = new Cdp(pageUrl);
    await cdp.ready();
    return { browser, cdp };
  } catch (error) {
    cdp?.close();
    await stop(browser);
    throw error;
  }
}
