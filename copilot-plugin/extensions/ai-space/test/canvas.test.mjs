import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  AiSpaceError,
  canvasUrl,
  createAiSpaceClient,
  resolveBaseUrl,
  shapeChat,
  shapeState,
  statusLine,
} from "../lib/ai-space.mjs";
import { createCanvasHandlers } from "../lib/canvas.mjs";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const TAB = "33333333-3333-4333-8333-333333333333";
const COPILOT = "44444444-4444-4444-8444-444444444444";

const sessions = [
  { id: A, name: "Planner", status: "running", tab_id: TAB, copilot_session_id: COPILOT, branch: "main" },
  { id: B, name: "Writer", status: "waiting", tab_id: TAB, copilot_session_id: null },
  { id: "not-a-uuid", name: "bad" },
];
const tabs = [{ id: TAB, name: "Project" }];
const links = [
  { source_session_id: A, target_session_id: B, link_type: "summary" },
  { source_session_id: A, target_session_id: "gone", link_type: "summary" },
];

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const { pathname } = new URL(url);
    calls.push({ method: init.method ?? "GET", path: pathname, headers: init.headers, body: init.body });
    const route = routes[`${init.method ?? "GET"} ${pathname}`];
    const [status, body] = typeof route === "function" ? route(calls) : route ?? [404, { error: "nope" }];
    return new Response(body === undefined ? "" : JSON.stringify(body), { status });
  };
  return { fetchImpl, calls };
}

const baseRoutes = {
  "GET /api/local-capability": [200, { capability: "cap-1" }],
  "GET /api/sessions": [200, sessions],
  "GET /api/tabs": [200, tabs],
  "GET /api/context-links": [200, links],
};

test("only loopback origins are accepted", () => {
  assert.equal(resolveBaseUrl("http://localhost:3101/"), "http://localhost:3101");
  for (const bad of ["http://example.com", "ftp://127.0.0.1", "http://u:p@127.0.0.1", "http://127.0.0.1/x", "nope"]) {
    assert.throws(() => resolveBaseUrl(bad), TypeError, bad);
  }
});

test("state is compact and drops broken rows", () => {
  const state = shapeState({ sessions, tabs, links });
  assert.deepEqual(state.counts, { sessions: 2, running: 1, waiting: 1 });
  assert.equal(state.sessions[0].space, "Project");
  assert.equal(state.sessions[0].copilotSessionId, COPILOT);
  assert.deepEqual(state.links, [{ from: A, to: B, type: "summary" }]);
  assert.deepEqual(state.spaces, [{ id: TAB, name: "Project", sessions: 2 }]);
  assert.equal(statusLine(state, state.sessions[0]), "Planner · 1 running · 1 waiting");
  assert.equal(statusLine({ available: false }), "AI Space is offline");
});

test("canvas URL focuses an AI Space session first, else the Copilot conversation", () => {
  assert.equal(canvasUrl("http://127.0.0.1:3001", { sessionId: A, copilotSessionId: COPILOT }), `http://127.0.0.1:3001/?session=${A}`);
  assert.equal(canvasUrl("http://127.0.0.1:3001", { copilotSessionId: COPILOT }), `http://127.0.0.1:3001/?copilotSessionId=${COPILOT}`);
  assert.equal(canvasUrl("http://127.0.0.1:3001", { copilotSessionId: "x" }), "http://127.0.0.1:3001/");
});

test("chat keeps the latest messages only", () => {
  const messages = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }));
  const chat = shapeChat({ status: "available", route: "background", busy: false, messages }, 3);
  assert.deepEqual(chat.messages.map((m) => m.content), ["m9", "m10", "m11"]);
  assert.equal(chat.earlier, true);
});

test("client sends the capability and retries once on 401", async () => {
  let capabilityCalls = 0;
  let sessionCalls = 0;
  const { fetchImpl, calls } = fakeFetch({
    ...baseRoutes,
    "GET /api/local-capability": () => [200, { capability: `cap-${++capabilityCalls}` }],
    "GET /api/sessions": () => (++sessionCalls === 1 ? [401, { error: "stale" }] : [200, sessions]),
  });
  const client = createAiSpaceClient({ baseUrl: "http://127.0.0.1:3101", fetchImpl });
  const state = await client.state();
  assert.equal(state.available, true);
  const sessionRequests = calls.filter((c) => c.path === "/api/sessions");
  assert.equal(sessionRequests.at(-1).headers["x-cli-manager-capability"], "cap-2");
});

