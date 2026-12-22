import { randomBytes, timingSafeEqual } from 'crypto';
import type { IncomingMessage } from 'http';
import net from 'net';
import type { Request, RequestHandler } from 'express';

export const LOCAL_CAPABILITY_HEADER = 'X-CLI-Manager-Capability';
export const LOCAL_BOOTSTRAP_HEADER = 'X-CLI-Manager-Bootstrap';
export const LOCAL_CAPABILITY_COOKIE = 'cli_manager_local_capability';
export const REALTIME_PROTOCOL = 'cli-manager.realtime.v1';
export const REALTIME_CAPABILITY_PREFIX = 'cli-manager.capability.';

const CAPABILITY_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;

export interface LocalSecurityConfig {
  bindHost: string;
  capability: string;
  allowedOrigins: ReadonlySet<string>;
}

interface RequestContext {
  origin?: string;
  host?: string;
  protocol: 'http' | 'https';
  fetchSite?: string;
  remoteAddress?: string;
}

export type AuthorizationResult =
  | { ok: true }
  | { ok: false; status: 401 | 403; error: string };

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function normalizeHostname(value: string): string {
  return value.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

export function isLoopbackHostname(value: string): boolean {
  const hostname = normalizeHostname(value);
  if (hostname === 'localhost' || hostname === '::1') return true;
  if (net.isIP(hostname) !== 4) return false;
  return hostname.split('.')[0] === '127';
}

export function isLoopbackAddress(value?: string): boolean {
  if (!value) return false;
  const withoutZone = value.split('%')[0];
  const normalized = withoutZone.startsWith('::ffff:')
    ? withoutZone.slice('::ffff:'.length)
    : withoutZone;
  return isLoopbackHostname(normalized);
}

function normalizeOrigin(value: string): string {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Origins must be plain HTTP(S) origins without credentials or paths');
  }
  return url.origin;
}

export function parseAllowedOrigins(value?: string): Set<string> {
  const origins = new Set<string>();
  for (const entry of value?.split(',') ?? []) {
    const trimmed = entry.trim();
    if (trimmed) origins.add(normalizeOrigin(trimmed));
  }
  return origins;
}

export function loadLocalSecurityConfig(
  env: NodeJS.ProcessEnv = process.env
): LocalSecurityConfig {
  const bindHost = (env.CLI_MANAGER_HOST || '127.0.0.1').trim();
  const validHostname =
    /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(bindHost);
  if (!bindHost || (net.isIP(bindHost) === 0 && !validHostname)) {
    throw new Error('CLI_MANAGER_HOST must be a hostname or IP address without a port');
  }

  const configuredCapability = env.CLI_MANAGER_CAPABILITY_TOKEN?.trim();
  if (configuredCapability && !CAPABILITY_PATTERN.test(configuredCapability)) {
    throw new Error(
      'CLI_MANAGER_CAPABILITY_TOKEN must be 32-256 URL-safe characters'
    );
  }
  const allowedOrigins = parseAllowedOrigins(env.CLI_MANAGER_ALLOWED_ORIGINS);
  if (!isLoopbackHostname(bindHost)) {
    if (!configuredCapability) {
      throw new Error(
        'Non-loopback CLI_MANAGER_HOST requires CLI_MANAGER_CAPABILITY_TOKEN'
      );
    }
    if (allowedOrigins.size === 0) {
      throw new Error(
        'Non-loopback CLI_MANAGER_HOST requires CLI_MANAGER_ALLOWED_ORIGINS'
      );
    }
  }

  return {
    bindHost,
    capability: configuredCapability || randomBytes(32).toString('base64url'),
    allowedOrigins,
  };
}

function requestOrigin(context: RequestContext): URL | null {
  if (!context.host) return null;
  try {
    return new URL(`${context.protocol}://${context.host}`);
  } catch {
    return null;
  }
}

export function hasTrustedRequestContext(
  context: RequestContext,
  allowedOrigins: ReadonlySet<string>
): boolean {
  if (context.fetchSite?.toLowerCase() === 'cross-site') return false;
  const target = requestOrigin(context);
  if (!target) return false;

  if (!context.origin) {
    return (
      isLoopbackAddress(context.remoteAddress) &&
      isLoopbackHostname(target.hostname)
    );
  }

  let origin: URL;
  try {
    origin = new URL(normalizeOrigin(context.origin));
  } catch {
    return false;
  }

  if (allowedOrigins.has(origin.origin)) return true;
  if (origin.origin === target.origin) {
    return (
      isLoopbackHostname(origin.hostname) &&
      isLoopbackAddress(context.remoteAddress)
    );
  }
  return false;
}

function parseCookies(value?: string): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of value?.split(';') ?? []) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const cookieValue = part.slice(separator + 1).trim();
    if (name) cookies.set(name, cookieValue);
  }
  return cookies;
}

