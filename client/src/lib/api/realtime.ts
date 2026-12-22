export interface RealtimeMetadata {
  streamId: string;
  revision: number;
}

export type RealtimeDecision = 'apply' | 'ignore' | 'resync';

/**
 * WebSocket delivery is ordered, but reconnects and duplicated frames still
 * need an explicit guard. Events are accepted only when they continue the
 * current server stream; an authoritative snapshot starts or repairs a stream.
 */
export class RealtimeRevisionGate {
  private streamId: string | null = null;
  private revision = -1;
  private awaitingSnapshot = true;
  private pendingStreamId: string | null = null;
  private requiredSnapshotRevision = -1;

  beginConnection(): void {
    this.awaitingSnapshot = true;
    this.pendingStreamId = null;
    this.requiredSnapshotRevision = -1;
  }

  requireSnapshot(): void {
    this.awaitingSnapshot = true;
  }

  acceptSnapshot(metadata: RealtimeMetadata): RealtimeDecision {
    if (
      this.awaitingSnapshot &&
      this.pendingStreamId &&
      metadata.streamId === this.streamId &&
      metadata.streamId !== this.pendingStreamId
    ) {
      return 'resync';
    }
    if (
      this.awaitingSnapshot &&
      metadata.streamId === this.pendingStreamId &&
      metadata.revision < this.requiredSnapshotRevision
    ) {
      return 'resync';
    }
    if (
      metadata.streamId === this.streamId &&
      metadata.revision < this.revision
    ) {
      return 'ignore';
    }
    this.streamId = metadata.streamId;
    this.revision = metadata.revision;
    this.awaitingSnapshot = false;
    this.pendingStreamId = null;
    this.requiredSnapshotRevision = -1;
    return 'apply';
  }

  acceptEvent(metadata?: Partial<RealtimeMetadata>): RealtimeDecision {
    // Unit tests and older local senders can still use unsequenced messages.
    if (
      typeof metadata?.streamId !== 'string' ||
      typeof metadata.revision !== 'number'
    ) {
      return 'apply';
    }
    if (
      this.awaitingSnapshot ||
      metadata.streamId !== this.streamId ||
      metadata.revision > this.revision + 1
    ) {
      this.awaitingSnapshot = true;
      if (
        this.pendingStreamId === null ||
        this.pendingStreamId !== metadata.streamId
      ) {
        this.pendingStreamId = metadata.streamId;
        this.requiredSnapshotRevision = metadata.revision;
      } else {
        this.requiredSnapshotRevision = Math.max(
          this.requiredSnapshotRevision,
          metadata.revision
        );
      }
      return 'resync';
    }
    if (metadata.revision <= this.revision) return 'ignore';
    this.revision = metadata.revision;
    return 'apply';
  }

  isAwaitingSnapshot(): boolean {
    return this.awaitingSnapshot;
  }
}

/**
 * Coalesces refresh-only events and prevents an older request from overwriting
 * a newer mutation or snapshot.
 */
export class LatestRefreshQueue<Key extends string, Value> {
  private pending = new Set<Key>();
  private generations = new Map<Key, number>();
  private controllers = new Map<Key, AbortController>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly load: (key: Key, signal: AbortSignal) => Promise<Value>,
    private readonly apply: (key: Key, value: Value) => void,
    private readonly onError: (key: Key, error: unknown) => void = () => {},
    private readonly delayMs = 25
  ) {}

  schedule(key: Key): void {
    this.invalidate(key);
    this.pending.add(key);
    this.armTimer();
  }

  supersede(key: Key): void {
    const refreshStillNeeded =
      this.pending.has(key) || this.controllers.has(key);
    this.invalidate(key);
    if (!refreshStillNeeded) return;
    this.pending.add(key);
    this.armTimer();
  }

  private armTimer(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.delayMs);
  }

  invalidate(key: Key): void {
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.controllers.get(key)?.abort();
    this.controllers.delete(key);
  }

  invalidateAll(): void {
    for (const key of this.generations.keys()) this.invalidate(key);
    this.pending.clear();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.invalidateAll();
  }

  private flush(): void {
    const keys = [...this.pending];
    this.pending.clear();
    for (const key of keys) {
      const generation = this.generations.get(key) ?? 0;
      const controller = new AbortController();
      this.controllers.set(key, controller);
      void this.load(key, controller.signal)
        .then((value) => {
          if (
            !controller.signal.aborted &&
            this.generations.get(key) === generation
          ) {
            this.apply(key, value);
          }
        })
        .catch((error) => {
          if (!controller.signal.aborted) this.onError(key, error);
        })
        .finally(() => {
          if (this.controllers.get(key) === controller) {
            this.controllers.delete(key);
          }
        });
    }
  }
}
