import {
  closeTab,
  getTabClosePlan,
  type TabCloseAction,
  type TabCloseError,
  type TabDeletion,
} from '../projects/tabs';
import {
  hasManagedTerminalRuntime,
  terminateSessionRuntime,
  type SessionRuntimeStopper,
  type SessionTerminationFailure,
  type SessionTerminationResult,
} from '../nodes/sessions/sessions';
import {
  cancelAndAwaitFlowExecutions,
  cleanupFlowArtifacts,
} from '../automation/agent-flows';

export type ProjectCloseFailureCode =
  | TabCloseError['error']
  | 'unmanaged_live_sessions'
  | 'session_termination_failed'
  | 'flow_cancellation_failed'
  | 'artifact_cleanup_failed'
  | 'close_failed';

export interface ProjectCloseFailure {
  ok: false;
  error: ProjectCloseFailureCode;
  detail: string;
  sessionCount?: number;
  failedSessionIds?: string[];
  stoppedSessionIds?: string[];
  currentSessionIds?: string[];
  flowCount?: number;
  activeFlowIds?: string[];
  currentFlowIds?: string[];
}

export interface ProjectCloseSuccess {
  ok: true;
  result: TabDeletion;
}

export type ProjectCloseOutcome = ProjectCloseSuccess | ProjectCloseFailure;

function fromTabError(error: TabCloseError): ProjectCloseFailure {
  return {
    ok: false,
    ...error,
  };
}

/**
 * Coordinate runtime shutdown with the atomic database close.
 *
 * Runtime work must happen before deleting records. Active flow executors are
 * cancelled and awaited before their managed artifacts are removed. If any
 * managed terminal cannot be stopped, the project remains intact and the
 * response identifies every session whose runtime was already stopped. The
 * final database commit verifies both preflight session and flow sets.
 */
export async function closeProjectTab(
  tabId: string,
  action: TabCloseAction | undefined,
  stopRuntime: SessionRuntimeStopper
): Promise<ProjectCloseOutcome> {
  if (action !== undefined && action !== 'move' && action !== 'terminate') {
    return {
      ok: false,
      error: 'invalid_action',
      detail: 'Session action must be either "move" or "terminate".',
    };
  }

  const plan = getTabClosePlan(tabId);
  if ('error' in plan) return fromTabError(plan);

  if (plan.sessions.length > 0 && !action) {
    return {
      ok: false,
      error: 'session_action_required',
      detail: 'Choose whether to terminate the project sessions or move them to General.',
      sessionCount: plan.sessions.length,
    };
  }
  if (plan.activeFlowIds.length > 0 && !action) {
    return {
      ok: false,
      error: 'flow_action_required',
      detail:
        'This project has active flow runs. Move it to General to keep them running, ' +
        'or choose terminate to cancel and await them before closing.',
      flowCount: plan.flowIds.length,
      activeFlowIds: plan.activeFlowIds,
    };
  }

  if (action === 'move') {
    try {
      const result = closeTab(tabId, action);
      return 'error' in result ? fromTabError(result) : { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: 'close_failed',
        detail: error instanceof Error ? error.message : 'Could not close the project.',
      };
    }
  }

  if (action === 'terminate') {
    const flowManagedSessions = new Set(plan.activeFlowSessionIds);
    const unmanaged = plan.sessions.filter(
      (session) =>
        session.status !== 'idle' &&
        !hasManagedTerminalRuntime(session) &&
        !flowManagedSessions.has(session.id)
    );
    if (unmanaged.length > 0) {
      return {
        ok: false,
        error: 'unmanaged_live_sessions',
        detail:
          'Some live sessions do not have a managed terminal and cannot be terminated safely. ' +
          'Move them to General or stop them before closing the project.',
        failedSessionIds: unmanaged.map((session) => session.id),
        stoppedSessionIds: [],
      };
    }
  }

  let releaseFlowLocks: (() => void) | null = null;
  try {
    try {
      releaseFlowLocks = await cancelAndAwaitFlowExecutions(
        plan.flowIds,
        'Flow execution cancelled because its project was terminated'
      );
    } catch (error) {
      return {
        ok: false,
        error: 'flow_cancellation_failed',
        detail:
          'The project remains open because its active flow processes could not be stopped: ' +
          (error instanceof Error ? error.message : String(error)),
        activeFlowIds: plan.activeFlowIds,
      };
    }

    const terminations: SessionTerminationResult[] = [];
    if (action === 'terminate') {
      for (const session of plan.sessions) {
        // Terminal.app automation is serialized so window close commands cannot
        // race one another or make a later failure ambiguous.
        terminations.push(await terminateSessionRuntime(session.id, stopRuntime));
      }
    }
    const failures = terminations.filter(
      (result): result is SessionTerminationFailure => !result.ok
    );
    const stoppedSessionIds = terminations
      .filter((result) => result.ok || result.runtimeStopped)
      .map((result) => result.sessionId);

    if (failures.length > 0) {
      const partialDetail =
        stoppedSessionIds.length > 0
          ? ` ${stoppedSessionIds.length} other session ${
              stoppedSessionIds.length === 1 ? 'runtime was' : 'runtimes were'
            } stopped; all session records remain in the project.`
          : ' No session records were removed.';
      return {
        ok: false,
        error: 'session_termination_failed',
        detail:
          (failures.length === 1
            ? failures[0].detail
            : `${failures.length} sessions could not be terminated. The project was not closed.`) +
          partialDetail,
        failedSessionIds: failures.map((failure) => failure.sessionId),
        stoppedSessionIds,
      };
    }

    try {
      cleanupFlowArtifacts(plan.flowIds);
    } catch (error) {
      return {
        ok: false,
        error: 'artifact_cleanup_failed',
        detail:
          'The project remains open because its managed flow artifacts could not be removed: ' +
          (error instanceof Error ? error.message : String(error)),
        stoppedSessionIds,
      };
    }

    try {
      const result = closeTab(
        tabId,
        action,
        action === 'terminate' ? plan.sessions.map((session) => session.id) : undefined,
        plan.flowIds
      );
      if ('error' in result) {
        const failure = fromTabError(result);
        const stoppedDetail =
          stoppedSessionIds.length === 0
            ? 'No session runtimes were stopped.'
            : stoppedSessionIds.length === 1
              ? '1 session runtime was stopped and remains in the project as idle.'
              : `${stoppedSessionIds.length} session runtimes were stopped and remain in the project as idle.`;
        return {
          ...failure,
          detail: `${failure.detail} ${stoppedDetail}`,
          stoppedSessionIds,
          ...('liveSessionIds' in result
            ? { failedSessionIds: result.liveSessionIds }
            : {}),
          ...('currentSessionIds' in result
            ? { currentSessionIds: result.currentSessionIds }
            : {}),
          ...('activeFlowIds' in result
            ? { activeFlowIds: result.activeFlowIds }
            : {}),
          ...('currentFlowIds' in result
            ? { currentFlowIds: result.currentFlowIds }
            : {}),
        };
      }
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: 'close_failed',
        detail:
          'All managed runtimes were stopped and flow artifacts were cleaned, but the project ' +
          `database change failed. ${error instanceof Error ? error.message : 'The project remains open.'}`,
        stoppedSessionIds,
      };
    }
  } finally {
    releaseFlowLocks?.();
  }
}
