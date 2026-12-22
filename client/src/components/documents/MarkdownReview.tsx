import React, { useMemo, useRef, useState } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import {
  Block, Blocks, Inline, cellClass, codeBoxClass, listClass, parseReviewBlocks, reviewUnits, tableClass, unitForLine,
  type ReviewBlock, type ReviewListItem, type ReviewUnit,
} from './MarkdownView';
import { ReviewThread, type ThreadActions } from './ReviewThread';
import type { ReviewComment, ReviewRound } from '../../types';
import { markdownWidthClass } from './MarkdownWidth';

export interface ComposerAnchor { line: number; id?: string; replyTo?: string }

interface Context {
  editable: boolean;
  threads: Map<number, ReviewComment[]>;
  composerAt: number | null;
  composer: React.ReactNode;
  actions: ThreadActions;
  sourceLines: string[];
  onComment: (line: number) => void;
}

function CommentButton({ line, onComment, className = '' }: { line: number; onComment: (line: number) => void; className?: string }) {
  return <button type="button" onClick={() => onComment(line)} onMouseDown={(event) => event.preventDefault()}
    aria-label={`Add comment on line ${line}`} title={`Comment (line ${line})`}
    className={`p-1 rounded text-canvas-accent hover:bg-canvas-accent/20 opacity-0 focus:opacity-100 ${className}`}>
    <MessageSquarePlus size={15} />
  </button>;
}

/** Threads and the open comment form that belong under one unit. */
function Discussion({ unit, ctx }: { unit: ReviewUnit; ctx: Context }) {
  const threads = ctx.threads.get(unit.start) ?? [];
  const composer = ctx.composerAt === unit.start ? ctx.composer : null;
  if (!threads.length && !composer) return null;
  return <div className="my-3 space-y-3 font-sans text-xs whitespace-normal not-italic text-canvas-text" data-review-discussion={unit.start}>
    {threads.map((comment) => <ReviewThread key={comment.id} comment={comment} editable={ctx.editable} actions={ctx.actions}
      markdown context={ctx.sourceLines[comment.line - 1]?.trim().slice(0, 100)} />)}
    {composer}
  </div>;
}

/** A commentable piece of the rendered document; its comment button sits in the right margin. */
function Unit({ unit, ctx, children, variant = 'block' }: {
  unit: ReviewUnit; ctx: Context; children: React.ReactNode; variant?: 'block' | 'code' | 'table';
}) {
  const open = (ctx.threads.get(unit.start) ?? []).some((comment) => !comment.resolved);
  const shape = variant === 'code' ? 'px-2' : '-mx-2 px-2 rounded';
  const hover = variant === 'table' ? '' : 'hover:bg-canvas-border/20';
  return <div data-md-line={unit.start}
    className={`group/md relative ${shape} ${open ? 'bg-amber-400/5 shadow-[inset_3px_0_0_rgba(251,191,36,0.5)]' : hover}`}>
    {children}
    {ctx.editable && variant !== 'table' && <CommentButton line={unit.start} onComment={ctx.onComment}
      className={`absolute top-0 group-hover/md:opacity-100 ${variant === 'code' ? 'right-1 bg-canvas-surface' : '-right-9'}`} />}
    <Discussion unit={unit} ctx={ctx} />
  </div>;
}

function ListView({ token, items, ctx }: { token: { ordered: boolean; start: number | '' }; items: ReviewListItem[]; ctx: Context }) {
  const children = items.map((item, index) => {
    const own = item.token.tokens.filter((child) => child.type !== 'list');
    return <li key={index} className={item.token.task ? 'list-none -ml-5' : ''}>
      {item.commentable && <Unit unit={item.unit} ctx={ctx}><Blocks tokens={own} tight={!item.token.loose} /></Unit>}
      {item.lists.map((nested, nestedIndex) => <ListView key={nestedIndex} token={nested.token} items={nested.items} ctx={ctx} />)}
    </li>;
  });
  return token.ordered
    ? <ol start={typeof token.start === 'number' && token.start !== 1 ? token.start : undefined} className={listClass(true)}>{children}</ol>
    : <ul className={listClass(false)}>{children}</ul>;
}

