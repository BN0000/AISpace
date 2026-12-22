import React from 'react';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_TIMELINE_VIEW, activityStateLabel, fetchSessionActivity,
  type ActivityExecutionDetails, type ActivityDetailField, type SessionActivity,
} from '../src/lib/sessions/sessionActivity';
import { ActivityLoadState, ActivitySnapshot } from '../src/components/sessions/SessionActivityView';
import ActivityEventDetails from '../src/components/sessions/ActivityEventDetails';
import { handleWebSocketMessage, reconnectDelayForAttempt } from '../src/hooks/useWebSocket';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { useStore } from '../src/lib/state/store';

let checks = 0;
async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}

function snapshot(overrides: Partial<SessionActivity> = {}): SessionActivity {
  return {
    linked: true,
    copilotSessionId: '00000000-0000-4000-8000-000000000001',
    status: 'available',
    unavailableReason: null,
    scope: 'selected_session',
    privacyNotice: 'Execution details are bounded and redacted on the server. Raw event JSON and model reasoning are never returned.',
    limits: { maxReadBytes: 2097152, maxEvents: 400, maxLineBytes: 262144 },
    window: {
      fileBytes: 500, readBytes: 500, startByte: 0, endByte: 500,
      eventCount: 2, omittedEvents: 0, malformedLines: 0,
      oversizedLines: 0, incompleteTail: false,
    },
    truncated: false,
    partial: false,
    warnings: [],
    events: [
      {
        id: 'manager:status', sequence: 1, source: 'manager', kind: 'status',
        timestamp: '2026-01-01T12:00:00Z', title: 'Status changed to running',
        detail: 'Previously waiting', state: 'running', toolName: null,
      },
      {
        id: 'copilot:tool', sequence: 2, source: 'copilot', kind: 'tool',
        timestamp: '2026-01-01T12:00:01Z', title: 'bash completed',
        detail: '', state: 'completed', toolName: 'bash',
      },
    ],
    ...overrides,
  };
}

function detailField(name: string, value: string, overrides: Partial<ActivityDetailField> = {}): ActivityDetailField {
  return { name, label: name, format: 'text', value, state: 'available', redacted: false, truncated: false, ...overrides };
}

function execution(overrides: Partial<Extract<ActivityExecutionDetails, { status: 'available' }>> = {}): ActivityExecutionDetails {
  return {
    status: 'available', eventType: 'tool.execution_complete', recordedAt: '2026-01-01T12:00:01Z',
    identifiers: { callId: 'recorded-call', agentId: 'worker', parentToolCallId: 'parent-call', turnId: 'turn-1' },
    correlation: 'matched', relatedEventId: 'copilot:start',
    startedAt: '2026-01-01T12:00:00Z', completedAt: '2026-01-01T12:00:01Z',
    durationMs: 1000, fields: [], notes: [], redacted: false, truncated: false, ...overrides,
  };
}

function displayedIds(activity: SessionActivity): string[] {
  const markup = renderToStaticMarkup(<ActivitySnapshot activity={activity} />);
  return Array.from(markup.matchAll(/data-activity-details="([^"]+)"/g), (match) => match[1]);
}

function rowKeys(activity: SessionActivity): Map<string, React.Key | null> {
  const tree = ActivitySnapshot({ activity });
  const list = React.Children.toArray(tree.props.children).find(
    (child) => React.isValidElement(child) && child.type === 'ol'
  ) as React.ReactElement<{ children: React.ReactElement<{ event: SessionActivity['events'][number] }>[] }>;
  return new Map(list.props.children.map((row) => [row.props.event.id, row.key]));
}

