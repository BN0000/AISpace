import { randomUUID } from 'crypto';

export interface RealtimeMetadata {
  streamId: string;
  revision: number;
}

export type RealtimePayload = { type: string; [key: string]: unknown };
export type RealtimeEvent<T extends RealtimePayload = RealtimePayload> =
  T & RealtimeMetadata;

/**
 * Gives every server lifetime a stable stream id and every emitted mutation a
 * monotonic revision. A reconnect snapshot uses the current revision so the
 * client can replace stale state without replaying already observed events.
 */
export class RealtimeSequence {
  readonly streamId: string;
  private revision = 0;

  constructor(streamId = randomUUID()) {
    this.streamId = streamId;
  }

  event<T extends RealtimePayload>(payload: T): RealtimeEvent<T> {
    this.revision += 1;
    return {
      ...payload,
      streamId: this.streamId,
      revision: this.revision,
    };
  }

  snapshot<T extends RealtimePayload>(payload: T): RealtimeEvent<T> {
    return {
      ...payload,
      streamId: this.streamId,
      revision: this.revision,
    };
  }

  currentRevision(): number {
    return this.revision;
  }
}
