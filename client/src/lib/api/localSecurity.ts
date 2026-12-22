export const LOCAL_CAPABILITY_HEADER = 'X-CLI-Manager-Capability';
export const REALTIME_PROTOCOL = 'cli-manager.realtime.v1';
export const REALTIME_CAPABILITY_PREFIX = 'cli-manager.capability.';

interface CapabilityBootstrap {
  capability: string;
  header: string;
  realtimeProtocol: string;
  realtimeCapabilityPrefix: string;
}

let capabilityPromise: Promise<string> | null = null;

async function bootstrapCapability(): Promise<string> {
  const response = await globalThis.fetch('/api/local-capability', {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'X-CLI-Manager-Bootstrap': '1' },
  });
  const body = await response.json().catch(() => null) as CapabilityBootstrap | null;
  if (
    !response.ok ||
    !body ||
    typeof body.capability !== 'string' ||
    body.header !== LOCAL_CAPABILITY_HEADER ||
    body.realtimeProtocol !== REALTIME_PROTOCOL ||
    body.realtimeCapabilityPrefix !== REALTIME_CAPABILITY_PREFIX
  ) {
    throw new Error(
      typeof (body as any)?.error === 'string'
        ? (body as any).error
        : `Local capability bootstrap failed (${response.status})`
    );
  }
  return body.capability;
}

export function resetLocalCapability(): void {
  capabilityPromise = null;
}

export async function ensureLocalCapability(): Promise<string> {
  if (!capabilityPromise) {
    capabilityPromise = bootstrapCapability().catch((error) => {
      capabilityPromise = null;
      throw error;
    });
  }
  return capabilityPromise;
}

function authenticatedInit(init: RequestInit | undefined, capability: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set(LOCAL_CAPABILITY_HEADER, capability);
  return {
    ...init,
    headers,
    credentials: init?.credentials ?? 'same-origin',
  };
}

export async function controlPlaneFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  let capability = await ensureLocalCapability();
  let response = await globalThis.fetch(input, authenticatedInit(init, capability));
  if (response.status !== 401) return response;

  resetLocalCapability();
  capability = await ensureLocalCapability();
  response = await globalThis.fetch(input, authenticatedInit(init, capability));
  return response;
}

export async function realtimeWebSocketProtocols(): Promise<string[]> {
  const capability = await ensureLocalCapability();
  return [REALTIME_PROTOCOL, `${REALTIME_CAPABILITY_PREFIX}${capability}`];
}
