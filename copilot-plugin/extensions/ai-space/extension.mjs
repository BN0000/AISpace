import { readFileSync } from "node:fs";
import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";

import { DEFAULT_AI_SPACE_URL, createAiSpaceClient } from "./lib/ai-space.mjs";
import { createCanvasHandlers } from "./lib/canvas.mjs";

// extension.json advertises the canvas before this process starts; reuse it so
// the declared actions and the registered handlers cannot drift apart.
const manifest = JSON.parse(readFileSync(new URL("./extension.json", import.meta.url), "utf8"));
const declared = manifest.canvases[0];

const client = createAiSpaceClient({ baseUrl: process.env.AI_SPACE_URL || DEFAULT_AI_SPACE_URL });
const handlers = createCanvasHandlers(client);

function asCanvasError(error) {
  if (error instanceof CanvasError) return error;
  return new CanvasError(
    typeof error?.code === "string" ? error.code : "ai_space_action_failed",
    error instanceof Error ? error.message : "The AI Space action failed."
  );
}

function guarded(fn) {
  return async (ctx) => {
    try {
      return await fn(ctx);
    } catch (error) {
      throw asCanvasError(error);
    }
  };
}

await joinSession({
  canvases: {
    definitions: [
      createCanvas({
        ...declared,
        actions: declared.actions.map((action) => {
          const handler = handlers.actions[action.name];
          if (!handler) throw new Error(`No handler for declared action ${action.name}`);
          return { ...action, handler: guarded(handler) };
        }),
        open: guarded(handlers.open),
      }),
    ],
  },
});
