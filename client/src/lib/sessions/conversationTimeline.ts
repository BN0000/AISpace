import type { ContextBlock, ContextBlocksResponse } from '../../types';

/** Serialize event-driven refreshes without starving rendered content during a write burst. */
export class ConversationRefresh {
  private pending = false;
  private running = false;
  private disposed = false;
  private controller: AbortController | null = null;

  constructor(
    private readonly load: (signal: AbortSignal) => Promise<ContextBlocksResponse>,
    private readonly apply: (result: ContextBlocksResponse) => void,
    private readonly onError: (error: unknown) => void,
    private readonly onLoading: (loading: boolean) => void
  ) {}

  refresh(): void {
    if (this.disposed) return;
    this.pending = true;
    if (!this.running) void this.run();
  }

  dispose(): void {
    this.disposed = true;
    this.pending = false;
    this.controller?.abort();
  }

  private async run(): Promise<void> {
    this.running = true;
    this.onLoading(true);
    while (this.pending && !this.disposed) {
      this.pending = false;
      const controller = new AbortController();
      this.controller = controller;
      try {
        const result = await this.load(controller.signal);
        if (!this.disposed && !controller.signal.aborted) this.apply(result);
      } catch (error) {
        if (!this.disposed && !controller.signal.aborted) this.onError(error);
      }
    }
    this.running = false;
    this.controller = null;
    if (!this.disposed) this.onLoading(false);
  }
}

export function reconcileConversationExpansion(
  before: ContextBlock[], after: ContextBlock[], expanded: Set<string>
): Set<string> {
  const remaining = new Set(after.map((block) => block.id));
  const next = new Set([...expanded].filter((id) => remaining.has(id)));
  const previousLatest = before[before.length - 1];
  const latest = after[after.length - 1];
  if (latest && (!previousLatest || expanded.has(previousLatest.id))) next.add(latest.id);
  return next;
}

export function retainConversationSnapshot(
  previous: ContextBlocksResponse | null, result: ContextBlocksResponse
): ContextBlocksResponse {
  if (!previous || !result.linked || previous.copilotSessionId !== result.copilotSessionId) return result;
  const retained = { ...result };
  if (result.history && result.history.status !== 'available') {
    retained.blocks = previous.blocks;
    retained.totalTurns = previous.totalTurns;
    retained.truncated = previous.truncated;
    retained.truncationReason = previous.truncationReason;
  }
  if (result.live?.status === 'unavailable' && previous.live?.messages.length) {
    retained.live = { ...result.live, messages: previous.live.messages, retained: true };
  }
  return retained;
}

export function conversationContentKey(snapshot: ContextBlocksResponse): string {
  return JSON.stringify([
    snapshot.blocks.map((block) => block.turns),
    snapshot.live?.messages.map((message) => [message.id, message.content, message.state]),
  ]);
}
