import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const root = path.resolve(`.activity-fixtures-${process.pid}-${randomUUID()}`);
fs.mkdirSync(root);
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'manager.db');

const {
  ACTIVITY_LIMITS, createSessionActivityHandler, getControlActivity, mergeActivityEvents,
  readSessionActivity, recordSessionActivity,
} = require('../src/nodes/sessions/session-activity');
const { getDb } = require('../src/db/db');
const { redactActivityText } = require('../src/nodes/sessions/activity-details');

let checks = 0;
async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}

function event(type: string, data: object = {}, extra: object = {}) {
  return { id: randomUUID(), type, timestamp: '2026-01-01T12:00:00Z', data, ...extra };
}

function fixture(events: object[] | string, id = randomUUID()): string {
  const directory = path.join(root, id);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'events.jsonl'),
    typeof events === 'string' ? events : events.map((item) => JSON.stringify(item)).join('\n') + '\n');
  return id;
}

async function invoke(handler: ReturnType<typeof createSessionActivityHandler>, id: string, headers: Record<string, string> = {}) {
  const response = { status: 200, headers: {} as Record<string, string>, body: null as any };
  const res = {
    setHeader: (key: string, value: string) => { response.headers[key] = value; },
    status: (value: number) => { response.status = value; return res; },
    json: (value: unknown) => { response.body = value; return res; },
  };
  await handler({
    params: { id }, headers, protocol: 'http',
    get: (key: string) => headers[key.toLowerCase()],
  } as any, res as any, () => {});
  return response;
}

function fieldOf(item: any, name: string) {
  assert.equal(item.execution?.status, 'available');
  const field = item.execution.fields.find((value: any) => value.name === name);
  assert.ok(field, `Missing ${name} field`);
  return field;
}

function byId(result: any, id: string) {
  const item = result.events.find((value: any) => value.id === `copilot:${id}`);
  assert.ok(item, `Missing ${id}`);
  return item;
}

