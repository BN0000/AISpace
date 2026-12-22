// Small, dependency-free client for the local AI Space server.
// Everything here is pure or takes an injectable fetch so it can be unit tested.

export const DEFAULT_AI_SPACE_URL = "http://127.0.0.1:3001";
export const OFFLINE_HINT = "Start AI Space (npm run dev in the AI Space checkout), then reopen the canvas.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(["idle", "running", "waiting"]);
const LINK_TYPES = new Set(["full_history", "summary", "boundary", "worktree", "custom"]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MAX_PROMPT = 20_000;

export class AiSpaceError extends Error {
  constructor(message, code = "ai_space_unavailable", status = 0) {
    super(message);
    this.name = "AiSpaceError";
    this.code = code;
    this.status = status;
  }
}

/** AI Space must run on this computer: only loopback origins are accepted. */
export function resolveBaseUrl(value = DEFAULT_AI_SPACE_URL) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("AI_SPACE_URL must be an absolute URL, e.g. http://127.0.0.1:3001.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("AI_SPACE_URL must use http or https.");
  }
  if (!LOOPBACK.has(url.hostname)) throw new TypeError("AI_SPACE_URL must point at this computer (127.0.0.1 or localhost).");
  if (url.username || url.password) throw new TypeError("AI_SPACE_URL must not contain credentials.");
  if (url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new TypeError("AI_SPACE_URL must be an origin only, without a path or query.");
  }
  return url.origin;
}

export function isUuid(value) {
  return typeof value === "string" && UUID.test(value);
}

export function requireSessionId(value, field = "sessionId") {
  if (!isUuid(value)) throw new AiSpaceError(`${field} must be an AI Space session ID (a UUID).`, "invalid_input");
  return value;
}

function text(value, fallback = "", limit = 160) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : fallback;
}

/** Compact, model-friendly view of the AI Space map. */
export function shapeState({ sessions, tabs, links }, checkedAt = new Date().toISOString()) {
  if (!Array.isArray(sessions) || !Array.isArray(tabs) || !Array.isArray(links)) {
    throw new AiSpaceError("AI Space returned an unexpected response.", "invalid_response");
  }
  const spaceNames = new Map(tabs.filter((t) => isUuid(t?.id)).map((t) => [t.id, text(t.name, "Untitled space", 80)]));
  const shaped = sessions
    .filter((s) => isUuid(s?.id))
    .map((s) => ({
      id: s.id,
      name: text(s.name, "Untitled session", 120),
      status: STATUSES.has(s.status) ? s.status : "idle",
      spaceId: isUuid(s.tab_id) ? s.tab_id : null,
      space: spaceNames.get(s.tab_id) ?? null,
      copilotSessionId: isUuid(s.copilot_session_id) ? s.copilot_session_id : null,
      branch: text(s.branch, "", 160) || null,
    }));
  const known = new Set(shaped.map((s) => s.id));
  const shapedLinks = links
    .filter((l) => LINK_TYPES.has(l?.link_type) && known.has(l?.source_session_id) && known.has(l?.target_session_id))
    .map((l) => ({ from: l.source_session_id, to: l.target_session_id, type: l.link_type }));
  const perSpace = new Map();
  for (const s of shaped) if (s.spaceId) perSpace.set(s.spaceId, (perSpace.get(s.spaceId) ?? 0) + 1);

  return {
    available: true,
    checkedAt,
    counts: {
      sessions: shaped.length,
      running: shaped.filter((s) => s.status === "running").length,
      waiting: shaped.filter((s) => s.status === "waiting").length,
    },
    spaces: tabs
      .filter((t) => isUuid(t?.id))
      .map((t) => ({ id: t.id, name: spaceNames.get(t.id), sessions: perSpace.get(t.id) ?? 0 })),
    sessions: shaped,
    links: shapedLinks,
  };
}

export function offlineState(error, checkedAt = new Date().toISOString()) {
  return {
    available: false,
    checkedAt,
    error: text(error instanceof Error ? error.message : String(error), "AI Space is unavailable.", 300),
    hint: OFFLINE_HINT,
  };
}

/** Last `limit` chat messages plus how a new prompt would be delivered. */
export function shapeChat(chat, limit = 10) {
  const messages = Array.isArray(chat?.messages) ? chat.messages : [];
  const count = Math.min(Math.max(Number.isInteger(limit) ? limit : 10, 1), 50);
  return {
    status: text(chat?.status, "unavailable", 20),
    route: text(chat?.route, "blocked", 20),
    blocker: text(chat?.blocker, "", 400) || null,
    busy: chat?.busy === true,
    earlier: chat?.earlier === true || messages.length > count,
    messages: messages.slice(-count).map((m) => ({
      role: m?.role === "user" ? "user" : "assistant",
      content: text(m?.content, "", 4000),
      timestamp: typeof m?.timestamp === "string" ? m.timestamp : null,
    })),
  };
}

export function validatePrompt(value) {
  const prompt = typeof value === "string" ? value.trim() : "";
  if (!prompt) throw new AiSpaceError("prompt must be a non-empty string.", "invalid_input");
  if (prompt.length > MAX_PROMPT) throw new AiSpaceError(`prompt can be at most ${MAX_PROMPT} characters.`, "invalid_input");
  return prompt;
}