test("client posts chat, fork and terminal requests to the right routes", async () => {
  const { fetchImpl, calls } = fakeFetch({
    ...baseRoutes,
    [`POST /api/sessions/${B}/chat`]: [202, { route: "background", turn: { id: "t1" } }],
    [`POST /api/sessions/${A}/fork`]: [201, { session: { id: B, name: "Planner (fork)" } }],
    [`POST /api/sessions/${B}/open-terminal`]: [202, { ok: true, action: "starting" }],
  });
  const client = createAiSpaceClient({ fetchImpl });
  assert.deepEqual(await client.send(B, "  hello  "), { ok: true, route: "background", turnId: "t1" });
  assert.equal(JSON.parse(calls.at(-1).body).prompt, "hello");
  assert.deepEqual(await client.fork(A, 3), { ok: true, session: { id: B, name: "Planner (fork)" } });
  assert.deepEqual(JSON.parse(calls.at(-1).body), { maxTurnIndex: 3 });
  assert.deepEqual(await client.openTerminal(B), { ok: true, action: "starting" });
  await assert.rejects(client.send(B, "   "), AiSpaceError);
  await assert.rejects(client.fork("../etc", undefined), AiSpaceError);
});

test("a dropped connection retries reads once but never writes", async () => {
  const counts = { get: 0, post: 0 };
  const fetchImpl = async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (pathname === "/api/local-capability") return new Response(JSON.stringify({ capability: "c" }), { status: 200 });
    if ((init.method ?? "GET") === "GET") {
      if (++counts.get === 1) throw new TypeError("fetch failed: other side closed");
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    }
    counts.post++;
    throw new TypeError("fetch failed: other side closed");
  };
  const client = createAiSpaceClient({ fetchImpl });
  assert.equal((await client.chat(A)).messages.length, 0);
  assert.equal(counts.get, 2);
  await assert.rejects(client.send(A, "hi"), /Cannot reach AI Space/);
  assert.equal(counts.post, 1);
});

test("server errors come back as readable errors", async () => {
  const { fetchImpl } = fakeFetch({ ...baseRoutes, [`POST /api/sessions/${B}/chat`]: [409, { error: "Session is blocked" }] });
  const client = createAiSpaceClient({ fetchImpl });
  await assert.rejects(client.send(B, "hi"), /AI Space: Session is blocked/);
  const down = createAiSpaceClient({ fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  await assert.rejects(down.state(), /Cannot reach AI Space/);
});

test("open focuses this conversation's session and links it", async () => {
  const { fetchImpl, calls } = fakeFetch({ ...baseRoutes, "POST /api/copilot-app/sync": [200, { available: true }] });
  const handlers = createCanvasHandlers(createAiSpaceClient({ fetchImpl }));
  const result = await handlers.open({ sessionId: COPILOT, input: {} });
  assert.deepEqual(result, {
    title: "AI Space",
    status: "Planner · 1 running · 1 waiting",
    url: `http://127.0.0.1:3001/?copilotSessionId=${COPILOT}`,
  });
  assert.ok(calls.some((c) => c.path === "/api/copilot-app/sync" && JSON.parse(c.body).activeSessionId === COPILOT));

  const other = await handlers.open({ sessionId: COPILOT, input: { sessionId: B } });
  assert.equal(other.url, `http://127.0.0.1:3001/?session=${B}`);
  assert.equal(other.status, "Writer · 1 running · 1 waiting");
});

test("open still returns the page when AI Space is down", async () => {
  const handlers = createCanvasHandlers(createAiSpaceClient({ fetchImpl: async () => { throw new Error("down"); } }));
  const result = await handlers.open({ sessionId: COPILOT, input: {} });
  assert.equal(result.status, "AI Space is offline");
});

test("actions default to this conversation's session where it makes sense", async () => {
  const { fetchImpl, calls } = fakeFetch({
    ...baseRoutes,
    [`GET /api/sessions/${A}/chat`]: [200, { status: "available", route: "terminal", messages: [{ role: "user", content: "hi" }] }],
    [`POST /api/sessions/${A}/fork`]: [201, { session: { id: B, name: "fork" } }],
  });
  const handlers = createCanvasHandlers(createAiSpaceClient({ fetchImpl }));
  const state = await handlers.actions.get_state({ sessionId: COPILOT, input: {} });
  assert.equal(state.currentSessionId, A);
  const chat = await handlers.actions.read_chat({ sessionId: COPILOT, input: {} });
  assert.equal(chat.messages[0].content, "hi");
  await handlers.actions.fork_session({ sessionId: COPILOT, input: {} });
  assert.equal(calls.at(-1).path, `/api/sessions/${A}/fork`);
  await assert.rejects(handlers.actions.send_message({ sessionId: COPILOT, input: { prompt: "x" } }), /sessionId/);
  await assert.rejects(
    handlers.actions.read_chat({ sessionId: "55555555-5555-4555-8555-555555555555", input: {} }),
    /has no AI Space session/
  );
});

test("every declared action has a handler and vice versa", () => {
  const manifest = JSON.parse(readFileSync(new URL("../extension.json", import.meta.url), "utf8"));
  const declared = manifest.canvases[0].actions.map((a) => a.name).sort();
  const handlers = Object.keys(createCanvasHandlers({}).actions).sort();
  assert.deepEqual(declared, handlers);
  assert.equal(manifest.canvases[0].id, "ai-space");
});
