import { deleteSession, fetchSessions } from '../api/api';
import { createSessionDeleteErrorNotification } from '../state/notifications';
import { useStore } from '../state/store';
import type { Session } from '../../types';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The server rejected the request';
}

export async function deleteSessionWithRecovery(session: Session): Promise<void> {
  try {
    await deleteSession(session.id);
  } catch (error) {
    let refreshed = false;
    try {
      const sessions = await fetchSessions();
      useStore.getState().setSessions(sessions);
      refreshed = true;
    } catch (refreshError) {
      const state = useStore.getState();
      if (state.sessions.some((item) => item.id === session.id)) {
        state.setSessions([...state.sessions]);
      } else {
        state.addSession(session);
      }
      console.error('[sessions] Could not refresh after a failed deletion:', refreshError);
    }

    const state = useStore.getState();
    state.enqueueNotification(
      createSessionDeleteErrorNotification(
        session,
        state.tabs,
        errorMessage(error),
        { refreshed }
      )
    );
    throw error;
  }
}
