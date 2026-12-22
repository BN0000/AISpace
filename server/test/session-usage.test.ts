import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSessionUsageHandler, readSessionUsage } from '../src/nodes/sessions/session-usage';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
const id = randomUUID();
fs.mkdirSync(path.join(root, id));
const file = path.join(root, id, 'events.jsonl');

let checks = 0;
async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}

function record(usageId: string, model: string, tokens: Record<string, number>, nanoAiu = 1e9, source = id) {
  return JSON.stringify({
    type: 'session.usage_record',
    timestamp: '2026-01-01T12:00:00Z',
    data: {
      usage: {
        accounting: { sourceSessionId: source, sequence: 1, usageId },
        model,
        copilotUsage: {
          tokenDetails: Object.entries(tokens).map(([tokenType, tokenCount]) => ({ tokenType, tokenCount })),
          totalNanoAiu: nanoAiu,
        },
      },
    },
  });
}

function checkpoint(premium: number, nanoAiu: number) {
  return JSON.stringify({
    type: 'session.usage_checkpoint',
    timestamp: '2026-01-01T12:05:00Z',
    data: { totalPremiumRequests: premium, totalNanoAiu: nanoAiu },
  });
}

async function main() {
  await check('a session without a log is unavailable', async () => {
    const usage = await readSessionUsage(randomUUID(), root);
    assert.equal(usage.available, false);
    assert.equal((await readSessionUsage('../etc', root)).available, false);
  });

  fs.writeFileSync(file, [
    JSON.stringify({ type: 'assistant.message', data: { content: 'hi "session.usage_record"' } }),
    record('a', 'opus', { input: 10, cache_read: 1000, cache_write: 50, cache_write_1h: 5, output: 20 }),
    record('a', 'opus', { input: 10, cache_read: 1000, cache_write: 50, output: 20 }),
    record('b', 'haiku', { input: 1, cache_read: 100, output: 2 }, 1e9, 'sub-agent'),
    checkpoint(15, 5e9),
    record('c', 'opus', { input: 3, output: 4 }, 2e9),
    '',
  ].join('\n'));

  await check('adds every model call once, by type and by model, sub-agents included', async () => {
    const usage = await readSessionUsage(id, root);
    assert.equal(usage.available, true);
    assert.equal(usage.calls, 3);
    assert.deepEqual(usage.tokens, { input: 14, cacheRead: 1100, cacheWrite: 55, output: 26, total: 1195 });
    assert.deepEqual(usage.models.map((m) => [m.model, m.calls, m.total]), [['opus', 2, 1092], ['haiku', 1, 103]]);
  });

  await check('premium requests and AI credits come from the newest checkpoint plus later calls', async () => {
    const usage = await readSessionUsage(id, root);
    assert.equal(usage.premiumRequests, 15);
    assert.equal(usage.aiCredits, 7);
  });

  await check('reads only what was appended, including a line written in two parts', async () => {
    const next = record('d', 'opus', { output: 100 }, 1e9);
    fs.appendFileSync(file, next.slice(0, 40));
    assert.equal((await readSessionUsage(id, root)).calls, 3);
    fs.appendFileSync(file, `${next.slice(40)}\n${checkpoint(30, 20e9)}\n`);
    const usage = await readSessionUsage(id, root);
    assert.equal(usage.calls, 4);
    assert.equal(usage.tokens.output, 126);
    assert.equal(usage.premiumRequests, 30);
    assert.equal(usage.aiCredits, 20);
  });

  await check('a replaced log is read again from the start', async () => {
    fs.rmSync(file);
    fs.writeFileSync(file, `${record('z', 'opus', { input: 1 })}\n`);
    const usage = await readSessionUsage(id, root);
    assert.equal(usage.calls, 1);
    assert.equal(usage.tokens.total, 1);
    assert.equal(usage.premiumRequests, null);
    assert.equal(usage.aiCredits, 1);
  });

  await check('the route explains sessions that never started Copilot and 404s unknown ones', async () => {
    const respond = async (sessionId: string) => {
      let status = 200;
      let body: any;
      const res: any = {
        setHeader() {},
        status(code: number) { status = code; return res; },
        json(value: unknown) { body = value; return res; },
      };
      const handler = createSessionUsageHandler((sid) => (sid === 'known' ? { copilot_session_id: null } : undefined));
      await handler({ params: { id: sessionId } } as any, res, () => {});
      return { status, body };
    };
    const known = await respond('known');
    assert.equal(known.status, 200);
    assert.equal(known.body.available, false);
    assert.match(known.body.reason, /not started/);
    assert.equal((await respond('missing')).status, 404);
  });

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${checks}/${checks} session usage checks passed`);
}

main().catch((error) => {
  fs.rmSync(root, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
});