async function main() {
  await check('normalizes turn, tool, process, and subagent lifecycle in stable order', async () => {
    const id = fixture([
      event('session.start'),
      event('user.message', { content: 'Investigate the fixture tool' }),
      event('assistant.turn_start', { turnId: 'turn' }),
      event('tool.execution_start', {
        toolCallId: 'call', toolName: 'bash',
        arguments: { command: 'echo fixture output', description: 'Check the fixture', apiKey: 'fixture-credential' },
      }),
      event('tool.execution_complete', {
        toolCallId: 'call', success: false,
        result: { content: 'Recorded failure output' },
        error: { message: 'Synthetic failure' }, exitCode: 2,
      }),
      event('subagent.started', { agentDisplayName: 'Reviewer', toolCallId: 'child' }),
      event('assistant.message', { content: 'The tool failed', reasoningText: 'TOP_SECRET_REASONING' }),
      event('assistant.turn_end', { turnId: 'turn' }),
      event('subagent.completed', { agentDisplayName: 'Reviewer', toolCallId: 'child' }),
    ]);
    const result = await readSessionActivity(id, root);
    assert.equal(result.status, 'available');
    assert.deepEqual(result.events.map((item: any) => item.kind),
      ['process', 'turn', 'turn', 'tool', 'tool', 'process', 'turn', 'turn', 'process']);
    assert.equal(result.events[3].title, 'bash started');
    assert.equal(result.events[4].title, 'bash failed');
    assert.equal(result.events[4].state, 'failed');
    assert.ok(result.events.every((item: any, index: number) => item.sequence === index + 1));
    assert.equal(fieldOf(result.events[3], 'purpose').value, 'Check the fixture');
    assert.equal(fieldOf(result.events[3], 'command').value, 'echo fixture output');
    assert.equal(fieldOf(result.events[4], 'output').value, 'Recorded failure output');
    assert.match(fieldOf(result.events[4], 'error').value, /Synthetic failure/);
    assert.equal(JSON.parse(fieldOf(result.events[4], 'exit').value).exitCode, 2);
    assert.equal(fieldOf(result.events[1], 'message').value, 'Investigate the fixture tool');
    assert.match(fieldOf(result.events[5], 'agent').value, /Reviewer/);
    const serialized = JSON.stringify(result);
    for (const secret of ['fixture-credential', 'TOP_SECRET_REASONING']) {
      assert.doesNotMatch(serialized, new RegExp(secret));
    }
    assert.match(result.privacyNotice, /never returned/);
  });

  await check('matches only explicit scoped calls and exposes trustworthy timestamps and duration', async () => {
    const id = fixture([
      event('tool.execution_start', { toolCallId: 'same', toolName: 'root', turnId: 't', arguments: { command: 'echo root' } }, { id: 'root-start' }),
      event('tool.execution_start', { toolCallId: 'same', toolName: 'child', parentToolCallId: 'parent', turnId: 't' }, { id: 'child-start', agentId: 'worker' }),
      event('tool.execution_complete', { toolCallId: 'same', parentToolCallId: 'parent', turnId: 't', success: true, result: { content: 'child output' } }, { id: 'child-end', agentId: 'worker', timestamp: '2026-01-01T12:00:01.250Z' }),
      event('tool.execution_complete', { toolCallId: 'same', turnId: 't', success: true, result: { content: 'root output' }, exitCode: 0 }, { id: 'root-end', timestamp: '2026-01-01T12:00:02Z' }),
    ]);
    const result = await readSessionActivity(id, root);
    const child = byId(result, 'child-end');
    assert.equal(child.toolName, 'child');
    assert.equal(child.execution.correlation, 'matched');
    assert.equal(child.execution.relatedEventId, 'copilot:child-start');
    assert.equal(child.execution.durationMs, 1250);
    assert.equal(child.execution.identifiers.agentId, 'worker');
    assert.equal(child.execution.identifiers.parentToolCallId, 'parent');
    assert.equal(child.execution.identifiers.turnId, 't');
    assert.equal(child.execution.startedAt, '2026-01-01T12:00:00Z');
    assert.equal(child.execution.completedAt, '2026-01-01T12:00:01.250Z');
    const main = byId(result, 'root-end');
    assert.equal(main.execution.durationMs, 2000);
    assert.equal(main.state, 'completed');
    assert.equal(fieldOf(main, 'command').value, 'echo root');
    assert.equal(fieldOf(byId(result, 'root-start'), 'output').value, 'root output');
  });

  await check('reused IDs, mismatched turns, missing starts, and out-of-order records never invent pairings', async () => {
    const id = fixture([
      event('tool.execution_complete', { toolCallId: 'backwards', success: true }, { id: 'back-end' }),
      event('tool.execution_start', { toolCallId: 'backwards', toolName: 'later' }, { id: 'back-start' }),
      event('tool.execution_start', { toolCallId: 'duplicate', toolName: 'one' }, { id: 'dup-one' }),
      event('tool.execution_complete', { toolCallId: 'duplicate', success: true }, { id: 'dup-end-one' }),
      event('tool.execution_start', { toolCallId: 'duplicate', toolName: 'two' }, { id: 'dup-two' }),
      event('tool.execution_complete', { toolCallId: 'duplicate', success: true }, { id: 'dup-end-two' }),
      event('tool.execution_start', { toolCallId: 'turn-conflict', toolName: 'a', turnId: 'one' }, { id: 'turn-start' }),
      event('tool.execution_complete', { toolCallId: 'turn-conflict', turnId: 'two' }, { id: 'turn-end' }),
      event('tool.execution_complete', { toolCallId: 'missing', exitCode: 0, result: { content: '' } }, { id: 'orphan' }),
      event('tool.execution_start', { toolName: 'missing ID' }, { id: 'no-id' }),
    ]);
    const result = await readSessionActivity(id, root);
    assert.equal(byId(result, 'back-end').execution.correlation, 'out_of_order');
    for (const name of ['dup-one', 'dup-two', 'dup-end-one', 'dup-end-two', 'turn-start', 'turn-end']) {
      assert.equal(byId(result, name).execution.correlation, 'ambiguous');
      assert.equal(byId(result, name).execution.relatedEventId, null);
      assert.equal(byId(result, name).execution.durationMs, null);
    }
    const orphan = byId(result, 'orphan');
    assert.equal(orphan.state, 'unknown');
    assert.match(orphan.title, /outcome unknown/);
    assert.equal(orphan.execution.correlation, 'unmatched');
    assert.equal(fieldOf(orphan, 'output').state, 'empty');
    assert.equal(fieldOf(orphan, 'arguments').state, 'unavailable');
    assert.equal(byId(result, 'no-id').execution.correlation, 'unmatched');
  });

  await check('legacy agent scope and reused IDs outside the displayed cap cannot cause cross-agent pairing', async () => {
    const legacy = await readSessionActivity(fixture([
      event('tool.execution_start', { toolCallId: 'same', agentId: 'a', toolName: 'agent-a' }, { id: 'a-start' }),
      event('tool.execution_complete', { toolCallId: 'same', agentId: 'b', success: true }, { id: 'b-end' }),
    ]), root);
    assert.equal(byId(legacy, 'a-start').execution.identifiers.agentId, 'a');
    assert.equal(byId(legacy, 'b-end').execution.correlation, 'unmatched');
    assert.equal(byId(legacy, 'b-end').execution.durationMs, null);
    const capped = await readSessionActivity(fixture([
      event('tool.execution_start', { toolCallId: 'reuse', toolName: 'old' }, { id: 'old-start' }),
      ...Array.from({ length: ACTIVITY_LIMITS.maxEvents }, () => event('assistant.message', { content: 'filler' })),
      event('tool.execution_start', { toolCallId: 'reuse', toolName: 'new' }, { id: 'new-start' }),
      event('tool.execution_complete', { toolCallId: 'reuse', success: true }, { id: 'reuse-end' }),
    ]), root);
    assert.equal(byId(capped, 'reuse-end').execution.correlation, 'ambiguous');
    assert.equal(byId(capped, 'reuse-end').execution.relatedEventId, null);
  });

  await check('missing or reversed timestamps cannot become fabricated durations', async () => {
    const id = fixture([
      event('tool.execution_start', { toolCallId: 'reverse' }, { id: 'reverse-start', timestamp: '2026-01-01T12:00:05Z' }),
      event('tool.execution_complete', { toolCallId: 'reverse', success: false }, { id: 'reverse-end' }),
      event('tool.execution_start', { toolCallId: 'no-time' }, { id: 'no-time-start', timestamp: undefined }),
      event('tool.execution_complete', { toolCallId: 'no-time', success: true }, { id: 'no-time-end' }),
    ]);
    const result = await readSessionActivity(id, root);
    for (const name of ['reverse-end', 'no-time-end']) {
      assert.equal(byId(result, name).execution.correlation, 'matched');
      assert.equal(byId(result, name).execution.durationMs, null);
      assert.match(byId(result, name).execution.notes.join(' '), /trustworthy duration/);
    }
    assert.equal(byId(result, 'no-time-start').execution.recordedAt, null);
  });

  await check('redacts structured credentials and embedded command/output secrets before API serialization', async () => {
    const command = [
      `curl -H 'Authorization: Bearer bearer-fixture-secret' https://example.invalid`,
      `curl -H 'X-CLI-Manager-Token: cli-fixture-secret' -H 'Cookie: sid=cookie-fixture-secret; other=cookie-two-secret'`,
      `OPENAI_API_KEY="env-fixture-secret" command --password 'flag-fixture-secret'`,
      `curl -u "fixture-user:userinfo-secret" https://url-user:url-password-secret@example.invalid`,
      `command --client-secret=client-flag-secret`,
    ].join('\n');
    const output = [
      'Build completed',
      'Authorization: Basic dXNlcjpiYXNpYy1maXh0dXJlLXNlY3JldA==',
      'Set-Cookie: session=response-cookie-secret; Secure; HttpOnly',
      'Bearer standalone-bearer-secret',
      'API_KEY=output-api-secret',
      '{"password":"json-password-secret","safe":"safe-json-value"}',
      'https://example.invalid/?sig=sas-signature-secret&safe=1',
      '-----BEGIN PRIVATE KEY-----\nprivate-key-fixture-secret\n-----END PRIVATE KEY-----',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nunterminated-key-fixture-secret',
    ].join('\n');
    const id = fixture([
      event('tool.execution_start', {
        toolCallId: 'secret-call', toolName: 'bash',
        arguments: {
          command, allowed: 'retain this value',
          nested: {
            apiKey: 'structured-api-secret', PASSWORD: 'structured-password-secret',
            Authorization: 'structured-auth-secret', 'X-CLI-Manager-Token': 'structured-cli-secret',
            Cookie: 'structured-cookie-secret', privateKey: 'structured-key-secret',
            access_token: 'structured-token-secret', credentials: { password: 'nested-credential-secret' },
          },
          encryptedContent: 'opaque-fixture-secret', reasoningText: 'reasoning-fixture-secret',
          image: 'binary-fixture-secret', base64: 'base64-fixture-secret',
        },
      }, { id: 'secret-start' }),
      event('tool.execution_complete', {
        toolCallId: 'secret-call', success: true, result: { content: output },
        error: { message: 'Authorization: Bearer error-bearer-secret', password: 'error-password-secret' },
      }, { id: 'secret-end' }),
      event('assistant.message', {
        content: 'API_KEY=message-api-secret\nUseful message excerpt',
        reasoningText: 'hidden-model-reasoning-secret',
        reasoningOpaque: 'hidden-opaque-reasoning-secret',
      }, { id: 'message' }),
    ]);
    const result = await readSessionActivity(id, root);
    const serialized = JSON.stringify(result);
    const secrets = [
      'bearer-fixture-secret', 'cli-fixture-secret', 'cookie-fixture-secret', 'cookie-two-secret',
      'env-fixture-secret', 'flag-fixture-secret', 'userinfo-secret', 'url-password-secret', 'client-flag-secret',
      'dXNlcjpiYXNpYy1maXh0dXJlLXNlY3JldA==', 'response-cookie-secret', 'standalone-bearer-secret',
      'output-api-secret', 'json-password-secret', 'sas-signature-secret', 'private-key-fixture-secret',
      'unterminated-key-fixture-secret', 'structured-api-secret', 'structured-password-secret',
      'structured-auth-secret', 'structured-cli-secret', 'structured-cookie-secret', 'structured-key-secret',
      'structured-token-secret', 'nested-credential-secret', 'opaque-fixture-secret', 'reasoning-fixture-secret',
      'binary-fixture-secret', 'base64-fixture-secret', 'error-bearer-secret', 'error-password-secret',
      'message-api-secret', 'hidden-model-reasoning-secret', 'hidden-opaque-reasoning-secret',
    ];
    for (const secret of secrets) assert.ok(!serialized.includes(secret), `Leaked ${secret}`);
    assert.match(serialized, /retain this value/);
    assert.match(serialized, /Build completed/);
    assert.match(serialized, /Useful message excerpt/);
    assert.ok(result.detailStats.redactedEvents >= 2);
    const args = JSON.parse(fieldOf(byId(result, 'secret-start'), 'arguments').value);
    assert.equal(args.nested.PASSWORD, '[REDACTED]');
    assert.match(args.reasoningText, /OMITTED/);
    assert.ok(!('raw' in byId(result, 'secret-start').execution));
  });

  await check('sanitizes known tokens, terminal controls, folded headers, binary data and command credentials', () => {
    for (const [input, secret] of [
      ['ghp_' + 'a'.repeat(30), 'ghp_' + 'a'.repeat(30)],
      ['github_pat_' + 'b'.repeat(30), 'github_pat_' + 'b'.repeat(30)],
      ['Authorization: Bearer\n folded-auth-secret', 'folded-auth-secret'],
      ['curl --api-key cli-api-secret', 'cli-api-secret'],
      ['data:image/png;base64,' + 'A'.repeat(120), 'A'.repeat(120)],
      ['Basic YmFzaWMtY3JlZGVudGlhbA==', 'YmFzaWMtY3JlZGVudGlhbA=='],
      ['\u001b[31mAPI_KEY=colored-secret\u001b[0m', 'colored-secret'],
      ['password="unterminated quoted secret phrase', 'quoted secret phrase'],
      ['password="first\\"quoted-secret-fragment"', 'quoted-secret-fragment'],
      ['{\\"password\\":\\"escaped-json-secret\\"}', 'escaped-json-secret'],
      ['curl --user=username:long-user-secret', 'long-user-secret'],
      ['curl --proxy-user username:proxy-user-secret', 'proxy-user-secret'],
      ['PRIVATE_KEY=private-assignment-secret', 'private-assignment-secret'],
      ['{"reasoningText":"embedded-thinking-secret"}', 'embedded-thinking-secret'],
    ]) {
      const result = redactActivityText(input);
      assert.ok(!result.text.includes(secret), `Leaked ${secret}`);
      assert.ok(result.redacted || result.omitted);
    }
  });

  await check('caps field/excerpt size, collections, nesting, node counts and the total serialized detail budget', async () => {
    const id = fixture([
      event('tool.execution_start', {
        toolCallId: 'collection', toolName: 'bash',
        arguments: { items: Array.from({ length: 100 }, (_, index) => `item ${index}`) },
      }, { id: 'collection' }),
      event('assistant.message', { content: 'public text '.repeat(1000) }, { id: 'excerpt' }),
      ...Array.from({ length: 60 }, (_, index) => event('tool.execution_start', {
        toolCallId: `budget-${index}`, toolName: 'bash',
        arguments: { command: 'public command words '.repeat(550) },
      }, { id: `budget-${index}` })),
    ]);
    const result = await readSessionActivity(id, root);
    const detailBytes = result.events.reduce((total: number, item: any) =>
      total + (item.execution ? Buffer.byteLength(JSON.stringify(item.execution)) : 0), 0);
    assert.ok(detailBytes <= ACTIVITY_LIMITS.maxDetailBytes);
    assert.equal(result.detailStats.returnedBytes, detailBytes);
    assert.ok(result.detailStats.omittedEvents > 0);
    assert.ok(result.warnings.some((warning: any) => warning.code === 'detail_limits'));
    assert.equal(byId(result, 'budget-59').execution.status, 'available');
    for (const item of result.events) {
      if (item.execution?.status !== 'available') continue;
      assert.ok(item.execution.fields.length <= ACTIVITY_LIMITS.maxFieldsPerEvent);
      for (const field of item.execution.fields) assert.ok(field.value.length <= ACTIVITY_LIMITS.maxFieldChars);
    }
    const small = await readSessionActivity(fixture([
      event('tool.execution_start', { toolCallId: 'collection', arguments: { items: Array.from({ length: 100 }, (_, index) => `item ${index}`) } }, { id: 'items' }),
      event('tool.execution_start', { toolCallId: 'nodes', arguments: Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => 'x')) }, { id: 'nodes' }),
      event('assistant.message', { content: 'public text '.repeat(1000) }, { id: 'short-message' }),
    ]), root);
    assert.equal(JSON.parse(fieldOf(byId(small, 'items'), 'arguments').value).items.length, ACTIVITY_LIMITS.maxCollectionEntries);
    assert.equal(fieldOf(byId(small, 'items'), 'arguments').truncated, true);
    assert.equal(fieldOf(byId(small, 'short-message'), 'message').value.length, ACTIVITY_LIMITS.messageExcerptChars);
    const nodes = JSON.parse(fieldOf(byId(small, 'nodes'), 'arguments').value);
    const countNodes = (value: any): number => 1 + (Array.isArray(value) ? value.reduce((sum: number, item: any) => sum + countNodes(item), 0) : 0);
    assert.ok(countNodes(nodes) <= ACTIVITY_LIMITS.maxNodesPerField);
  });

  await check('deep, oversized, binary and malformed inputs stay bounded and explicit', async () => {
    const deep = '{"type":"tool.execution_start","data":{"toolCallId":"deep","arguments":{"value":'
      + '['.repeat(10_000) + '"deep fixture"' + ']'.repeat(10_000) + '}}}\n';
    const result = await readSessionActivity(fixture(deep), root);
    assert.equal(result.status, 'available');
    assert.equal(fieldOf(result.events[0], 'arguments').truncated, true);
    assert.match(fieldOf(result.events[0], 'arguments').value, /limit reached/);
    const mixed = await readSessionActivity(fixture([
      event('tool.execution_complete', { toolCallId: 'binary', result: { content: [{ type: 'image', data: 'binary-must-not-leak' }, { type: 'text', text: 'Text only output' }] } }, { id: 'binary' }),
      event('assistant.message', { content: 'large input '.repeat(30_000) }),
      event('assistant.reasoning', { content: 'private reasoning never returned' }),
    ]), root);
    assert.equal(mixed.window.oversizedLines, 1);
    assert.doesNotMatch(JSON.stringify(mixed), /binary-must-not-leak|private reasoning never returned/);
    assert.match(fieldOf(byId(mixed, 'binary'), 'output').value, /Text only output/);
    const encoded = await readSessionActivity(fixture([
      event('tool.execution_start', { arguments: {
        attachment: { type: 'image', data: 'short-binary-secret' },
        payload: { encoding: 'base64', data: 'c2hvcnQ=' },
        payloadBase64: 'short-encoded-secret',
      } }),
    ]), root);
    assert.doesNotMatch(JSON.stringify(encoded), /short-binary-secret|c2hvcnQ=|short-encoded-secret/);
    const invalid = fixture('');
    fs.writeFileSync(path.join(root, invalid, 'events.jsonl'), Buffer.concat([
      Buffer.from('{"type":"assistant.message","data":{"content":"'), Buffer.from([0xff]), Buffer.from('"}}\n'),
    ]));
    assert.equal((await readSessionActivity(invalid, root)).window.malformedLines, 1);
  });

  await check('appending a completion enriches the same stable start row without changing its key', async () => {
    const id = fixture([event('tool.execution_start', { toolCallId: 'live-call', toolName: 'bash', arguments: { command: 'echo live' } }, { id: 'live-start' })]);
    const before = await readSessionActivity(id, root);
    assert.equal(byId(before, 'live-start').execution.correlation, 'unmatched');
    fs.appendFileSync(path.join(root, id, 'events.jsonl'),
      JSON.stringify(event('tool.execution_complete', { toolCallId: 'live-call', success: true, result: { content: 'Live completion' } }, { id: 'live-end', timestamp: '2026-01-01T12:00:03Z' })) + '\n');
    const after = await readSessionActivity(id, root);
    assert.equal(after.events[0].id, before.events[0].id);
    assert.equal(byId(after, 'live-start').execution.correlation, 'matched');
    assert.equal(byId(after, 'live-start').execution.durationMs, 3000);
    assert.equal(fieldOf(byId(after, 'live-start'), 'output').value, 'Live completion');
  });

  await check('deduplicates by stable ID and orders equal timestamps deterministically', () => {
    const common = {
      sequence: 99, source: 'manager', kind: 'status', timestamp: '2026-01-01T00:00:00Z',
      title: 'Status', detail: '', state: 'waiting', toolName: null,
    };
    const result = mergeActivityEvents(
      [{ ...common, id: 'manager:b' }, { ...common, id: 'manager:a' }],
      [{ ...common, id: 'manager:a', title: 'Latest duplicate' }]
    );
    assert.deepEqual(result.map((item: any) => item.id), ['manager:b', 'manager:a']);
    assert.equal(result[1].title, 'Latest duplicate');
    assert.deepEqual(result.map((item: any) => item.sequence), [1, 2]);
  });

  await check('bounds history and safely reports malformed or partial writes', async () => {
    const values = Array.from({ length: ACTIVITY_LIMITS.maxEvents + 12 }, () =>
      event('assistant.turn_start'));
    const id = fixture(values.map((value) => JSON.stringify(value)).join('\n') + '\nnot-json\n{"type":');
    const result = await readSessionActivity(id, root);
    assert.equal(result.events.length, ACTIVITY_LIMITS.maxEvents);
    assert.equal(result.window.omittedEvents, 12);
    assert.equal(result.window.malformedLines, 1);
    assert.equal(result.window.incompleteTail, true);
    assert.equal(result.partial, true);
    assert.equal(result.truncated, true);
  });

  await check('authoritative endpoint remains non-empty without a linked Copilot turn', async () => {
    const control = [{
      id: 'manager:created', sequence: 1, source: 'manager', kind: 'process',
      timestamp: '2026-01-01T00:00:00Z', title: 'Session created', detail: '',
      state: 'created', toolName: null,
    }];
    const handler = createSessionActivityHandler(
      () => ({ id: 'session', status: 'idle', created_at: '2026-01-01T00:00:00Z', copilot_session_id: null }),
      undefined,
      () => control
    );
    const response = await invoke(handler, 'session');
    assert.equal(response.status, 200);
    assert.equal(response.body.linked, false);
    assert.equal(response.body.status, 'available');
    assert.equal(response.body.events[0].title, 'Session created');
    assert.equal(response.headers['Cache-Control'], 'no-store');
  });

  await check('persists safe status/link activity and synthesizes current links', () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO sessions (id, name, token, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('source', 'Source', randomUUID(), 'waiting', '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z');
    db.prepare(
      `INSERT INTO sessions (id, name, token, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('target', 'Target', randomUUID(), 'idle', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    db.prepare(
      `INSERT INTO context_links
       (id, source_session_id, target_session_id, link_type)
       VALUES ('link', 'source', 'target', 'summary')`
    ).run();
    recordSessionActivity(['source'], {
      kind: 'status', title: 'Status changed to waiting', detail: 'Previously running', state: 'waiting',
    }, '2026-01-01T00:01:00Z');
    recordSessionActivity(['source', 'target'], {
      kind: 'context_link', title: 'Context link removed', detail: '', state: 'removed',
    }, '2026-01-01T00:02:00Z');
    const events = getControlActivity({
      id: 'source', status: 'waiting', created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:01:00Z', copilot_session_id: null,
    });
    assert.ok(events.some((item: any) => item.title === 'Status changed to waiting'));
    assert.ok(events.some((item: any) => item.title === 'summary link active'));
    assert.ok(events.some((item: any) => item.title === 'Context link removed'));
    assert.doesNotMatch(JSON.stringify(events), /token|custom_definition/);
  });

  await check('rich details remain selected-session-only and symlink-safe', async () => {
    const selected = fixture([event('tool.execution_start', {
      toolCallId: 'selected', toolName: 'bash', toolDescription: 'Runtime purpose',
      command: 'echo selected', arguments: { password: 'endpoint-secret' },
    })]);
    const other = fixture([event('assistant.message', { content: 'Other-session-fixture-content' })]);
    let lookups = 0;
    const reads: string[] = [];
    const handler = createSessionActivityHandler(() => {
      lookups++;
      return { copilot_session_id: selected };
    }, (id: string) => {
      reads.push(id);
      return readSessionActivity(id, root);
    }, () => []);
    const response = await invoke(handler, 'selected');
    assert.equal(response.status, 200);
    assert.deepEqual(reads, [selected]);
    assert.doesNotMatch(JSON.stringify(response.body), /endpoint-secret|Other-session-fixture-content/);
    assert.equal(fieldOf(response.body.events[0], 'purpose').value, 'Runtime purpose');
    assert.equal(fieldOf(response.body.events[0], 'command').value, 'echo selected');
    assert.equal(lookups, 1);
    const link = randomUUID();
    fs.symlinkSync(path.join(root, other), path.join(root, link));
    const linked = await readSessionActivity(link, root);
    assert.equal(linked.status, 'unavailable');
    assert.equal(linked.events.length, 0);
    assert.equal((await readSessionActivity('../not-a-session', root)).status, 'unavailable');
  });

  await check('rejects unsafe IDs before reading activity', async () => {
    let lookups = 0;
    const handler = createSessionActivityHandler(() => {
      lookups++;
      return null;
    });
    const bad = await invoke(handler, '../other');
    assert.equal(bad.status, 400);
    assert.equal(lookups, 0);
  });
}

main()
  .then(() => console.log(`\n${checks} session activity checks passed`))
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
