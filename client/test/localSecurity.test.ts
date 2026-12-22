import assert from 'node:assert/strict';
import {
  controlPlaneFetch,
  realtimeWebSocketProtocols,
  resetLocalCapability,
} from '../src/lib/api/localSecurity';

async function main() {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ input: string; headers: Headers }> = [];
  let bootstrapCount = 0;
  let protectedCount = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ input: url, headers });
    if (url === '/api/local-capability') {
      bootstrapCount++;
      return new Response(JSON.stringify({
        capability: `capability-${bootstrapCount.toString().padStart(32, '0')}`,
        header: 'X-CLI-Manager-Capability',
        realtimeProtocol: 'cli-manager.realtime.v1',
        realtimeCapabilityPrefix: 'cli-manager.capability.',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    protectedCount++;
    if (protectedCount === 1) {
      return new Response('{"error":"stale"}', {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{"ok":true}', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    resetLocalCapability();
    const response = await controlPlaneFetch('/api/realtime-snapshot');
    assert.equal(response.status, 200);
    assert.equal(bootstrapCount, 2);
    assert.equal(protectedCount, 2);
    assert.equal(
      calls[0].headers.get('X-CLI-Manager-Bootstrap'),
      '1'
    );
    assert.equal(
      calls[1].headers.get('X-CLI-Manager-Capability'),
      'capability-00000000000000000000000000000001'
    );
    assert.equal(
      calls[3].headers.get('X-CLI-Manager-Capability'),
      'capability-00000000000000000000000000000002'
    );
    assert.deepEqual(await realtimeWebSocketProtocols(), [
      'cli-manager.realtime.v1',
      'cli-manager.capability.capability-00000000000000000000000000000002',
    ]);
  } finally {
    resetLocalCapability();
    globalThis.fetch = originalFetch;
  }

  console.log('\nPASS  local capability client checks');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
