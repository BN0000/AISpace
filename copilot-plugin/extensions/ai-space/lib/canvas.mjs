// Canvas callbacks, kept separate from the SDK wiring so they can be unit tested.
import { AiSpaceError, canvasUrl, isUuid, offlineState, requireSessionId, statusLine } from "./ai-space.mjs";

function copilotSessionOf(ctx) {
  const id = ctx?.sessionId ?? ctx?.session?.sessionId;
  return isUuid(id) ? id : null;
}

export function createCanvasHandlers(client) {
  async function readState() {
    try {
      return await client.state();
    } catch (error) {
      return offlineState(error);
    }
  }

  async function currentSession(ctx, state) {
    const copilotId = copilotSessionOf(ctx);
    const s = state ?? await readState();
    if (!copilotId || !s.available) return null;
    return s.sessions.find((session) => session.copilotSessionId === copilotId) ?? null;
  }

  async function targetSession(ctx, { fallbackToCurrent }) {
    const given = ctx?.input?.sessionId;
    if (given !== undefined) return requireSessionId(given);
    if (fallbackToCurrent) {
      const current = await currentSession(ctx);
      if (current) return current.id;
      throw new AiSpaceError("This Copilot conversation has no AI Space session. Pass sessionId (see get_state).", "invalid_input");
    }
    return requireSessionId(given);
  }

  return {
    async open(ctx) {
      const copilotSessionId = copilotSessionOf(ctx);
      const sessionId = ctx?.input?.sessionId;
      if (sessionId !== undefined) requireSessionId(sessionId);
      // Linking the conversation is best effort; the page still opens when AI Space is down.
      if (copilotSessionId) await client.syncCopilot(copilotSessionId).catch(() => null);
      const state = await readState();
      const focus = sessionId && state.available
        ? state.sessions.find((s) => s.id === sessionId) ?? null
        : await currentSession(ctx, state);
      return {
        title: "AI Space",
        status: statusLine(state, focus),
        url: canvasUrl(client.origin, { copilotSessionId, sessionId }),
      };
    },
    actions: {
      async get_state(ctx) {
        const state = await readState();
        if (!state.available) return state;
        const current = await currentSession(ctx, state);
        return { ...state, currentSessionId: current?.id ?? null };
      },
      async read_chat(ctx) {
        return client.chat(await targetSession(ctx, { fallbackToCurrent: true }), ctx?.input?.limit);
      },
      async send_message(ctx) {
        return client.send(await targetSession(ctx, { fallbackToCurrent: false }), ctx?.input?.prompt);
      },
      async fork_session(ctx) {
        return client.fork(await targetSession(ctx, { fallbackToCurrent: true }), ctx?.input?.maxTurnIndex);
      },
      async open_terminal(ctx) {
        return client.openTerminal(await targetSession(ctx, { fallbackToCurrent: false }));
      },
      async open_in_copilot(ctx) {
        return client.openInCopilot(await targetSession(ctx, { fallbackToCurrent: false }));
      },
    },
  };
}
