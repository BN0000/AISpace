import type { PermissionMode } from '../../types';

export type TodoAction = 'remind' | 'prompt' | 'follow_up';
export type TodoStatus = 'open' | 'in_progress' | 'done';
export type TodoOutcome = 'firing' | 'reminded' | 'opened' | 'queued' | 'failed';

export interface Todo {
  id: string;
  title: string;
  notes: string;
  action: TodoAction;
  prompt: string | null;
  dueAt: string | null;
  tabId: string | null;
  sessionId: string | null;
  machineId: string | null;
  permissionMode: PermissionMode | null;
  status: TodoStatus;
  done: boolean;
  doneAt: string | null;
  firedAt: string | null;
  outcome: TodoOutcome | null;
  outcomeDetail: string | null;
  resultSessionId: string | null;
  createdBySessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TodoDraft {
  title: string;
  notes: string;
  action: TodoAction;
  prompt: string;
  dueAt: string | null;
  tabId: string | null;
  sessionId: string | null;
  machineId: string | null;
  permissionMode: PermissionMode;
}

export interface TodoNotice {
  todoId: string;
  title: string;
  message: string;
  outcome: Exclude<TodoOutcome, 'firing'>;
  sessionId: string | null;
}

export const ACTION_LABELS: Record<TodoAction, string> = {
  remind: 'Just remind me',
  prompt: 'Start a session with a prompt',
  follow_up: 'Follow up in a session',
};

export function emptyTodoDraft(tabId: string | null, sessionId: string | null = null): TodoDraft {
  return {
    title: '', notes: '', action: 'remind', prompt: '', dueAt: null, tabId, sessionId, machineId: null,
    permissionMode: 'workspace_tools',
  };
}

export function draftFromTodo(todo: Todo): TodoDraft {
  return {
    title: todo.title,
    notes: todo.notes,
    action: todo.action,
    prompt: todo.prompt ?? '',
    dueAt: todo.dueAt,
    tabId: todo.tabId,
    sessionId: todo.sessionId,
    machineId: todo.machineId,
    permissionMode: todo.permissionMode ?? 'workspace_tools',
  };
}

/** Request body for a draft; fields that do not apply to its action are cleared. */
export function todoPayload(draft: TodoDraft) {
  return {
    title: draft.title.trim(),
    notes: draft.notes.trim(),
    action: draft.action,
    prompt: draft.action === 'remind' ? null : draft.prompt.trim(),
    dueAt: draft.dueAt,
    tabId: draft.action === 'prompt' ? draft.tabId : null,
    sessionId: draft.action === 'follow_up' ? draft.sessionId : null,
    machineId: draft.action === 'prompt' ? draft.machineId : null,
    permissionMode: draft.action === 'prompt' ? draft.permissionMode : null,
  };
}

/** Why a draft cannot be saved yet, or null. */
export function draftProblem(draft: TodoDraft): string | null {
  if (!draft.title.trim() && !(draft.action !== 'remind' && draft.prompt.trim())) return 'Write what needs doing.';
  if (draft.action !== 'remind' && !draft.prompt.trim()) {
    return draft.action === 'prompt' ? 'Write the prompt the session starts with.' : 'Write what the session should do.';
  }
  if (draft.action === 'prompt' && !draft.tabId) return 'Choose the project tab.';
  if (draft.action === 'follow_up' && !draft.sessionId) return 'Choose the session.';
  if (draft.action === 'prompt' && draft.machineId && draft.permissionMode === 'ask') {
    return 'A session on another computer needs a permission level other than "Confirm sensitive actions".';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

export interface TimePreset { id: string; label: string; at: Date }

function at(base: Date, days: number, hour: number, minute = 0): Date {
  const date = new Date(base);
  date.setDate(date.getDate() + days);
  date.setHours(hour, minute, 0, 0);
  return date;
}

/** Quick picks for "when"; "This evening" only while the evening is still ahead. */
export function timePresets(now = new Date()): TimePreset[] {
  const presets: TimePreset[] = [{ id: 'hour', label: 'In 1 hour', at: new Date(now.getTime() + 60 * 60_000) }];
  if (now.getHours() < 17) presets.push({ id: 'evening', label: 'This evening', at: at(now, 0, 18) });
  presets.push({ id: 'tomorrow', label: 'Tomorrow 9:00', at: at(now, 1, 9) });
  const daysToMonday = ((8 - now.getDay()) % 7) || 7;
  presets.push({ id: 'monday', label: 'Next Monday 9:00', at: at(now, daysToMonday, 9) });
  return presets;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Value for an <input type="datetime-local"> in local time. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "Today 18:00", "Tomorrow 9:00", "Yesterday 9:00", "Mon 8 Dec 9:00". */
export function whenLabel(iso: string | null, now = new Date()): string {
  if (!iso) return 'Anytime';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = `${date.getHours()}:${pad(date.getMinutes())}`;
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  const day = date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${day} ${time}`;
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

export interface TodoGroups {
  /** You started on it and it is not done yet. */
  inProgress: Todo[];
  /** Its time came (or you ran it) and it is not ticked off yet. */
  needsYou: Todo[];
  upcoming: Todo[];
  anytime: Todo[];
  done: Todo[];
}

export function groupTodos(todos: readonly Todo[]): TodoGroups {
  const groups: TodoGroups = { inProgress: [], needsYou: [], upcoming: [], anytime: [], done: [] };
  for (const todo of todos) {
    if (todo.done) groups.done.push(todo);
    else if (todo.status === 'in_progress') groups.inProgress.push(todo);
    else if (todo.firedAt) groups.needsYou.push(todo);
    else if (todo.dueAt) groups.upcoming.push(todo);
    else groups.anytime.push(todo);
  }
  const byDue = (a: Todo, b: Todo) => (a.dueAt ?? '').localeCompare(b.dueAt ?? '');
  groups.inProgress.sort((a, b) => (a.dueAt ?? '\uffff').localeCompare(b.dueAt ?? '\uffff') || a.createdAt.localeCompare(b.createdAt));
  groups.needsYou.sort((a, b) => (b.firedAt ?? '').localeCompare(a.firedAt ?? ''));
  groups.upcoming.sort(byDue);
  groups.anytime.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  groups.done.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  return groups;
}

/** To-dos that happened and wait for you; one you are already working on does not. */
export function needsYouCount(todos: readonly Todo[]): number {
  return todos.filter((todo) => !todo.done && todo.status !== 'in_progress' && !!todo.firedAt).length;
}

/** Badge count: every to-do that is not done yet. */
export function openTodoCount(todos: readonly Todo[]): number {
  return todos.filter((todo) => !todo.done).length;
}

/** Badge colour level: more than 10 open is red, more than 5 is amber. */
export function todoBadgeLevel(openCount: number): 'normal' | 'warning' | 'critical' {
  if (openCount > 10) return 'critical';
  if (openCount > 5) return 'warning';
  return 'normal';
}

export function outcomeLabel(todo: Todo): string {
  switch (todo.outcome) {
    case 'firing': return 'Starting…';
    case 'reminded': return 'Reminder';
    case 'opened': return todo.action === 'prompt' ? 'Started a new session' : 'Opened the session with your follow-up';
    case 'queued': return `Sent to the session as a message. ${todo.outcomeDetail ?? ''}`.trim();
    case 'failed': return `Could not start: ${todo.outcomeDetail ?? 'unknown error'}`;
    default: return '';
  }
}