/** The page the canvas shows: the AI Space map, focused on a session when known. */
export function canvasUrl(baseUrl, { copilotSessionId, sessionId } = {}) {
  const url = new URL(`${resolveBaseUrl(baseUrl)}/`);
  if (isUuid(sessionId)) url.searchParams.set("session", sessionId);
  else if (isUuid(copilotSessionId)) url.searchParams.set("copilotSessionId", copilotSessionId);
  return url.href;
}

export function statusLine(state, current) {
  if (!state?.available) return "AI Space is offline";
  const counts = `${state.counts.running} running · ${state.counts.waiting} waiting`;
  return current ? `${current.name} · ${counts}` : counts;
}

async function readJson(response) {
  const body = await response.text();
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {
    throw new AiSpaceError("AI Space returned a non-JSON response.", "invalid_response", response.status);
  }
}

/**
 * Talks to the AI Space control plane with its local capability. The capability
 * is fetched once (same handshake the AI Space web page uses) and refreshed on 401.
 */
export function createAiSpaceClient({ baseUrl = DEFAULT_AI_SPACE_URL, fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const origin = resolveBaseUrl(baseUrl);
  let capability = null;

  async function getCapability(signal, force = false) {
    if (force) capability = null;
    if (!capability) {
      const pending = (async () => {
        const response = await fetchImpl(`${origin}/api/local-capability`, {
          headers: { accept: "application/json", "x-cli-manager-bootstrap": "1" },
          cache: "no-store",
          signal,
        });
        const body = await readJson(response);
        if (!response.ok || typeof body?.capability !== "string") {
          throw new AiSpaceError(`AI Space refused the local handshake (HTTP ${response.status}).`, "ai_space_auth_failed", response.status);
        }
        return body.capability;
      })();
      capability = pending;
      pending.catch(() => { if (capability === pending) capability = null; });
    }
    return capability;
  }

  async function request(method, path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const attempt = async (force) => fetchImpl(`${origin}${path}`, {
        method,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          "x-cli-manager-capability": await getCapability(controller.signal, force),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      // A reused keep-alive socket can be closed by the server mid-request.
      // Reads are safe to repeat once; writes are never repeated.
      const send = async (force) => {
        try {
          return await attempt(force);
        } catch (error) {
          if (method !== "GET" || error?.name === "AbortError" || error instanceof AiSpaceError) throw error;
          return attempt(force);
        }
      };
      let response = await send(false);
      if (response.status === 401) response = await send(true);
      const data = await readJson(response);
      if (!response.ok) {
        const detail = typeof data?.error === "string" ? data.error.slice(0, 300) : `HTTP ${response.status}`;
        throw new AiSpaceError(`AI Space: ${detail}`, "ai_space_request_failed", response.status);
      }
      return data;
    } catch (error) {
      if (error instanceof AiSpaceError) throw error;
      if (error?.name === "AbortError") throw new AiSpaceError("AI Space did not answer in time.", "ai_space_timeout");
      throw new AiSpaceError(`Cannot reach AI Space at ${origin}.`, "ai_space_unavailable");
    } finally {
      clearTimeout(timer);
    }
  }

  const id = (value) => encodeURIComponent(requireSessionId(value));

  return {
    origin,
    request,
    async state() {
      const [sessions, tabs, links] = await Promise.all([
        request("GET", "/api/sessions"),
        request("GET", "/api/tabs"),
        request("GET", "/api/context-links"),
      ]);
      return shapeState({ sessions, tabs, links });
    },
    /** Tell AI Space which Copilot conversation is active so its card is linked. */
    syncCopilot(copilotSessionId) {
      return request("POST", "/api/copilot-app/sync", isUuid(copilotSessionId) ? { activeSessionId: copilotSessionId } : {});
    },
    async chat(sessionId, limit) {
      return shapeChat(await request("GET", `/api/sessions/${id(sessionId)}/chat`), limit);
    },
    async send(sessionId, prompt) {
      const result = await request("POST", `/api/sessions/${id(sessionId)}/chat`, { prompt: validatePrompt(prompt) });
      return { ok: true, route: result?.route ?? null, turnId: result?.turn?.id ?? null };
    },
    async fork(sessionId, maxTurnIndex) {
      if (maxTurnIndex !== undefined && (!Number.isInteger(maxTurnIndex) || maxTurnIndex < -1)) {
        throw new AiSpaceError("maxTurnIndex must be an integer of -1 or greater.", "invalid_input");
      }
      const result = await request("POST", `/api/sessions/${id(sessionId)}/fork`, maxTurnIndex === undefined ? {} : { maxTurnIndex });
      const session = result?.session;
      return {
        ok: isUuid(session?.id),
        session: isUuid(session?.id) ? { id: session.id, name: text(session.name, "Forked session", 120) } : null,
      };
    },
    async openTerminal(sessionId) {
      const result = await request("POST", `/api/sessions/${id(sessionId)}/open-terminal`, {});
      return { ok: result?.ok === true, action: text(result?.action, "opened", 40) };
    },
    async openInCopilot(sessionId) {
      await request("POST", `/api/sessions/${id(sessionId)}/open-copilot`, {});
      return { ok: true };
    },
  };
}
