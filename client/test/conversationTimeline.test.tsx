import React from 'react';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ConversationRefresh, conversationContentKey, reconcileConversationExpansion,
  retainConversationSnapshot,
} from '../src/lib/sessions/conversationTimeline';
import ConversationLiveMessages, { ConversationLatestDirection, SavedHistoryNotice } from '../src/components/sessions/ConversationLiveMessages';
import { fetchContextBlocks } from '../src/lib/api/api';
import { handleWebSocketMessage } from '../src/hooks/useWebSocket';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { useStore } from '../src/lib/state/store';
import type { ContextBlock, ContextBlocksResponse, RealtimeState } from '../src/types';

let checks = 0;
async function check(name: string, run: () => void | Promise<void>) {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function block(start = 0, end = start, answer = 'Saved answer'): ContextBlock {
  return {
    id: `turn-${start}`, sequence: start + 1, title: 'Explain the fixture', goal: 'Fixture goal',
    outcome: answer, decisions: [], start_turn_index: start, end_turn_index: end,
    turn_count: end - start + 1, started_at: '2026-09-13T10:00:00Z', ended_at: '2026-09-13T10:01:00Z',
    turns: [{ turn_index: end, user_message: 'Fixture prompt', assistant_response: answer,
      timestamp: '2026-09-13T10:01:00Z' }],
  };
}
function snapshot(text: string, sessionId = 'copilot-selected'): ContextBlocksResponse {
  return {
    linked: true, copilotSessionId: sessionId, blocks: [block(0, 0, text)],
    history: { status: 'available', reason: null },
    live: {
      scope: 'selected_session', status: 'available', reason: null, partial: false, truncated: false, warnings: [],
      messages: [{ id: 'live-message', role: 'assistant', content: text,
        state: 'recorded', timestamp: '2026-09-13T10:01:01Z', truncated: false }],
    },
  };
}
function markup(data: ContextBlocksResponse): string {
  return renderToStaticMarkup(<ConversationLiveMessages live={data.live} history={data.history} />);
}
function realtimeState(): RealtimeState {
  return {
    sessions: [{ id: 'selected', name: 'Selected fixture', status: 'running' } as any,
      { id: 'other', name: 'Other fixture', status: 'idle' } as any],
    agents: [], contextLinks: [], customDefinitions: [], containers: [], tabs: [],
    skills: [], repos: [], projectTemplates: [], flows: [], subagents: {},
  };
}

async function main() {
  await check('continuous invalidations show completed fresh responses without cancelling or racing them', async () => {
    const requests: Array<ReturnType<typeof deferred<ContextBlocksResponse>> & { signal: AbortSignal }> = [];
    const rendered: string[] = [];
    const loading: boolean[] = [];
    const queue = new ConversationRefresh(
      (signal) => {
        const request = { ...deferred<ContextBlocksResponse>(), signal };
        requests.push(request);
        return request.promise;
      },
      (value) => rendered.push(markup(value)),
      (error) => { throw error; },
      (value) => loading.push(value)
    );
    try {
      queue.refresh();
      for (let index = 0; index < 50; index++) queue.refresh();
      assert.equal(requests.length, 1);
      assert.equal(requests[0].signal.aborted, false);
      requests[0].resolve(snapshot('Fresh response during the burst'));
      await wait();
      assert.match(rendered[0], /Fresh response during the burst/);
      assert.equal(requests.length, 2, 'one trailing fetch covers the whole burst');
      requests[1].resolve(snapshot('Newest response after the burst'));
      await wait();
      assert.match(rendered.at(-1)!, /Newest response after the burst/);
      assert.deepEqual(loading, [true, false]);
    } finally {
      queue.dispose();
    }
  });

  await check('switching sessions aborts the previous source and ignores even a late successful response', async () => {
    const first = deferred<ContextBlocksResponse>();
    let signal!: AbortSignal;
    let shown = '';
    const old = new ConversationRefresh((value) => { signal = value; return first.promise; },
      (value) => { shown = markup(value); }, (error) => { throw error; }, () => {});
    old.refresh();
    old.dispose();
    assert.equal(signal.aborted, true);
    const next = new ConversationRefresh(async () => snapshot('Fresh session B', 'session-b'),
      (value) => { shown = markup(value); }, (error) => { throw error; }, () => {});
    next.refresh();
    await wait();
    first.resolve(snapshot('Late session A', 'session-a'));
    await wait();
    assert.match(shown, /Fresh session B/);
    assert.doesNotMatch(shown, /Late session A/);
    next.dispose();
    const reopened = new ConversationRefresh(async () => snapshot('Reopened session A', 'session-a'),
      (value) => { shown = markup(value); }, (error) => { throw error; }, () => {});
    reopened.refresh();
    await wait();
    assert.match(shown, /Reopened session A/);
    reopened.dispose();
  });

  await check('background errors retain content and a later successful invalidation repairs it', async () => {
    let shouldFail = false;
    let shown = '';
    let error: unknown;
    const queue = new ConversationRefresh(async () => {
      if (shouldFail) throw new Error('Fixture refresh failed');
      return snapshot(shown ? 'Fresh recovery response' : 'Prior visible response');
    }, (value) => { shown = markup(value); }, (reason) => { error = reason; }, () => {});
    queue.refresh();
    await wait();
    shouldFail = true;
    queue.refresh();
    await wait();
    assert.match(shown, /Prior visible response/);
    assert.match(String(error), /Fixture refresh failed/);
    shouldFail = false;
    queue.refresh();
    await wait();
    assert.match(shown, /Fresh recovery response/);
    queue.dispose();
  });

  await check('growing blocks and incoming first blocks keep useful expansion without reopening manual collapses', () => {
    const initial = [block(0)];
    let expanded = reconcileConversationExpansion([], initial, new Set());
    assert.deepEqual([...expanded], ['turn-0']);
    const growing = [block(0, 1, 'Fresh continuation content')];
    expanded = reconcileConversationExpansion(initial, growing, expanded);
    assert.ok(expanded.has(growing[0].id));
    assert.equal(growing[0].turns[0].assistant_response, 'Fresh continuation content');
    const newTopic = [...growing, block(2, 2, 'Fresh new topic content')];
    expanded = reconcileConversationExpansion(growing, newTopic, expanded);
    assert.deepEqual([...expanded], ['turn-0', 'turn-2']);
    assert.deepEqual([...reconcileConversationExpansion(growing, newTopic, new Set())], []);
    assert.deepEqual([...reconcileConversationExpansion(newTopic, [block(2)], expanded)], ['turn-2']);
  });

  await check('a freshly saved follow-up is visible even while the grouped goal and previous outcome are unchanged', () => {
    const growing = block(0, 1);
    growing.turns[0].user_message = 'Fresh saved follow-up awaiting an answer';
    growing.turns[0].assistant_response = null;
    const rendered = renderToStaticMarkup(<ConversationLatestDirection block={growing} />);
    assert.match(rendered, /Fresh saved follow-up awaiting an answer/);
    assert.match(rendered, /Latest direction/);
    assert.doesNotMatch(rendered, /<details|<button/);
    assert.equal(renderToStaticMarkup(<ConversationLatestDirection block={block(0)} />), '');
  });

  await check('partial-source failures preserve saved blocks and disclose stale live content without mixing sessions', () => {
    const previous = snapshot('Previously visible content');
    const failure: ContextBlocksResponse = {
      ...snapshot(''),
      blocks: [],
      history: { status: 'unavailable', reason: 'Saved history is unavailable.' },
      live: { ...previous.live!, status: 'unavailable', reason: 'Log unavailable.', messages: [] },
    };
    const retained = retainConversationSnapshot(previous, failure);
    assert.equal(retained.blocks, previous.blocks);
    assert.equal(retained.live?.messages, previous.live?.messages);
    assert.match(markup(retained), /Previously visible content/);
    assert.match(markup(retained), /may now be stale/);
    assert.match(renderToStaticMarkup(<SavedHistoryNotice history={retained.history} />), /Saved history is unavailable/);
    const other = retainConversationSnapshot(previous, { ...failure, copilotSessionId: 'other' });
    assert.deepEqual(other.blocks, []);
    assert.deepEqual(other.live?.messages, []);
    assert.notEqual(conversationContentKey(previous), conversationContentKey(snapshot('Fresh changed answer')));
    assert.equal(conversationContentKey(previous),
      conversationContentKey({ ...previous, history: { status: 'pending', reason: 'Metadata only' } }));
  });

  await check('live messages are escaped, visibly provisional, and never expose a fork control or turn number', () => {
    const data = snapshot('<script>Fresh recorded text</script>');
    data.live!.messages[0].state = 'streaming';
    data.live!.messages[0].truncated = true;
    data.live!.warnings = [{ code: 'partial', message: 'A partially written record was skipped.' }];
    const rendered = markup(data);
    for (const phrase of ['Fresh recorded text', '&lt;script&gt;', 'Stream fragments', 'may be incomplete',
      'No turn numbers or fork cutoffs', 'Partial live-message snapshot', 'partially written record',
      'Message text shortened']) assert.ok(rendered.includes(phrase), phrase);
    assert.doesNotMatch(rendered, /<script|<button|turn_index|maxTurnIndex/);
    assert.ok(!('turn_index' in data.live!.messages[0]));
  });

  await check('fetch stays capability-authenticated, uncached, abortable, encoded, and rejects malformed snapshots', async () => {
    const originalFetch = globalThis.fetch;
    const controller = new AbortController();
    let request: RequestInit | undefined;
    let url = '';
    resetLocalCapability();
    try {
      globalThis.fetch = (async (input, init) => {
        if (input === '/api/local-capability') return new Response(JSON.stringify({
          capability: 'synthetic-fixture-capability', header: 'X-CLI-Manager-Capability',
          realtimeProtocol: 'cli-manager.realtime.v1', realtimeCapabilityPrefix: 'cli-manager.capability.',
        }));
        url = String(input);
        request = init;
        return new Response(JSON.stringify(snapshot('Fresh authenticated content')));
      }) as typeof fetch;
      const result = await fetchContextBlocks('session/id', controller.signal);
      assert.equal(url, '/api/sessions/session%2Fid/context-blocks');
      assert.equal(request?.cache, 'no-store');
      assert.equal(request?.signal, controller.signal);
      assert.equal(new Headers(request?.headers).get('X-CLI-Manager-Capability'), 'synthetic-fixture-capability');
      assert.match(markup(result), /Fresh authenticated content/);
      globalThis.fetch = (async () => new Response('{"blocks":[]}')) as typeof fetch;
      await assert.rejects(fetchContextBlocks('selected'), /supported conversation snapshot/);
      globalThis.fetch = (async () => new Response('{"error":"Fixture denied"}', { status: 403 })) as typeof fetch;
      await assert.rejects(fetchContextBlocks('selected'), /Fixture denied/);
    } finally {
      globalThis.fetch = originalFetch;
      resetLocalCapability();
    }
  });

  await check('actual synthetic source → invalidation → fetch → rendering delivers fresh text and reconnect recovery', async () => {
    const root = `.conversation-client-fixtures-${randomUUID()}`;
    const stateDir = path.resolve(root, 'home', '.copilot', 'session-state');
    const copilotId = randomUUID();
    const eventFile = path.join(stateDir, copilotId, 'events.jsonl');
    const storePath = path.resolve(root, 'home', '.copilot', 'session-store.db');
    fs.mkdirSync(path.dirname(eventFile), { recursive: true });
    const previousEnvironment = Object.fromEntries(
      ['HOME', 'CLI_MANAGER_SESSION_STATE_DIR', 'COPILOT_SESSION_STORE_PATH', 'COPILOT_APP_DB_PATH']
        .map((name) => [name, process.env[name]]));
    process.env.HOME = path.resolve(root, 'home');
    process.env.CLI_MANAGER_SESSION_STATE_DIR = stateDir;
    process.env.COPILOT_SESSION_STORE_PATH = storePath;
    process.env.COPILOT_APP_DB_PATH = path.resolve(root, 'home', '.copilot', 'data.db');
    const require = createRequire(import.meta.url);
    const Database = require('../../server/node_modules/better-sqlite3');
    const db = new Database(storePath);
    db.pragma('journal_mode = WAL');
    db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY);
      CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);`);
    db.prepare('INSERT INTO sessions VALUES (?)').run(copilotId);
    db.prepare('INSERT INTO turns VALUES (?, 0, ?, ?, ?)').run(
      copilotId, 'Saved prompt', 'Saved answer', '2026-09-13T10:00:00Z');
    const append = (type: string, content: string, timestamp = '2026-09-13T10:01:00Z') => {
      fs.appendFileSync(eventFile, JSON.stringify({
        id: randomUUID(), type, timestamp, data: { content },
      }) + '\n');
    };
    append('user.message', 'Saved prompt', '2026-09-13T10:00:00Z');
    append('assistant.message', 'Saved answer');
    const { createConversationTimelineHandler } = require('../../server/src/cli/conversation-timeline');
    const { watchConversationSession } = require('../../server/src/cli/conversation-watch');
    const { watchCopilotAppChanges } = require('../../server/src/cli/copilot-app-sync');
    const handler = createConversationTimelineHandler((id: string) =>
      id === 'selected' ? { copilot_session_id: copilotId } : null);
    const originalFetch = globalThis.fetch;
    let visible: ContextBlocksResponse | null = null;
    let fetches = 0;
    let requestError: unknown;
    resetLocalCapability();
    globalThis.fetch = (async (input) => {
      if (input === '/api/local-capability') return new Response(JSON.stringify({
        capability: 'synthetic-fixture-capability', header: 'X-CLI-Manager-Capability',
        realtimeProtocol: 'cli-manager.realtime.v1', realtimeCapabilityPrefix: 'cli-manager.capability.',
      }));
      assert.equal(String(input), '/api/sessions/selected/context-blocks');
      fetches++;
      let body: unknown;
      let status = 200;
      const res = {
        status(value: number) { status = value; return this; },
        setHeader() {},
        json(value: unknown) { body = value; },
      };
      await handler({ params: { id: 'selected' } }, res, (error: unknown) => { throw error; });
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    const queue = new ConversationRefresh((signal) => fetchContextBlocks('selected', signal),
      (value) => { visible = retainConversationSnapshot(visible, value); },
      (error) => { requestError = error; }, () => {});
    handleWebSocketMessage({ type: 'state:snapshot', streamId: 'conversation-fixture', revision: 0, state: realtimeState() });
    const unsubscribe = useStore.subscribe((next, previous) => {
      if (next.timelineInvalidations.selected !== previous.timelineInvalidations.selected
        || next.realtimeEpoch !== previous.realtimeEpoch) queue.refresh();
    });
    const notify = () => handleWebSocketMessage({ type: 'timeline:changed', sessionIds: ['selected'] });
    const watcher = watchConversationSession(copilotId, notify, { stateDir, debounceMs: 10 });
    const projectionWatcher = watchCopilotAppChanges((change: any) => {
      if (change.storeChanged) notify();
    }, { storeDbPath: storePath, appDbPath: process.env.COPILOT_APP_DB_PATH, sessionStateDir: stateDir, debounceMs: 10 });
    try {
      queue.refresh();
      await wait(100);
      assert.equal(visible!.blocks[0].turns[0].assistant_response, 'Saved answer');
      append('user.message', 'Fresh pending prompt');
      append('assistant.message', 'Fresh pending answer');
      await wait(120);
      assert.match(markup(visible!), /Fresh pending answer/);
      assert.equal(visible!.blocks[0].end_turn_index, 0);
      db.prepare('INSERT INTO turns VALUES (?, 1, ?, ?, ?)').run(
        copilotId, 'Fresh pending prompt', 'Fresh pending answer', '2026-09-13T10:01:00Z');
      await wait(120);
      assert.equal(visible!.blocks.at(-1)!.turns.at(-1)!.assistant_response, 'Fresh pending answer');
      assert.equal(visible!.live?.messages.length, 0);
      watcher.close();
      projectionWatcher.close();
      await wait(50);
      const count = fetches;
      handleWebSocketMessage({ type: 'timeline:changed', sessionIds: ['other'] });
      await wait(10);
      assert.equal(fetches, count, 'another session does not reload the selected conversation');
      append('user.message', 'Prompt recorded during disconnection', '2026-09-13T10:02:00Z');
      append('assistant.message', 'Fresh answer recovered by reconnect');
      handleWebSocketMessage({ type: 'state:snapshot', streamId: 'conversation-fixture', revision: 1, state: realtimeState() });
      await wait(100);
      assert.match(markup(visible!), /Fresh answer recovered by reconnect/);
      assert.equal(visible!.blocks.at(-1)!.turns.at(-1)!.assistant_response, 'Fresh pending answer');
      assert.equal(requestError, undefined);
    } finally {
      watcher.close();
      projectionWatcher.close();
      unsubscribe();
      queue.dispose();
      await wait(30);
      db.close();
      globalThis.fetch = originalFetch;
      resetLocalCapability();
      fs.rmSync(root, { recursive: true, force: true });
      for (const [name, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  await check('selected-file subscription survives both timeline views and cleans up only for dialog/source/socket lifecycle', () => {
    const source = fs.readFileSync(new URL('../src/components/sessions/ContextTimeline.tsx', import.meta.url), 'utf8');
    const subscription = source.indexOf("send({ type: 'conversation:watch', sessionId: contextTimelineSessionId })");
    assert.notEqual(subscription, -1);
    const start = source.lastIndexOf('  useEffect(() => {', subscription);
    const watchEffect = source.slice(start, source.indexOf('\n\n', subscription));
    assert.match(watchEffect, /if \(!contextTimelineSessionId\) return;/);
    assert.doesNotMatch(watchEffect, /\bview\b/, 'view switches must not unsubscribe the selected file');
    assert.match(watchEffect, /return \(\) => send\(\{ type: 'conversation:watch', sessionId: null \}\)/);
    const dependencies = watchEffect.match(/\}, \[([^\]]+)\]\)/)![1].split(',').map((value) => value.trim());
    assert.deepEqual(dependencies, ['contextTimelineSessionId', 'copilotSessionId', 'realtimeEpoch', 'send']);
    assert.match(source, /const conversation = view === 'blocks' \|\| view === 'live';/);
    assert.match(source, /if \(!contextTimelineSessionId \|\| !conversation\) \{\s*setLoading\(false\);\s*return;/,
      'the heavier Conversation fetch must still stop while Activity is shown');
  });

  await check('component wiring preserves boundary guards, source switches, default Activity, expansion and scroll position', () => {
    const source = fs.readFileSync(new URL('../src/components/sessions/ContextTimeline.tsx', import.meta.url), 'utf8');
    assert.match(source, /view: DEFAULT_TIMELINE_VIEW/);
    assert.match(source, /if \(initialLoad\) \{\s*setBlocks\(\[\]\)/);
    assert.match(source, /loadedSessionId\.current === sourceKey && <>/);
    assert.match(source, /timelineRevision, realtimeEpoch, conversation/);
    assert.match(source, /copilotSessionId, sourceKey, conversation/);
    assert.match(source, /loader\.dispose\(\)/);
    assert.match(source, /conversation:watch', sessionId: null/);
    assert.match(source, /copilotSessionId, realtimeEpoch, send/);
    assert.match(source, /reconcileConversationExpansion/);
    assert.match(source, /conversation && followLatest\.current/);
    assert.match(source, /New conversation content \{view === 'live' \? '↑' : '↓'\}/);
    assert.match(source, /disabled=\{forking !== null \|\| isolated\}/);
    assert.match(source, /forkSession\(session\.id, block\.end_turn_index\)/);
    assert.match(source, /<details className=/);
    assert.doesNotMatch(source, /<details[^>]*\bopen=/);
  });
}

main()
  .then(() => console.log(`\n${checks} Conversation UI checks passed`))
  .catch((error) => { console.error(error); process.exitCode = 1; });