function capabilityFromProtocols(value?: string): string | undefined {
  return value
    ?.split(',')
    .map((protocol) => protocol.trim())
    .find((protocol) => protocol.startsWith(REALTIME_CAPABILITY_PREFIX))
    ?.slice(REALTIME_CAPABILITY_PREFIX.length);
}

function tokensMatch(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function presentedCapability(
  headers: IncomingMessage['headers']
): string | undefined {
  return (
    headerValue(headers[LOCAL_CAPABILITY_HEADER.toLowerCase()]) ||
    parseCookies(headerValue(headers.cookie)).get(LOCAL_CAPABILITY_COOKIE) ||
    capabilityFromProtocols(headerValue(headers['sec-websocket-protocol']))
  );
}

function expressContext(req: Request): RequestContext {
  return {
    origin: req.get('Origin'),
    host: req.get('Host'),
    protocol: req.protocol === 'https' ? 'https' : 'http',
    fetchSite: req.get('Sec-Fetch-Site'),
    remoteAddress: req.socket.remoteAddress,
  };
}

function incomingContext(req: IncomingMessage): RequestContext {
  return {
    origin: headerValue(req.headers.origin),
    host: headerValue(req.headers.host),
    protocol: 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http',
    fetchSite: headerValue(req.headers['sec-fetch-site']),
    remoteAddress: req.socket.remoteAddress,
  };
}

function hasAgentToken(req: Request): boolean {
  const token = req.get('X-CLI-Manager-Token');
  return typeof token === 'string' && token.trim().length > 0;
}

/** Trigger webhooks are called from outside; each checks its own trigger secret. */
export function isTriggerHookRoute(req: Request): boolean {
  return req.method === 'POST' && /^\/api\/hooks\/[^/]+\/?$/i.test(req.path);
}

export function isAgentAuthenticatedRoute(req: Request): boolean {
  const requestPath = req.path.toLowerCase();
  if (
    requestPath === '/api/agent' ||
    requestPath.startsWith('/api/agent/')
  ) {
    return true;
  }
  if (!hasAgentToken(req)) return false;
  if (
    req.method === 'GET' &&
    /^\/api\/copilot-sessions\/[^/]+\/(?:turns|summary)$/.test(requestPath)
  ) {
    return true;
  }
  return (
    req.method === 'GET' &&
    (
      requestPath === '/api/agent-flows' ||
      /^\/api\/agent-flows\/[^/]+$/.test(requestPath)
    )
  );
}

function reject(
  status: 401 | 403,
  error: string
): AuthorizationResult {
  return { ok: false, status, error };
}

export function createLocalSecurityBoundary(config: LocalSecurityConfig) {
  const securityHeaders: RequestHandler = (_req, res, next) => {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  };

  function authorize(
    headers: IncomingMessage['headers'],
    context: RequestContext
  ): AuthorizationResult {
    if (!tokensMatch(presentedCapability(headers), config.capability)) {
      return reject(401, 'Missing or invalid local capability');
    }
    if (!hasTrustedRequestContext(context, config.allowedOrigins)) {
      return reject(403, 'Request origin or network peer is not trusted');
    }
    return { ok: true };
  }

  const bootstrap: RequestHandler = (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.get(LOCAL_BOOTSTRAP_HEADER) !== '1') {
      res.status(400).json({ error: `Missing ${LOCAL_BOOTSTRAP_HEADER} header` });
      return;
    }
    const context = expressContext(req);
    const target = requestOrigin(context);
    if (
      !isLoopbackAddress(context.remoteAddress) ||
      !target ||
      !isLoopbackHostname(target.hostname) ||
      !hasTrustedRequestContext(context, config.allowedOrigins)
    ) {
      res.status(403).json({
        error: 'Local capability bootstrap is available only through loopback',
      });
      return;
    }
    const secure = context.protocol === 'https' ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${LOCAL_CAPABILITY_COOKIE}=${config.capability}; Path=/; HttpOnly; SameSite=Strict${secure}`
    );
    res.json({
      capability: config.capability,
      header: LOCAL_CAPABILITY_HEADER,
      realtimeProtocol: REALTIME_PROTOCOL,
      realtimeCapabilityPrefix: REALTIME_CAPABILITY_PREFIX,
    });
  };

  const requireControlPlane: RequestHandler = (req, res, next) => {
    const requestPath = req.path.toLowerCase();
    if (
      !(requestPath === '/api' || requestPath.startsWith('/api/')) ||
      isAgentAuthenticatedRoute(req) ||
      isTriggerHookRoute(req)
    ) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = authorize(req.headers, expressContext(req));
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    next();
  };

  return {
    securityHeaders,
    bootstrap,
    requireControlPlane,
    authorizeWebSocket(req: IncomingMessage): AuthorizationResult {
      return authorize(req.headers, incomingContext(req));
    },
  };
}
