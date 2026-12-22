import { buildAgentFlowCopilotArgs } from '../../automation/agent-flows';
import { getSession, type SessionWithAgents } from './sessions';

type RunFields = Pick<
  SessionWithAgents,
  'kind' | 'name' | 'copilot_app_managed' | 'permission_mode' | 'no_ask_user' | 'allowed_dirs' | 'machine_id'
>;

export const WORKER_PERMISSION_FIX =
  "Ask the user to change your session's permission level to Automatic safety review, Workspace access, " +
  'Workspace and internet, or Full computer access (workers and forks inherit it), then create workers. ' +
  'If the user would rather enable workers one by one, create each with "allowBlocked": true and ask the ' +
  "user to raise that worker's own permission level before you start it.";

export interface WorkerReadiness {
  can_run: boolean;
  permission_mode: string;
  reason: string | null;
  fix: string | null;
}

/**
 * Why a session can never run unattended (agent flows, background message delivery), or null.
 * Uses the same policy check as starting a run, so the answer always matches what a start would do.
 */
export function unattendedRunBlocker(session: RunFields): string | null {
  try {
    buildAgentFlowCopilotArgs(session, 'unattended run check');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Whether workers and forks `owner` creates could run: they inherit its permission policy. */
export function workerReadiness(owner: SessionWithAgents): WorkerReadiness {
  const reason = unattendedRunBlocker({ ...owner, kind: 'session', copilot_app_managed: 0 });
  return {
    can_run: reason === null,
    permission_mode: owner.permission_mode,
    reason,
    fix: reason === null ? null : WORKER_PERMISSION_FIX,
  };
}

/**
 * For agent routes that would wake a node in the background: why its permission level means that
 * can never happen, or null. Documents and Copilot-app-managed sessions keep their own, more specific errors.
 */
export function nodeRunBlocker(nodeId: string): string | null {
  const node = getSession(nodeId);
  if (!node || node.kind === 'document' || node.copilot_app_managed === 1) return null;
  const reason = unattendedRunBlocker(node);
  return reason === null ? null : `"${node.name}" cannot run unattended, so it could never be woken: ${reason}`;
}
