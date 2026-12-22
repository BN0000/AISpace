import React from 'react';
import { Lexer, type Token, type Tokens } from 'marked';

/*
 * Markdown is parsed with marked and rendered as React elements, never as an HTML string,
 * so raw HTML in a document shows as text and cannot run.
 */

/** A part of the document you can comment on, by 1-based source lines. */
export interface ReviewUnit { start: number; end: number }

export type ReviewBlock =
  | { kind: 'block'; token: Token; unit: ReviewUnit }
  | { kind: 'list'; token: Tokens.List; unit: ReviewUnit; items: ReviewListItem[] }
  | { kind: 'table'; token: Tokens.Table; unit: ReviewUnit; rows: number[] }
  | { kind: 'code'; token: Tokens.Code; unit: ReviewUnit; lines: ReviewUnit[] };

export interface ReviewListItem {
  token: Tokens.ListItem;
  unit: ReviewUnit;
  /** False when the item holds only a nested list that starts on the same line (`- - a`). */
  commentable: boolean;
  lists: Array<{ token: Tokens.List; items: ReviewListItem[] }>;
}

export function lexMarkdown(content: string): Token[] {
  try {
    return Lexer.lex(content.replace(/\r\n?/g, '\n'), { gfm: true });
  } catch {
    return [{ type: 'paragraph', raw: content, text: content, tokens: [{ type: 'text', raw: content, text: content }] } as Token];
  }
}

const newlines = (text: string, end = text.length) => {
  let count = 0;
  for (let index = 0; index < end; index += 1) if (text.charCodeAt(index) === 10) count += 1;
  return count;
};
const lineSpan = (raw: string) => newlines(raw.replace(/\n+$/, ''));

/** Finds where a token's raw text starts; falls back to its first line, then to the search start. */
function locate(text: string, raw: string, from: number): number {
  const exact = text.indexOf(raw, from);
  if (exact >= 0) return exact;
  const first = raw.split('\n')[0].trim();
  const loose = first ? text.indexOf(first, from) : -1;
  return loose >= 0 ? loose : from;
}

function listItems(list: Tokens.List, raw: string, startLine: number): ReviewListItem[] {
  let cursor = 0;
  return list.items.map((item) => {
    const at = locate(raw, item.raw, cursor);
    cursor = at + item.raw.length;
    const start = startLine + newlines(raw, at);
    // An item's tokens rebuild its de-indented text line for line, so nested lists are placed by counting lines.
    let line = start + (/^ {0,3}([-+*]|\d{1,9}[.)])[ \t]*\n/.test(item.raw) ? 1 : 0);
    const lists: ReviewListItem['lists'] = [];
    for (const child of item.tokens) {
      if (child.type === 'list') lists.push({ token: child as Tokens.List, items: listItems(child as Tokens.List, child.raw, line) });
      line += newlines(child.raw);
    }
    const commentable = item.tokens.some((child) => child.type !== 'list') || lists[0]?.items[0]?.unit.start !== start;
    return { token: item, unit: { start, end: start + lineSpan(item.raw) }, commentable, lists };
  });
}

