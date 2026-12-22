import type { Session } from './sessions';

export interface SessionStatusSnapshotEntry {
  id: string;
  status: Session['status'];
}

export interface SessionStatusSnapshotMessage {
  type: 'sessions:status-snapshot';
  sessions: SessionStatusSnapshotEntry[];
}

export function createSessionStatusSnapshot(
  sessions: readonly Pick<Session, 'id' | 'status' | 'kind'>[]
): SessionStatusSnapshotMessage {
  return {
    type: 'sessions:status-snapshot',
    sessions: sessions.filter((session) => session.kind !== 'document').map(({ id, status }) => ({ id, status })),
  };
}
