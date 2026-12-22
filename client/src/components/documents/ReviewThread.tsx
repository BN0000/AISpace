import React from 'react';
import { Bot, User } from 'lucide-react';
import { MarkdownContent } from './MarkdownView';
import type { ReviewComment } from '../../types';

const AUTHORS = {
  user: {
    name: 'You', Icon: User, avatar: 'bg-sky-500 text-white',
    bubble: 'border-sky-400/30 bg-sky-500/10', label: 'text-sky-300',
  },
  assistant: {
    name: 'AI', Icon: Bot, avatar: 'bg-violet-500 text-white',
    bubble: 'border-violet-400/30 bg-violet-500/10', label: 'text-violet-300',
  },
} as const;

/** One message in a comment thread, with an avatar so you can tell at a glance who wrote it. */
export function ThreadMessage({ role, text, meta, markdown = false }: {
  role: 'user' | 'assistant';
  text: string;
  meta?: string | null;
  markdown?: boolean;
}) {
  const author = AUTHORS[role];
  return <div className="flex gap-2 items-start" data-review-author={role}>
    <span aria-hidden="true" className={`mt-0.5 w-6 h-6 shrink-0 rounded-full flex items-center justify-center ${author.avatar}`}>
      <author.Icon size={13} />
    </span>
    <div className={`flex-1 min-w-0 rounded-lg border px-3 py-2 ${author.bubble}`}>
      <p className={`text-[10px] mb-1 font-semibold ${author.label}`}>
        <span>{author.name}</span>{meta && <span className="font-normal text-canvas-muted"> · {meta}</span>}
      </p>
      {markdown
        ? <MarkdownContent content={text} compact />
        : <p className="whitespace-pre-wrap break-words">{text}</p>}
    </div>
  </div>;
}

export function timeLabel(value: string): string | null {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : null;
}

export interface ThreadActions {
  onEdit: (comment: ReviewComment) => void;
  onDelete: (id: string) => void;
  onReply?: (comment: ReviewComment) => void;
  onResolve?: (comment: ReviewComment) => void;
}

/** A comment and its replies, with Reply, Resolve, Edit, and Delete while the revision is editable. */
export function ReviewThread({
  comment, editable, actions, markdown = false, context, className = '',
}: {
  comment: ReviewComment;
  editable: boolean;
  actions: ThreadActions;
  markdown?: boolean;
  /** A short quote of the commented source line, shown when the source is not visible. */
  context?: string;
  className?: string;
}) {
  const { onEdit, onDelete, onReply, onResolve } = actions;
  return <div data-review-thread={comment.id}
    className={`p-3 border rounded-md font-sans text-xs space-y-2 ${comment.resolved ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-canvas-border bg-canvas-surface/60'} ${className}`}>
    <p className="text-[10px] text-canvas-muted flex gap-2">
      <span className="truncate flex-1" title={context}>Discussion on line {comment.line}{context ? ` · ${context}` : ''}</span>
      <span className={comment.resolved ? 'text-emerald-300' : 'text-canvas-muted'}>{comment.resolved ? 'Resolved' : 'Open'}</span>
    </p>
    <ThreadMessage role="user" text={comment.text} markdown={markdown} />
    {(comment.replies ?? []).map((reply) => (
      <ThreadMessage key={reply.id} role={reply.role} text={reply.text} markdown={markdown}
        meta={[reply.role === 'assistant' ? reply.model : null, timeLabel(reply.created_at)].filter(Boolean).join(' · ') || null} />
    ))}
    {editable && <div className="flex gap-3 pl-8 text-[10px] text-canvas-muted">
      {onReply && <button type="button" onClick={() => onReply(comment)} className="text-sky-300">Reply</button>}
      {onResolve && <button type="button" onClick={() => onResolve(comment)}>{comment.resolved ? 'Reopen' : 'Resolve'}</button>}
      {!comment.replies?.length && <button type="button" onClick={() => onEdit(comment)}>Edit</button>}
      <button type="button" onClick={() => onDelete(comment.id)}>Delete</button>
    </div>}
  </div>;
}
