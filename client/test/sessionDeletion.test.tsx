import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotificationToastRegion } from '../src/components/panels/NotificationCenter';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { deleteSessionWithRecovery } from '../src/lib/sessions/sessionDeletion';
import { useStore } from '../src/lib/state/store';
import type { Session, Tab } from '../src/types';

const tab: Tab = {
  id: 'project-1',
  name: 'Payments',
  position: 1,
  is_general: 0,
  context: null,
  copilot_project_id: null,
  copilot_project_path: null,
  agent_pool_mode: 'selected',
  session_count: 1,
  container_count: 0,
  agent_ids: [],
  skill_ids: [],
  repo_ids: [],
  created_at: '2026-09-13T09:00:00.000Z',
};

const session: Session = {
  id: 'session-1',
  name: 'Live worker',
  status: 'running',
  shell: '/bin/zsh',
  copilot_session_id: null,
  copilot_workspace_id: null,
  copilot_app_managed: 0,
  terminal_window_id: 42,
  container_id: null,
  tab_id: tab.id,
  branch: null,
  branch_source: null,
  branch_repository: null,
  branch_repo_path: null,
  position_x: 20,
  position_y: 40,
  created_at: '2026-09-13T09:00:00.000Z',
  updated_at: '2026-09-13T09:00:00.000Z',
  agents: [],
};

async function main() {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; method: string }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ path, method });
    if (path === '/api/local-capability') {
      return new Response(JSON.stringify({
        capability: 'test-capability',
        header: 'X-CLI-Manager-Capability',
        realtimeProtocol: 'cli-manager.realtime.v1',
        realtimeCapabilityPrefix: 'cli-manager.capability.',
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (path === `/api/sessions/${session.id}` && method === 'DELETE') {
      return new Response(JSON.stringify({
        error: 'Could not terminate session',
        detail: 'The terminal is still running',
      }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (path === '/api/sessions' && method === 'GET') {
      return new Response(JSON.stringify([session]), {
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  }) as typeof fetch;

  resetLocalCapability();
  useStore.setState({
    sessions: [],
    tabs: [tab],
    notifications: [],
    activeSessionId: null,
  });

  await assert.rejects(
    deleteSessionWithRecovery(session),
    /The terminal is still running/
  );

  const state = useStore.getState();
  assert.deepEqual(
    calls.filter((call) => call.path !== '/api/local-capability'),
    [
      { path: `/api/sessions/${session.id}`, method: 'DELETE' },
      { path: '/api/sessions', method: 'GET' },
    ]
  );
  assert.equal(state.sessions[0]?.id, session.id);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0]?.severity, 'error');
  assert.match(state.notifications[0]?.message ?? '', /session list was refreshed/i);

  const markup = renderToStaticMarkup(
    <NotificationToastRegion
      notifications={state.notifications}
      sessionIds={new Set([session.id])}
      onOpen={() => {}}
      onDismiss={() => {}}
    />
  );
  assert.match(markup, /Could not delete session/);
  assert.match(markup, /The terminal is still running/);
  assert.match(markup, /role="status"/);

  resetLocalCapability();
  globalThis.fetch = originalFetch;
  console.log('\nPASS  HTTP 409 restores the session and shows an error notification');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