function BlockView({ block, ctx }: { block: ReviewBlock; ctx: Context }) {
  if (block.kind === 'list') return <ListView token={block.token} items={block.items} ctx={ctx} />;
  if (block.kind === 'code') {
    const lines = block.token.text ? block.token.text.split('\n') : [''];
    return <div className={`${codeBoxClass} py-2`} data-md-code={block.unit.start}>
      {block.token.lang && <p className="px-3 pb-1 text-[10px] text-canvas-muted font-sans">{block.token.lang}</p>}
      {block.lines.map((unit, index) => <Unit key={unit.start} unit={unit} ctx={ctx} variant="code">
        <div className="whitespace-pre px-1 min-h-5">{lines[index] || ' '}</div>
      </Unit>)}
    </div>;
  }
  if (block.kind === 'table') {
    const { header, rows } = block.token;
    const button = (line: number) => <td className="w-8 border-0 align-middle">
      {ctx.editable && <CommentButton line={line} onComment={ctx.onComment} className="group-hover/row:opacity-100" />}
    </td>;
    return <Unit unit={block.unit} ctx={ctx} variant="table">
      <div className="overflow-x-auto"><table className={tableClass}>
        <thead><tr className="group/row" data-md-line={block.rows[0]}>{header.map((cell, index) => <th key={index} style={{ textAlign: cell.align ?? undefined }}
          className={`${cellClass} bg-canvas-surface font-semibold`}><Inline tokens={cell.tokens} /></th>)}{button(block.rows[0])}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} data-md-line={block.rows[rowIndex + 1]} className="group/row hover:bg-canvas-border/20">
          {row.map((cell, index) => <td key={index} style={{ textAlign: cell.align ?? undefined }} className={cellClass}><Inline tokens={cell.tokens} /></td>)}
          {button(block.rows[rowIndex + 1])}
        </tr>)}</tbody>
      </table></div>
    </Unit>;
  }
  return <Unit unit={block.unit} ctx={ctx}><Block token={block.token} /></Unit>;
}

/**
 * The review text as formatted Markdown. Every paragraph, heading, list item, table row, and code line
 * can be commented on; comments stay anchored to source line numbers so AI and the Source view agree.
 */
export function MarkdownReview({
  round, comments, editable, onComment, onEdit, onDelete, onReply, onResolve, composer = null, composerNode = null, wide = false,
}: {
  round: Pick<ReviewRound, 'content'>;
  /** Fill the available width instead of a narrow reading column. */
  wide?: boolean;
  comments: ReviewComment[];
  editable: boolean;
  onComment: (line: number, quote?: string) => void;
  composer?: ComposerAnchor | null;
  composerNode?: React.ReactNode;
} & ThreadActions) {
  const blocks = useMemo(() => parseReviewBlocks(round.content), [round.content]);
  const units = useMemo(() => reviewUnits(blocks), [blocks]);
  const sourceLines = useMemo(() => round.content.replace(/\r\n?/g, '\n').split('\n'), [round.content]);
  const container = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ line: number; quote: string; top: number; left: number } | null>(null);

  const threads = new Map<number, ReviewComment[]>();
  for (const comment of comments) {
    const unit = unitForLine(units, comment.line);
    if (unit) threads.set(unit.start, [...(threads.get(unit.start) ?? []), comment]);
  }
  const anchor = composer?.replyTo ?? composer?.id;
  const composerLine = composer ? comments.find((comment) => comment.id === anchor)?.line ?? composer.line : null;
  const ctx: Context = {
    editable, threads, actions: { onEdit, onDelete, onReply, onResolve }, sourceLines,
    composerAt: composerLine === null ? null : unitForLine(units, composerLine)?.start ?? null,
    composer: composerNode,
    onComment: (line) => onComment(line),
  };

  /** Selecting text shows a "Comment" button that quotes the selection in a new comment. */
  const pickSelection = () => {
    if (!editable) return;
    const selection = window.getSelection();
    const root = container.current;
    const quote = selection && !selection.isCollapsed ? selection.toString().trim() : '';
    const node = selection?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    const unit = element?.closest<HTMLElement>('[data-md-line]');
    const inDiscussion = element?.closest('[data-review-discussion], [data-review-composer], textarea, input');
    if (!quote || !root || !unit || !root.contains(unit) || inDiscussion) { setTip(null); return; }
    const rect = selection!.getRangeAt(0).getBoundingClientRect();
    const box = root.getBoundingClientRect();
    setTip({
      line: Number(unit.dataset.mdLine), quote: quote.slice(0, 1000),
      top: rect.bottom - box.top + 6, left: Math.max(0, Math.min(rect.left - box.left, box.width - 140)),
    });
  };

  if (!blocks.length) {
    return <div className={`${markdownWidthClass(wide)} mx-auto px-10 py-6 text-sm text-canvas-muted`} aria-label="Formatted answer with comments">
      This revision is empty.
      {composerNode && <div className="mt-4 font-sans text-xs">{composerNode}</div>}
    </div>;
  }
  return <div ref={container} onMouseUp={() => setTimeout(pickSelection, 0)}
    onKeyUp={(event) => { if (event.shiftKey) pickSelection(); }}
    className={`relative ${markdownWidthClass(wide)} mx-auto pl-8 pr-12 py-4 text-sm leading-7 text-canvas-text space-y-4 break-words`}
    aria-label="Formatted answer with comments">
    {blocks.map((block) => <BlockView key={`${block.kind}-${block.unit.start}`} block={block} ctx={ctx} />)}
    {tip && <button type="button" onMouseDown={(event) => event.preventDefault()}
      onClick={() => { onComment(tip.line, tip.quote); setTip(null); window.getSelection()?.removeAllRanges(); }}
      style={{ top: tip.top, left: tip.left }}
      className="absolute z-10 inline-flex items-center gap-1.5 rounded-md border border-sky-400/50 bg-canvas-surface px-2.5 py-1 text-xs text-sky-200 shadow-lg hover:bg-sky-500/20">
      <MessageSquarePlus size={13} /> Comment on selection
    </button>}
  </div>;
}
