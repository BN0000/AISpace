import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CreateSessionDialog from '../src/components/dialogs/CreateSessionDialog';
import { createSession, type CreateSessionRequest } from '../src/lib/api/api';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { PERMISSION_OPTIONS } from '../src/lib/sessions/sessionPermissions';
import type { PermissionMode } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const markup = renderToStaticMarkup(React.createElement(CreateSessionDialog, {
  defaultName: 'Session 1',
  tabId: 'project-1',
  onClose: () => undefined,
}));

check('dialog exposes exactly two working styles',
  (markup.match(/Interactive/g) ?? []).length >= 1 &&
  (markup.match(/Independent/g) ?? []).length >= 1 &&
  markup.includes('Copilot may pause to ask for clarification') &&
  markup.includes('Copilot makes reasonable assumptions and continues'));
check('dialog exposes all permission presets independently of working style',
  PERMISSION_OPTIONS.length === 5 &&
  PERMISSION_OPTIONS.every((option) => markup.includes(option.label)));
check('dialog exposes no agent, repository, worktree, template, or container selector',
  !markup.includes('Project template') &&
  !markup.includes('Worktree') &&
  !markup.includes('Repository') &&
  !markup.includes('Container') &&
  !markup.includes('Agent pool'));

const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push({ input, init });
  const url = String(input);
  if (url === '/api/local-capability') {
    return new Response(JSON.stringify({
      capability: 'test-capability',
      header: 'X-CLI-Manager-Capability',
      realtimeProtocol: 'cli-manager.realtime.v1',
      realtimeCapabilityPrefix: 'cli-manager.capability.',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url === '/api/sessions') {
    return new Response(JSON.stringify({ id: 'created-session', name: 'created' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ error: `Unexpected URL ${url}` }), { status: 500 });
};

const modes = PERMISSION_OPTIONS.map((option) => option.value as PermissionMode);
const styles = [false, true];
for (const mode of modes) {
  for (const noAskUser of styles) {
    resetLocalCapability();
    calls.length = 0;
    const request: CreateSessionRequest = {
      name: `${mode}-${noAskUser ? 'independent' : 'interactive'}`,
      tabId: 'project-1',
      permissionMode: mode,
      noAskUser,
    };
    await createSession(request);
    const createCall = calls.find((call) => String(call.input) === '/api/sessions');
    const payload = JSON.parse(String(createCall?.init?.body ?? '{}'));
    const headers = new Headers(createCall?.init?.headers);
    check(`API payload preserves ${mode} ${noAskUser ? 'Independent' : 'Interactive'}`,
      createCall?.init?.method === 'POST' &&
      headers.get('Content-Type') === 'application/json' &&
      headers.get('X-CLI-Manager-Capability') === 'test-capability' &&
      payload.name === request.name &&
      payload.tabId === 'project-1' &&
      payload.permission_mode === mode &&
      payload.no_ask_user === (noAskUser ? 1 : 0));
  }
}

console.log(`\n${total - failed}/${total} create-session dialog checks passed`);
process.exit(failed === 0 ? 0 : 1);
