import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ExternalLink, GitBranch, Github, Globe, Link2, Plug } from 'lucide-react';
import type { SourceKind, SourceNode as SourceNodeData, SourceProvider } from '../../types';
import { CARD_COLORS } from '../../lib/graph/nodeLook';

export const SOURCE_COLOR = '#34d399';

export const SOURCE_KINDS: { kind: SourceKind; label: string; hint: string; placeholder: string }[] = [
  { kind: 'web', label: 'Web page', hint: 'An article, doc or any page', placeholder: 'https://example.com/article' },
  { kind: 'repo', label: 'Repository', hint: 'GitHub or Azure DevOps repo', placeholder: 'https://github.com/owner/repo' },
  { kind: 'api', label: 'API', hint: 'An API and its docs', placeholder: 'https://api.example.com/v1' },
  { kind: 'other', label: 'Other', hint: 'Anything else, link optional', placeholder: 'https://… (optional)' },
];

export const SOURCE_KIND_LABEL: Record<SourceKind, string> = { web: 'Web page', repo: 'Repository', api: 'API', other: 'Source' };
export const SOURCE_PROVIDER_LABEL: Record<NonNullable<SourceProvider>, string> = { github: 'GitHub', azure_devops: 'Azure DevOps' };

export function SourceIcon({ kind, provider, size = 16, className }: { kind: SourceKind; provider?: SourceProvider; size?: number; className?: string }) {
  if (kind === 'repo') return provider === 'github' ? <Github size={size} className={className} /> : <GitBranch size={size} className={className} />;
  if (kind === 'web') return <Globe size={size} className={className} />;
  if (kind === 'api') return <Plug size={size} className={className} />;
  return <Link2 size={size} className={className} />;
}

/** The host and path of a link, short enough for a card. */
export function shortLink(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const pathPart = decodeURIComponent(parsed.pathname).replace(/\/$/, '');
    return `${parsed.hostname.replace(/^www\./, '')}${pathPart}`;
  } catch {
    return url;
  }
}

/** Opens only http(s) links, in a new tab without access back to AI Space. */
export function openSourceLink(url: string): void {
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
}

const SIZES: Record<string, { width: number }> = {
  small: { width: 180 },
  medium: { width: 220 },
  large: { width: 280 },
};

/** An external source on the canvas: a web page, repository, API or anything with a link. */
export default function SourceNode({ data, selected }: NodeProps) {
  const source = data.source as SourceNodeData;
  const { width } = SIZES[source.card_size ?? 'medium'] ?? SIZES.medium;
  const tint = CARD_COLORS.find((color) => color.id === source.card_color)?.tint;
  const provider = source.provider ? SOURCE_PROVIDER_LABEL[source.provider] : null;
  const linked = source.links.length;
  return (
    <div
      data-source-id={source.id}
      data-source-kind={source.kind}
      data-card-size={source.card_size ?? 'medium'}
      data-card-color={source.card_color ?? 'default'}
      className={`relative rounded-xl border bg-gradient-to-br from-emerald-950 via-[#0d1f19] to-[#08130f] shadow-lg shadow-black/40 ${
        selected ? 'border-emerald-300 ring-2 ring-emerald-400/40' : 'border-emerald-400/50'
      }`}
      style={{ width }}
      title={source.notes || source.url || source.name}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
        {tint && <div className="absolute inset-0" style={{ background: tint }} />}
        <div className="absolute inset-y-0 left-0 w-1 bg-emerald-400/80" />
      </div>
      <div className="relative flex items-start gap-2 py-2 pl-3 pr-2">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-400/15 text-emerald-300">
          <SourceIcon kind={source.kind} provider={source.provider} size={15} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight text-white" data-source-name>{source.name}</p>
          <p className="mt-0.5 truncate text-[10px] text-emerald-200/70">
            {SOURCE_KIND_LABEL[source.kind]}{provider ? ` · ${provider}` : ''}
          </p>
          {source.url && <p className="mt-0.5 truncate font-mono text-[10px] text-canvas-muted" data-source-url>{shortLink(source.url)}</p>}
          <p className="mt-1 text-[10px] text-canvas-muted/80">
            {linked === 0 ? 'Not connected' : `Connected to ${linked} session${linked === 1 ? '' : 's'}`}
          </p>
        </div>
        {source.url && (
          <button
            type="button"
            className="nodrag shrink-0 rounded p-1 text-emerald-200/70 hover:bg-emerald-400/15 hover:text-emerald-100"
            title="Open link"
            aria-label={`Open ${source.name}`}
            onClick={(event) => { event.stopPropagation(); openSourceLink(source.url); }}
          >
            <ExternalLink size={13} />
          </button>
        )}
      </div>
      {/* After the content so the handles stay on top and can be dragged. */}
      <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-emerald-400 !border-2 !border-canvas-bg" />
      <Handle type="source" position={Position.Right} className="!w-3 !h-3 !bg-emerald-400 !border-2 !border-canvas-bg" />
    </div>
  );
}
