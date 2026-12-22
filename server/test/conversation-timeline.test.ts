import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

const root = path.join(`.conversation-timeline-tests-${randomUUID()}`);
const sessionId = '11111111-1111-4111-8111-111111111111';
const stateDir = path.resolve(root, 'home', '.copilot', 'session-state');
const storePath = path.resolve(root, 'home', '.copilot', 'session-store.db');
fs.mkdirSync(path.join(stateDir, sessionId), { recursive: true });
process.env.HOME = path.resolve(root, 'home');
process.env.COPILOT_SESSION_STORE_PATH = storePath;
process.env.CLI_MANAGER_SESSION_STATE_DIR = stateDir;
process.env.COPILOT_APP_DB_PATH = path.resolve(root, 'home', '.copilot', 'data.db');
const store = new Database(storePath);
store.pragma('journal_mode = WAL');
store.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY);
  CREATE TABLE turns (
    session_id TEXT, turn_index INTEGER, user_message TEXT,
    assistant_response TEXT, timestamp TEXT
  );
`);
store.prepare('INSERT INTO sessions VALUES (?)').run(sessionId);
const insert = store.prepare('INSERT INTO turns VALUES (?, ?, ?, ?, ?)');
insert.run(sessionId, 0, 'Explain the fixture', 'Saved answer', '2026-09-13T10:00:00Z');

const { getCopilotSessionTurns, getCopilotSessionMaxTurnIndex, getCopilotStoreSignature } = require('../src/cli/copilot-store');
const { buildContextBlocks } = require('../src/cli/context-blocks');
const { getCopilotEventLogSignature } = require('../src/cli/copilot-events');
const { watchCopilotAppChanges } = require('../src/cli/copilot-app-sync');
const { readConversationTimeline, createConversationTimelineHandler, CONVERSATION_LIMITS } = require('../src/cli/conversation-timeline');
const { watchConversationSession } = require('../src/cli/conversation-watch');

let checks = 0;
async function check(name: string, run: () => void | Promise<void>) {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}
const wait = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, reason: string) {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline) await wait(20);
  assert.ok(predicate(), reason);
}
function event(type: string, data: object = {}, extra: object = {}) {
  return { id: randomUUID(), type, timestamp: '2026-09-13T10:02:00Z', data, ...extra };
}
function log(id: string) { return path.join(stateDir, id, 'events.jsonl'); }
function fixture(events: object[] | string, id = randomUUID()): string {
  fs.mkdirSync(path.join(stateDir, id), { recursive: true });
  fs.writeFileSync(log(id), typeof events === 'string'
    ? events : events.map((item) => JSON.stringify(item)).join('\n') + '\n');
  return id;
}
function saved(id: string, index: number, user: string | null, answer: string | null, timestamp = '2026-09-13T10:02:00Z') {
  store.prepare('INSERT OR IGNORE INTO sessions VALUES (?)').run(id);
  insert.run(id, index, user, answer, timestamp);
}
function liveText(result: any) { return result.live.messages.map((message: any) => message.content).join('\n'); }

async function writeOrderRegression() {
  const changes: any[] = [];
  fixture([], sessionId);
  const watcher = watchCopilotAppChanges(
    (change: any) => changes.push(change),
    { appDbPath: process.env.COPILOT_APP_DB_PATH, sessionStateDir: stateDir, debounceMs: 10 }
  );
  // The open timeline uses a direct log watch; directory notifications can miss writes on macOS.
  const selectedWatcher = watchConversationSession(
    sessionId,
    () => changes.push({ copilotSessionIds: [sessionId] }),
    { stateDir, debounceMs: 10 }
  );
  try {
    const initial = await readConversationTimeline(sessionId);
    assert.equal(initial.blocks[0].turns[0].assistant_response, 'Saved answer');
    changes.length = 0;
    const events = [
      event('user.message', { content: 'Explain the fixture' }, { timestamp: '2026-09-13T10:00:00Z' }),
      event('assistant.message', { content: 'Saved answer' }),
      { id: 'user-1', type: 'user.message', timestamp: '2026-09-13T10:01:00Z',
        data: { content: 'Continue with fresh message content' } },
      { id: 'answer-1', type: 'assistant.message', timestamp: '2026-09-13T10:01:01Z',
        data: { messageId: 'message-1', content: 'Fresh recorded answer' } },
    ];
    fs.appendFileSync(log(sessionId), events.map((item) => JSON.stringify(item)).join('\n') + '\n');
    await waitFor(() => changes.some((change) => change.copilotSessionIds.includes(sessionId)),
      'The event-log write should notify the affected session.');
    const signature = getCopilotEventLogSignature(sessionId);
    const storeSignature = getCopilotStoreSignature();
    const stale = buildContextBlocks(getCopilotSessionTurns(sessionId, 500, null, true));
    assert.doesNotMatch(JSON.stringify(stale), /Fresh recorded answer/);
    const live = await readConversationTimeline(sessionId);
    assert.equal(live.blocks[0].turns[0].assistant_response, 'Saved answer');
    assert.deepEqual(live.live.messages.map((message: any) => message.content),
      ['Continue with fresh message content', 'Fresh recorded answer']);
    assert.equal(getCopilotSessionMaxTurnIndex(sessionId), 0);
    assert.equal(live.blocks[0].end_turn_index, 0);
    assert.ok(live.live.messages.every((message: any) => !('turn_index' in message)
      && !('end_turn_index' in message)));

    changes.length = 0;
    insert.run(sessionId, 1, 'Continue with fresh message content',
      'Fresh recorded answer', '2026-09-13T10:01:00Z');
    await waitFor(() => changes.some((change) => change.storeChanged), 'The WAL commit should emit a notification.');
    assert.equal(getCopilotEventLogSignature(sessionId), signature);
    assert.notEqual(getCopilotStoreSignature(), storeSignature);
    const updated = await readConversationTimeline(sessionId);
    assert.match(JSON.stringify(updated.blocks), /Fresh recorded answer/);
    assert.deepEqual(updated.live.messages, []);
    assert.ok(changes.some((change) => change.storeChanged),
      'A later SQLite projection commit must notify Conversation even when the event log does not change.');
    assert.equal(updated.blocks[0].id, stale[0].id,
      'A growing logical block must keep its expanded identity.');
    assert.equal(updated.blocks[0].end_turn_index, 1);
    assert.equal(getCopilotSessionTurns(sessionId, 500, 0).length, 1);
  } finally {
    selectedWatcher.close();
    watcher.close();
  }
}

async function main() {
  await check('event-before-projection refresh returns fresh text, then durable-only commits refresh and dedupe it', writeOrderRegression);

  await check('selected open-descriptor log writes refresh actual message content, ignore other logs, and close cleanly', async () => {
    const selected = fixture([]);
    const other = fixture([]);
    const child = fixture([]);
    const results: Promise<any>[] = [];
    const watcher = watchConversationSession(selected, () => {
      results.push(readConversationTimeline(selected));
    }, { stateDir, debounceMs: 10 });
    const fd = fs.openSync(log(selected), 'a');
    try {
      await wait();
      results.length = 0;
      fs.writeSync(fd, JSON.stringify(event('user.message', { content: 'Fresh open-handle prompt' })) + '\n');
      fs.writeSync(fd, JSON.stringify(event('assistant.message', { content: 'Fresh open-handle answer' })) + '\n');
      await wait();
      assert.ok(results.length, 'an already-open selected log must emit invalidation');
      const snapshots = await Promise.all(results);
      assert.match(liveText(snapshots[snapshots.length - 1]), /Fresh open-handle answer/);
      const count = results.length;
      fs.appendFileSync(log(other), JSON.stringify(event('assistant.message', { content: 'Other session' })) + '\n');
      fs.appendFileSync(log(child), JSON.stringify(event('assistant.message', { content: 'Child session' })) + '\n');
      await wait();
      assert.equal(results.length, count);
      watcher.close();
      fs.writeSync(fd, JSON.stringify(event('assistant.message', { content: 'After unsubscribe' })) + '\n');
      await wait();
      assert.equal(results.length, count);
    } finally {
      watcher.close();
      fs.closeSync(fd);
      await Promise.all(results);
    }
  });

  await check('selected watches reattach after file replacement and flush before continuous writing stops', async () => {
    const selected = fixture([]);
    let calls = 0;
    const watcher = watchConversationSession(selected, () => calls++, { stateDir, debounceMs: 15 });
    let fd: number | undefined;
    try {
      await wait();
      fs.renameSync(log(selected), `${log(selected)}.old`);
      fixture([], selected);
      await wait();
      calls = 0;
      fd = fs.openSync(log(selected), 'a');
      for (let index = 0; index < 30; index++) {
        fs.writeSync(fd, JSON.stringify(event('assistant.message', { content: `Fresh continuous answer ${index}` })) + '\n');
        await wait(5);
        if (index === 20) assert.ok(calls >= 2, 'a sliding debounce must not wait for silence');
      }
      await wait();
      assert.match(liveText(await readConversationTimeline(selected)), /Fresh continuous answer 29/);
      assert.ok(calls < 30, 'bursts should be coalesced');
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      watcher.close();
    }
  });

  await check('identified deltas dedupe and are replaced only by their matching final message', async () => {
    const delta = event('assistant.message_delta', { messageId: 'answer', deltaContent: 'Fresh' });
    const final = event('assistant.message', { messageId: 'answer', content: 'Fresh final answer.' });
    const id = fixture([
      event('user.message', { content: 'Explain streaming' }), delta, delta,
      event('assistant.message_delta', { messageId: 'answer', deltaContent: ' partial' }),
    ]);
    let result = await readConversationTimeline(id);
    assert.equal(result.live.messages[1].content, 'Fresh partial');
    assert.equal(result.live.messages[1].state, 'streaming');
    const stableId = result.live.messages[1].id;
    fs.appendFileSync(log(id), [final, final,
      event('assistant.message_delta', { messageId: 'answer', deltaContent: 'Do not duplicate a final' }),
    ].map((item) => JSON.stringify(item)).join('\n') + '\n');
    result = await readConversationTimeline(id);
    assert.equal(result.live.messages.length, 2);
    assert.equal(result.live.messages[1].content, 'Fresh final answer.');
    assert.equal(result.live.messages[1].state, 'recorded');
    assert.equal(result.live.messages[1].id, stableId);
  });

  await check('unproven duplicates and unidentified fragments are not silently combined', async () => {
    const id = fixture([
      event('user.message', { content: 'Repeat' }),
      event('assistant.message', { messageId: 'one', content: 'Same words' }),
      event('assistant.message', { messageId: 'two', content: 'Same words' }),
      event('assistant.message_delta', { deltaContent: 'Unidentified fragment' }),
      { type: 'assistant.message_delta', data: { messageId: 'missing-event-id', deltaContent: 'Unidentified fragment' } },
    ]);
    const result = await readConversationTimeline(id);
    assert.equal(result.live.messages.filter((message: any) => message.content === 'Same words').length, 2);
    assert.doesNotMatch(liveText(result), /Unidentified fragment/);
    assert.ok(result.live.warnings.some((warning: any) => warning.code === 'unidentified_delta'));
  });

  await check('partial JSONL writes finish on refresh without losing prior messages or inventing text', async () => {
    const user = event('user.message', { content: 'Prior visible prompt' });
    const answer = JSON.stringify(event('assistant.message', { content: 'Fresh completed write' }));
    const id = fixture(`${JSON.stringify(user)}\n${answer.slice(0, -8)}`);
    let result = await readConversationTimeline(id);
    assert.equal(result.live.window.incompleteTail, true);
    assert.equal(liveText(result), 'Prior visible prompt');
    const stableId = result.live.messages[0].id;
    fs.appendFileSync(log(id), answer.slice(-8));
    result = await readConversationTimeline(id);
    assert.equal(result.live.window.incompleteTail, false);
    assert.match(liveText(result), /Fresh completed write/);
    assert.equal(result.live.messages[0].id, stableId);
    const malformed = fixture(`{invalid}\n${JSON.stringify(event('assistant.message', { content: 'After malformed record' }))}\n`);
    result = await readConversationTimeline(malformed);
    assert.equal(result.live.window.malformedLines, 1);
    assert.equal(liveText(result), 'After malformed record');
    const gapped = fixture([
      user, event('assistant.message_delta', { messageId: 'gapped', deltaContent: 'Partial before a bad record' }),
    ]);
    fs.appendFileSync(log(gapped), `{invalid}\n${JSON.stringify(event('assistant.message',
      { messageId: 'gapped', content: 'Fresh final after a bad record' }))}\n`);
    result = await readConversationTimeline(gapped);
    assert.equal(result.live.messages[1].content, 'Fresh final after a bad record');
    assert.equal(result.live.messages[1].state, 'recorded');
    const deep = `{"id":"deep","type":"assistant.message","data":{"content":"Fresh text with deep irrelevant metadata","ignored":${'['.repeat(10000)}0${']'.repeat(10000)}}}\n`;
    assert.equal(liveText(await readConversationTimeline(fixture(deep))), 'Fresh text with deep irrelevant metadata');
  });

  await check('main-only projection rejects child scope, inherited child turn IDs, tools and reasoning', async () => {
    const id = randomUUID();
    const other = fixture([event('assistant.message', { content: 'NEVER_READ_CHILD_LOG' })]);
    fixture([
      event('user.message', { content: 'Root prompt' }),
      event('assistant.turn_start', { turnId: 'root-turn' }),
      event('assistant.turn_start', { turnId: 'child-turn', parentToolCallId: 'task-call' }),
      event('assistant.message', { turnId: 'child-turn', content: 'NEVER_SHOW_CHILD_TURN' }),
      event('user.message', { content: 'NEVER_SHOW_CHILD_PROMPT' }, { agentId: 'child-agent' }),
      event('assistant.message', { content: 'NEVER_SHOW_FOREIGN' }, { sessionId: other }),
      event('assistant.message', { parentSessionId: id, content: 'NEVER_SHOW_NESTED' }),
      event('assistant.message', { messageId: 'child-message', content: 'NEVER_SHOW_LATE_SCOPE' }),
      event('assistant.message', { messageId: 'child-message', agentId: 'child-agent', content: 'NEVER_SHOW_LATE_SCOPE' }),
      event('tool.execution_complete', { content: 'NEVER_SHOW_TOOL_OUTPUT', childSessionId: other }),
      event('assistant.reasoning', { content: 'NEVER_SHOW_REASONING' }),
      event('assistant.reasoning_delta', { deltaContent: 'NEVER_SHOW_REASONING' }),
      event('assistant.message', { turnId: 'root-turn', content: 'Fresh root answer', reasoning: 'NEVER_SHOW_REASONING' },
        { parentId: 'previous-journal-event' }),
    ], id);
    const opened: string[] = [];
    const originalOpen = fs.promises.open;
    fs.promises.open = (async (...args: Parameters<typeof fs.promises.open>) => {
      opened.push(String(args[0]));
      return originalOpen(...args);
    }) as typeof fs.promises.open;
    try {
      const result = await readConversationTimeline(id);
      assert.deepEqual(opened, [log(id)]);
      assert.equal(liveText(result), 'Root prompt\nFresh root answer');
      assert.doesNotMatch(JSON.stringify(result), /NEVER_/);
    } finally {
      fs.promises.open = originalOpen;
    }
  });

  await check('old-session review capture survives pasted images, empty saved autopilot turns, reused child turn IDs and a cancelled last turn', async () => {
    const { readLatestConversationAnswer } = require('../src/cli/conversation-timeline');
    const image = JSON.stringify({ type: 'session.binary_asset', data: { asset: 'A'.repeat(CONVERSATION_LIMITS.maxLineBytes + 10) } });
    const id = fixture([
      event('user.message', { content: 'Summarize', turnId: '0' }, { timestamp: '2026-09-13T10:00:00.000Z' }),
      event('assistant.turn_start', { turnId: '0' }),
      event('assistant.turn_start', { turnId: '0' }, { agentId: 'child-agent' }),
      event('assistant.message', { turnId: '0', content: 'NEVER_CHILD_TEXT' }, { agentId: 'child-agent' }),
      event('assistant.message', { turnId: '0', messageId: 'root-final', content: 'Root answer after a sub-agent' }),
    ].map((item) => JSON.stringify(item)).join('\n') + `\n${image}\n`);
    // Autopilot turns can be saved a millisecond after the prompt, with a different prompt text and no answer.
    saved(id, 0, 'yes', '', '2026-09-13T10:00:00.001Z');
    assert.deepEqual(await readLatestConversationAnswer(id), { content: 'Root answer after a sub-agent', question: 'Summarize' });
    fs.appendFileSync(log(id), `${JSON.stringify(event('user.message', { content: 'Next step', turnId: '0' }, { timestamp: '2026-09-13T10:05:00Z' }))}\n${JSON.stringify(event('abort'))}\n`);
    assert.match((await readLatestConversationAnswer(id)).reason, /Wait for a complete AI answer/, 'a log still being written is not guessed');
    const cancelled = await readLatestConversationAnswer(id, -1);
    assert.equal(cancelled.content, 'Root answer after a sub-agent');
    assert.equal(cancelled.question, 'Summarize');
    assert.match(cancelled.notice, /previous complete answer/);
  });

  await check('matching requires unique exact prompt timestamps and exact recorded response text', async () => {
    const id = fixture([
      event('user.message', { content: 'Again' }, { timestamp: '2026-09-13T10:03:00Z' }),
      event('assistant.message', { content: 'Repeated answer' }),
    ]);
    saved(id, 0, 'Again', 'Repeated answer');
    let result = await readConversationTimeline(id);
    assert.equal(result.live.messages.length, 2, 'same words in a different turn are new content');
    saved(id, 1, 'Again', 'Older answer', '2026-09-13T10:03:00Z');
    result = await readConversationTimeline(id);
    assert.equal(liveText(result), 'Repeated answer', 'pending response is not replaced by the older saved answer');
    store.prepare('UPDATE turns SET assistant_response = ? WHERE session_id = ? AND turn_index = 1')
      .run('Repeated answer', id);
    result = await readConversationTimeline(id);
    assert.equal(result.live.messages.length, 0, 'an in-place projection update confirms the live response');
    assert.equal(result.blocks[0].turns[1].assistant_response, 'Repeated answer');
    const ambiguous = fixture([
      event('user.message', { content: 'Ambiguous prompt' }),
      event('assistant.message', { content: 'Ambiguous answer' }),
    ]);
    saved(ambiguous, 0, 'Ambiguous prompt', 'Ambiguous answer');
    saved(ambiguous, 1, 'Ambiguous prompt', 'Ambiguous answer');
    result = await readConversationTimeline(ambiguous);
    assert.equal(result.live.messages.length, 2);
    assert.ok(result.live.warnings.some((warning: any) => warning.code === 'ambiguous_match'));
  });

  await check('early linked conversations, absent logs and unreadable projections are explicit', async () => {
    const early = fixture([event('user.message', { content: 'Fresh before indexing' })]);
    let result = await readConversationTimeline(early);
    assert.equal(result.history.status, 'pending');
    assert.equal(liveText(result), 'Fresh before indexing');
    const missing = randomUUID();
    saved(missing, 0, 'Stored without log', 'Saved answer');
    result = await readConversationTimeline(missing);
    assert.equal(result.live.status, 'unavailable');
    assert.equal(result.blocks[0].turns[0].assistant_response, 'Saved answer');
    store.prepare('INSERT INTO sessions VALUES (?)').run(early);
    store.exec('ALTER TABLE turns RENAME TO unavailable_turns');
    try {
      result = await readConversationTimeline(early);
      assert.equal(result.history.status, 'unavailable');
      assert.equal(liveText(result), 'Fresh before indexing');
    } finally {
      store.exec('ALTER TABLE unavailable_turns RENAME TO turns');
    }
  });

  await check('byte, record, line, message and total-text limits retain newest content and report omissions', async () => {
    const largePrefix = (JSON.stringify(event('tool.execution_start', { content: 'x'.repeat(600) })) + '\n').repeat(4000);
    const oversized = JSON.stringify(event('user.message', { content: 'OVERSIZED'.repeat(40000) }));
    const fresh = JSON.stringify(event('assistant.message', { content: 'Fresh bounded tail' }));
    let result = await readConversationTimeline(fixture(`${largePrefix}${oversized}\n${fresh}\n`));
    assert.ok(result.live.window.readBytes <= CONVERSATION_LIMITS.maxReadBytes);
    assert.equal(liveText(result), 'Fresh bounded tail');
    assert.ok(result.live.warnings.some((warning: any) => warning.code === 'byte_limit'));
    assert.ok(result.live.warnings.some((warning: any) => warning.code === 'line_limit'));
    result = await readConversationTimeline(fixture(
      '{"type":"session.idle"}\n'.repeat(6000) + fresh + '\n'));
    assert.ok(result.live.window.records <= CONVERSATION_LIMITS.maxRecords);
    assert.ok(result.live.warnings.some((warning: any) => warning.code === 'record_limit'));
    assert.equal(liveText(result), 'Fresh bounded tail');
    result = await readConversationTimeline(fixture(Array.from({ length: 130 }, (_, index) =>
      event('assistant.message', { content: `Fresh message ${index}: ${'x'.repeat(6000)}` }))));
    assert.ok(result.live.messages.length <= CONVERSATION_LIMITS.maxMessages);
    assert.ok(result.live.messages.reduce((total: number, message: any) => total + message.content.length, 0)
      <= CONVERSATION_LIMITS.maxContentChars);
    assert.match(result.live.messages.at(-1).content, /^Fresh message 129:/);
    assert.ok(result.live.truncated);
  });

  await check('the saved window stays latest-500 while history and fork readers retain their original cutoff behavior', async () => {
    const id = randomUUID();
    store.transaction(() => {
      for (let index = 0; index < 505; index++) {
        saved(id, index, `continue ${index}`, `Saved answer ${index}`);
      }
    })();
    const result = await readConversationTimeline(id);
    const shown = result.blocks.flatMap((item: any) => item.turns);
    assert.equal(result.totalTurns, 505);
    assert.equal(shown.length, 500);
    assert.equal(shown[0].turn_index, 5);
    assert.equal(shown.at(-1).assistant_response, 'Saved answer 504');
    assert.equal(result.truncated, true);
    assert.equal(getCopilotSessionTurns(id, 2)[0].turn_index, 0);
    assert.deepEqual(getCopilotSessionTurns(id, 5, 2).map((turn: any) => turn.turn_index), [0, 1, 2]);
  });

  await check('unsafe IDs, symlinked session directories, files and roots are never read', async () => {
    const target = fixture([event('assistant.message', { content: 'SYMLINK_TARGET_CONTENT' })]);
    const linkedDirectory = randomUUID();
    fs.symlinkSync(path.join(stateDir, target), path.join(stateDir, linkedDirectory), 'dir');
    const linkedFile = randomUUID();
    fs.mkdirSync(path.join(stateDir, linkedFile));
    fs.symlinkSync(log(target), log(linkedFile));
    const rootLink = path.resolve(root, 'symlinked-root');
    fs.symlinkSync(stateDir, rootLink, 'dir');
    for (const id of ['../outside', linkedDirectory, linkedFile]) {
      const result = await readConversationTimeline(id);
      assert.equal(result.live.status, 'unavailable');
      assert.doesNotMatch(JSON.stringify(result), /SYMLINK_TARGET_CONTENT/);
    }
    assert.equal((await readConversationTimeline(target, rootLink)).live.status, 'unavailable');
  });

  await check('HTTP handler is uncached, selected-manager scoped, and rejects a binding race', async () => {
    const selected = fixture([event('assistant.message', { content: 'Fresh endpoint content' })]);
    let binding: string | null = selected;
    const reads: string[] = [];
    const handler = createConversationTimelineHandler((id: string) =>
      id === 'selected-manager' ? { copilot_session_id: binding } : null,
    async (id: string) => { reads.push(id); return readConversationTimeline(id); });
    async function invoke(id: string, activeHandler = handler) {
      let body: any;
      let status = 200;
      const headers = new Map<string, string>();
      const response = {
        status(code: number) { status = code; return this; },
        setHeader(name: string, value: string) { headers.set(name, value); },
        json(value: unknown) { body = value; },
      };
      await activeHandler({ params: { id }, query: { copilotSessionId: 'ignored' } } as any, response as any,
        (error: unknown) => { throw error; });
      return { body, status, headers };
    }
    assert.equal((await invoke('unknown')).status, 404);
    assert.equal(reads.length, 0);
    let result = await invoke('selected-manager');
    assert.deepEqual(reads, [selected]);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.equal(liveText(result.body), 'Fresh endpoint content');
    binding = null;
    assert.equal((await invoke('selected-manager')).body.linked, false);
    const race = createConversationTimelineHandler(() => ({ copilot_session_id: binding }),
      async (id: string) => {
        binding = null;
        return readConversationTimeline(id);
      });
    binding = selected;
    result = await invoke('selected-manager', race);
    assert.equal(result.status, 409);
    assert.equal(result.body.blocks, undefined);
  });

  await check('projection watchers reattach after a WAL is deleted and recreated', async () => {
    const file = path.resolve(root, 'rotating.db');
    let writer = new Database(file);
    writer.pragma('journal_mode=WAL');
    writer.exec('CREATE TABLE value (text TEXT)');
    const changes: any[] = [];
    const watcher = watchCopilotAppChanges((change: any) => changes.push(change),
      { storeDbPath: file, appDbPath: path.resolve(root, 'app.db'), sessionStateDir: stateDir, debounceMs: 10 });
    try {
      writer.close();
      await wait();
      writer = new Database(file);
      writer.exec("INSERT INTO value VALUES ('first commit recreates WAL')");
      await wait();
      changes.length = 0;
      writer.exec("INSERT INTO value VALUES ('second commit uses open WAL')");
      await wait();
      assert.ok(changes.some((change) => change.storeChanged));
    } finally {
      watcher.close();
      writer.close();
    }
  });

  await check('production wiring keeps control-plane and fork guards and selected-watch cleanup', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8');
    assert.match(source, /app\.get\('\/api\/sessions\/:id\/context-blocks', createConversationTimelineHandler\(getSession\)\)/);
    assert.match(source, /app\.use\(localSecurity\.requireControlPlane\)/);
    assert.match(source, /localSecurity\.authorizeWebSocket\(req\)/);
    assert.match(source, /msg\?\.type === 'conversation:watch'/);
    assert.match(source, /ws\.on\('close',[\s\S]*?closeConversationWatch\(ws\)/);
    assert.match(source, /change\.storeChanged\) refreshConversationProjection\(\)/);
    assert.match(source, /setInterval\(\(\) => \{\s*reconcileCopilotApp\(\);\s*refreshConversationProjection\(\)/);
    assert.match(source, /requestedCutoff !== undefined && isSessionIsolated\(source\.id\)/);
    assert.match(source, /getCopilotSessionMaxTurnIndex\(source\.copilot_session_id/);
  });
}

main()
  .then(() => console.log(`\n${checks} Conversation timeline checks passed`))
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