/** Splits Markdown into rendered blocks that remember which source lines they came from. */
export function parseReviewBlocks(content: string): ReviewBlock[] {
  const source = content.replace(/\r\n?/g, '\n');
  const blocks: ReviewBlock[] = [];
  let cursor = 0;
  for (const token of lexMarkdown(source)) {
    const at = locate(source, token.raw, cursor);
    cursor = at + token.raw.length;
    if (token.type === 'space' || token.type === 'def') continue;
    const start = newlines(source, at) + 1;
    const unit = { start, end: start + lineSpan(token.raw) };
    if (token.type === 'list') {
      blocks.push({ kind: 'list', token: token as Tokens.List, unit, items: listItems(token as Tokens.List, token.raw, start) });
    } else if (token.type === 'table') {
      const table = token as Tokens.Table;
      blocks.push({ kind: 'table', token: table, unit, rows: [start, ...table.rows.map((_, index) => start + 2 + index)] });
    } else if (token.type === 'code') {
      const code = token as Tokens.Code;
      const fenced = /^ {0,3}(```|~~~)/.test(code.raw);
      const first = fenced ? start + 1 : start;
      const count = code.text ? code.text.split('\n').length : 0;
      const lines = Array.from({ length: count }, (_, index) => ({
        start: index === 0 ? start : first + index,
        end: index === count - 1 ? unit.end : first + index,
      }));
      blocks.push({ kind: 'code', token: code, unit, lines: lines.length ? lines : [unit] });
    } else {
      blocks.push({ kind: 'block', token, unit });
    }
  }
  return blocks;
}

/** Every commentable unit in source order: blocks, list items at any depth, and code lines. */
export function reviewUnits(blocks: ReviewBlock[]): ReviewUnit[] {
  const units: ReviewUnit[] = [];
  const addItems = (items: ReviewListItem[]) => items.forEach((item) => {
    if (item.commentable) units.push(item.unit);
    item.lists.forEach((list) => addItems(list.items));
  });
  for (const block of blocks) {
    if (block.kind === 'list') addItems(block.items);
    else if (block.kind === 'code') units.push(...block.lines);
    else units.push(block.unit);
  }
  return units.sort((a, b) => a.start - b.start);
}

/** The unit a comment on this line belongs to: the closest unit that starts at or before it. */
export function unitForLine(units: ReviewUnit[], line: number): ReviewUnit | undefined {
  let found: ReviewUnit | undefined;
  for (const unit of units) {
    if (unit.start > line) break;
    found = unit;
  }
  return found ?? units[0];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }
  return ENTITIES[name.toLowerCase()] ?? match;
});

/** Only web and mail links are clickable; anything else (javascript:, data:, relative) stays text. */
export function safeHref(href: string | null | undefined): string | null {
  const value = (href ?? '').trim();
  return /^(https?:\/\/|mailto:)/i.test(value) ? value : null;
}

export function Inline({ tokens }: { tokens?: Token[] }) {
  return <>{(tokens ?? []).map((token, index) => <React.Fragment key={index}>{inline(token)}</React.Fragment>)}</>;
}

function inline(token: Token): React.ReactNode {
  switch (token.type) {
    case 'text': return token.tokens?.length ? <Inline tokens={token.tokens} /> : decode(token.text);
    case 'escape': return token.text;
    case 'strong': return <strong className="font-semibold text-canvas-text"><Inline tokens={token.tokens} /></strong>;
    case 'em': return <em><Inline tokens={token.tokens} /></em>;
    case 'del': return <del className="text-canvas-muted"><Inline tokens={token.tokens} /></del>;
    case 'codespan': return <code className="px-1 py-0.5 rounded bg-canvas-border/60 font-mono text-[0.9em]">{token.text}</code>;
    case 'br': return <br />;
    case 'checkbox': return <input type="checkbox" checked={!!token.checked} readOnly disabled className="mr-1.5 align-middle" />;
    case 'html': return <span className="font-mono text-[0.9em] text-canvas-muted">{token.text}</span>;
    case 'link': {
      const href = safeHref(token.href);
      return href
        ? <a href={href} target="_blank" rel="noopener noreferrer" title={token.title || href}
          className="text-sky-300 underline underline-offset-2 hover:text-sky-200"><Inline tokens={token.tokens} /></a>
        : <span className="underline decoration-dotted underline-offset-2"><Inline tokens={token.tokens} /></span>;
    }
    case 'image': {
      // Remote images are never fetched automatically: a URL could carry data out of the page.
      const href = safeHref(token.href);
      const label = `[image${token.text ? `: ${token.text}` : ''}]`;
      return href
        ? <a href={href} target="_blank" rel="noopener noreferrer" title={href} className="text-canvas-muted underline decoration-dotted">{label}</a>
        : <span className="text-canvas-muted">{label}</span>;
    }
    default: return 'text' in token && typeof token.text === 'string' ? token.text : token.raw;
  }
}

const HEADINGS = [
  'text-2xl font-semibold pb-2 border-b border-canvas-border',
  'text-xl font-semibold pb-1 border-b border-canvas-border',
  'text-lg font-semibold',
  'text-base font-semibold',
  'text-sm font-semibold',
  'text-sm font-semibold text-canvas-muted',
];
const COMPACT_HEADINGS = ['text-base font-semibold', 'text-sm font-semibold', 'text-sm font-semibold', 'font-semibold', 'font-semibold', 'font-semibold text-canvas-muted'];

export const listClass = (ordered: boolean) => `${ordered ? 'list-decimal' : 'list-disc'} pl-6 space-y-1 marker:text-canvas-muted`;
export const tableClass = 'border-collapse text-[0.95em]';
export const cellClass = 'border border-canvas-border px-3 py-1.5 align-top';
export const codeBoxClass = 'rounded-md border border-canvas-border bg-canvas-surface font-mono text-xs leading-5 overflow-x-auto';

export function Block({ token, compact = false }: { token: Token; compact?: boolean }): React.ReactElement | null {
  switch (token.type) {
    case 'space': case 'def': return null;
    case 'heading': {
      const Tag = `h${Math.min(6, Math.max(1, token.depth))}` as 'h1';
      return <Tag className={(compact ? COMPACT_HEADINGS : HEADINGS)[token.depth - 1] ?? 'font-semibold'}><Inline tokens={token.tokens} /></Tag>;
    }
    case 'paragraph': return <p className="break-words"><Inline tokens={token.tokens} /></p>;
    case 'text': return <p className="break-words">{token.tokens?.length ? <Inline tokens={token.tokens} /> : decode(token.text)}</p>;
    case 'blockquote': return <blockquote className="border-l-4 border-canvas-border pl-4 text-canvas-muted space-y-2"><Blocks tokens={token.tokens ?? []} compact={compact} /></blockquote>;
    case 'hr': return <hr className="border-canvas-border" />;
    case 'code': return <pre className={`${codeBoxClass} p-3`}><code>{token.text}</code></pre>;
    case 'html': return <pre className="font-mono text-xs whitespace-pre-wrap break-words text-canvas-muted">{token.text}</pre>;
    case 'list': {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => <li key={index} className={item.task ? 'list-none -ml-5' : ''}>
        <Blocks tokens={item.tokens} compact={compact} tight={!item.loose} />
      </li>);
      return list.ordered
        ? <ol start={typeof list.start === 'number' && list.start !== 1 ? list.start : undefined} className={listClass(true)}>{items}</ol>
        : <ul className={listClass(false)}>{items}</ul>;
    }
    case 'table': {
      const table = token as Tokens.Table;
      return <div className="overflow-x-auto"><table className={tableClass}>
        <thead><tr>{table.header.map((cell, index) => <th key={index} style={{ textAlign: cell.align ?? undefined }}
          className={`${cellClass} bg-canvas-surface font-semibold`}><Inline tokens={cell.tokens} /></th>)}</tr></thead>
        <tbody>{table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, index) => <td key={index}
          style={{ textAlign: cell.align ?? undefined }} className={cellClass}><Inline tokens={cell.tokens} /></td>)}</tr>)}</tbody>
      </table></div>;
    }
    default: return <p className="whitespace-pre-wrap">{token.raw}</p>;
  }
}

/** Renders block tokens; in tight list items, text runs inline rather than as separate paragraphs. */
export function Blocks({ tokens, compact = false, tight = false }: { tokens: Token[]; compact?: boolean; tight?: boolean }) {
  return <>{tokens.map((token, index) => token.type === 'checkbox' || (tight && token.type === 'text')
    ? <React.Fragment key={index}>{inline(token)}</React.Fragment>
    : <Block key={index} token={token} compact={compact} />)}</>;
}

/** Read-only formatted Markdown. */
export function MarkdownContent({ content, compact = false, className = '' }: { content: string; compact?: boolean; className?: string }) {
  return <div className={`${compact ? 'space-y-2 leading-5' : 'space-y-4 text-sm leading-7'} break-words ${className}`}>
    <Blocks tokens={lexMarkdown(content)} compact={compact} />
  </div>;
}