async function main() {
  await check('activity renders newest first in DOM order without mutating input or destabilizing timestamp ties', () => {
    const data = snapshot();
    const base = data.events[0];
    data.events = [
      { ...base, id: 'oldest', sequence: 1, timestamp: '2026-01-01T12:00:00Z' },
      { ...base, id: 'tie-first', sequence: 2, timestamp: '2026-01-01T12:00:01Z' },
      { ...base, id: 'tie-second', sequence: 3, timestamp: '2026-01-01T12:00:01Z' },
      { ...base, id: 'newest', sequence: 4, timestamp: '2026-01-01T12:00:02Z' },
    ];
    const original = JSON.stringify(data);
    data.events.forEach(Object.freeze);
    Object.freeze(data.events);
    const expected = ['newest', 'tie-second', 'tie-first', 'oldest'];
    assert.deepEqual(displayedIds(data), expected);
    assert.deepEqual(displayedIds(data), expected);
    assert.equal(JSON.stringify(data), original);
    assert.match(renderToStaticMarkup(<ActivitySnapshot activity={data} />), /aria-label="Session activity, newest first"/);
  });

  await check('live additions prepend while retained rows keep their keys, IDs and uncontrolled disclosures', () => {
    const before = snapshot();
    before.events[1].execution = execution({ fields: [detailField('Output', 'Previous output')] });
    const original = JSON.stringify(before);
    const keysBefore = rowKeys(before);
    const updated = {
      ...before.events[1],
      execution: execution({ fields: [detailField('Output', 'Updated output')] }),
    };
    const newest = {
      ...before.events[1], id: 'copilot:newest', sequence: 3,
      timestamp: '2026-01-01T12:00:02Z', title: 'New activity',
    };
    const after = snapshot({ events: [before.events[0], updated, newest] });
    const keysAfter = rowKeys(after);
    assert.deepEqual(displayedIds(after), ['copilot:newest', 'copilot:tool', 'manager:status']);
    for (const item of before.events) assert.equal(keysAfter.get(item.id), keysBefore.get(item.id));
    assert.equal(ActivityEventDetails({ event: updated }).props.open, undefined);
    assert.equal(ActivityEventDetails({ event: updated }).props['data-activity-details'], before.events[1].id);
    assert.match(renderToStaticMarkup(<ActivitySnapshot activity={after} />), /Updated output/);
    assert.equal(JSON.stringify(before), original);
  });

  await check('activity is the default and renders lifecycle states without raw payload controls', () => {
    assert.equal(DEFAULT_TIMELINE_VIEW, 'activity');
    assert.equal(activityStateLabel('running'), 'Running');
    const markup = renderToStaticMarkup(<ActivitySnapshot activity={snapshot()} />);
    for (const text of ['Status changed to running', 'Previously waiting', 'bash completed',
      'Running', 'Completed', 'AI Space', 'Copilot event stream', 'never returned']) {
      assert.ok(markup.includes(text), text);
    }
    assert.doesNotMatch(markup, /Recorded event JSON|Show matching|TOP_SECRET/);
    assert.match(markup, /metadata-only or legacy event/);
  });

  await check('native disclosure exposes real execution fields, correlation IDs and trustworthy timing', () => {
    const data = snapshot();
    data.events[1].execution = execution({
      fields: [
        detailField('Purpose / description', 'Check the fixture'),
        detailField('Command', 'echo fixture'),
        detailField('Arguments', '{"command":"echo fixture"}', { format: 'json' }),
        detailField('Output', 'Recorded output'),
        detailField('Error', 'Recorded error'),
        detailField('Exit details', '{"exitCode":0}', { format: 'json' }),
      ],
    });
    const markup = renderToStaticMarkup(<ActivitySnapshot activity={data} />);
    for (const phrase of ['<details', '<summary', 'Inspect execution details', 'Check the fixture',
      'echo fixture', 'Recorded output', 'Recorded error', 'exitCode', 'recorded-call', 'worker',
      'parent-call', 'turn-1', 'Explicitly matched', 'Started', 'Completed', '1,000 ms']) {
      assert.ok(markup.includes(phrase), phrase);
    }
    assert.doesNotMatch(markup, /<details[^>]*\bopen(?:=|>)/);
    const disclosure = ActivityEventDetails({ event: data.events[1] });
    assert.equal(disclosure.type, 'details');
    assert.equal(disclosure.props.open, undefined);
    assert.equal(disclosure.props['data-activity-details'], data.events[1].id);
  });

  await check('empty, missing, omitted, redacted, truncated and unknown timing states are explicit', () => {
    const data = snapshot();
    data.events[1].state = 'unknown';
    data.events[1].title = 'Tool finished (outcome unknown)';
    data.events[1].execution = execution({
      correlation: 'unmatched', relatedEventId: null, recordedAt: null,
      startedAt: null, completedAt: null, durationMs: null, redacted: true, truncated: true,
      fields: [
        detailField('Missing', '', { state: 'unavailable' }),
        detailField('Empty', '', { state: 'empty' }),
        detailField('Credential', '[REDACTED]', { state: 'redacted', redacted: true }),
        detailField('Binary', '', { state: 'omitted' }),
        detailField('Arguments', '{"clipped":', { format: 'json', truncated: true }),
      ],
      notes: ['Completion does not record a success outcome.'],
    });
    let markup = renderToStaticMarkup(<ActivitySnapshot activity={data} />);
    for (const phrase of ['Unknown', 'Timestamp unavailable', 'no trustworthy elapsed time',
      'Not recorded / unavailable', 'Recorded empty value', 'Credential value redacted by the server',
      'Binary or opaque payload omitted', 'shortened preview', 'not a complete JSON document',
      'Completion does not record a success outcome']) {
      assert.ok(markup.includes(phrase), phrase);
    }
    data.events[1].execution = { status: 'omitted', reason: 'The snapshot detail budget was reached.' };
    markup = renderToStaticMarkup(<ActivitySnapshot activity={data} />);
    assert.match(markup, /snapshot detail budget was reached/);
  });

  await check('execution strings and identifiers are escaped and displayed in capped wrapped text areas', () => {
    const data = snapshot();
    const markupText = '<script>alert("fixture")</script><img src=x onerror="fixture">';
    data.events[1].execution = execution({
      identifiers: { callId: markupText },
      fields: [detailField('Output', markupText)],
    });
    const markup = renderToStaticMarkup(<ActivitySnapshot activity={data} />);
    assert.match(markup, /&lt;script&gt;/);
    assert.doesNotMatch(markup, /<script|<img/);
    assert.match(markup, /max-h-64 overflow-auto whitespace-pre-wrap/);
    assert.match(markup, /overflow-wrap:anywhere/);
  });

  await check('live refresh uses stable event keys and leaves native expansion uncontrolled', () => {
    const source = fs.readFileSync(new URL('../src/components/sessions/SessionActivityView.tsx', import.meta.url), 'utf8');
    assert.match(source, /<EventRow key=\{event\.id\} event=\{event\}/);
    assert.match(source, /<ActivityEventDetails event=\{event\}/);
    const data = snapshot();
    const before = ActivityEventDetails({ event: data.events[1] });
    data.events[1] = { ...data.events[1], execution: execution({ fields: [detailField('Output', 'New recorded output')] }) };
    const after = ActivityEventDetails({ event: data.events[1] });
    assert.equal(before.type, after.type);
    assert.equal(before.props['data-activity-details'], after.props['data-activity-details']);
    assert.equal(after.props.open, undefined);
    assert.match(renderToStaticMarkup(after), /New recorded output/);
    assert.doesNotMatch(source, /setActivity\(null\)/);
  });

  await check('partial and retained-background-refresh states remain explicit', () => {
    const partial = renderToStaticMarkup(<ActivitySnapshot activity={snapshot({
      partial: true,
      warnings: [{ code: 'tail', message: 'A partial event was skipped.' }],
    })} />);
    assert.match(partial, /Partial activity snapshot/);
    assert.match(partial, /A partial event was skipped/);
    const loading = renderToStaticMarkup(<ActivityLoadState loading error={null} hasSnapshot={false} />);
    assert.match(loading, /Loading session activity/);
    const retained = renderToStaticMarkup(<ActivityLoadState loading error="Refresh failed" hasSnapshot />);
    assert.match(retained, /last successful snapshot/);
  });

  await check('timeline invalidation targets only affected sessions', () => {
    useStore.setState({ sessions: [{ id: 'a' }, { id: 'b' }] as any });
    const beforeA = useStore.getState().timelineInvalidations.a ?? 0;
    const beforeB = useStore.getState().timelineInvalidations.b ?? 0;
    handleWebSocketMessage({ type: 'timeline:changed', sessionIds: ['a', 'a'] });
    assert.equal(useStore.getState().timelineInvalidations.a, beforeA + 1);
    assert.equal(useStore.getState().timelineInvalidations.b ?? 0, beforeB);
  });

  await check('reconnect backoff is bounded and successful connections trigger missed-event refresh wiring', () => {
    assert.deepEqual([0, 1, 2, 8].map(reconnectDelayForAttempt), [1000, 2000, 4000, 10000]);
    const source = fs.readFileSync(new URL('../src/hooks/useWebSocket.ts', import.meta.url), 'utf8');
    assert.match(source, /markRealtimeConnected\(\)/);
    assert.match(source, /fetchRealtimeSnapshot\(/);
    assert.match(source, /refreshQueue\.schedule\('context-links'\)/);
    assert.match(source, /scheduleReconnect\(\)/);
  });

  await check('both timeline views refetch on invalidation and retain existing snapshots', () => {
    const timeline = fs.readFileSync(new URL('../src/components/sessions/ContextTimeline.tsx', import.meta.url), 'utf8');
    const activity = fs.readFileSync(new URL('../src/components/sessions/SessionActivityView.tsx', import.meta.url), 'utf8');
    assert.match(timeline, /timelineRevision, realtimeEpoch/);
    assert.match(timeline, /if \(initialLoad\) \{\s*setBlocks\(\[\]\)/);
    assert.match(activity, /timelineInvalidations\[sessionId\]/);
    assert.match(activity, /setActivity\(result\)/);
    assert.doesNotMatch(activity, /setActivity\(null\)/);
  });

  await check('activity fetch is authoritative, uncached, cancellable, and validates shape', async () => {
    const originalFetch = globalThis.fetch;
    const controller = new AbortController();
    let input = '';
    let init: RequestInit | undefined;
    let calls = 0;
    try {
      globalThis.fetch = (async (value, options) => {
        calls++;
        if (calls === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              capability: 'test-capability',
              header: 'X-CLI-Manager-Capability',
              realtimeProtocol: 'cli-manager.realtime.v1',
              realtimeCapabilityPrefix: 'cli-manager.capability.',
            }),
          } as Response;
        }
        input = String(value);
        init = options;
        return { ok: true, status: 200, json: async () => snapshot() } as Response;
      }) as typeof fetch;
      resetLocalCapability();
      await fetchSessionActivity('session/id', controller.signal);
      assert.equal(input, '/api/sessions/session%2Fid/activity');
      assert.equal(init?.cache, 'no-store');
      assert.equal(init?.signal, controller.signal);
      assert.equal(new Headers(init?.headers).get('X-CLI-Manager-Capability'), 'test-capability');
      globalThis.fetch = (async () => ({
        ok: true, status: 200, json: async () => ({ events: [] }),
      })) as typeof fetch;
      await assert.rejects(fetchSessionActivity('session'), /supported activity snapshot/);
    } finally {
      resetLocalCapability();
      globalThis.fetch = originalFetch;
    }
  });
}

main()
  .then(() => console.log(`\n${checks} session activity UI checks passed`))
  .catch((error) => { console.error(error); process.exitCode = 1; });
