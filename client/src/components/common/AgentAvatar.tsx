import React, { useEffect, useRef, useState } from 'react';
import {
  Bell, Bot, Brain, Bug, Calendar, ChartLine, Cloud, Coffee, Database, Eye, Flag, GitPullRequest, ImagePlus,
  ListChecks, Mail, MessageSquare, Newspaper, Package, Plane, Radar, Rocket, Search, Server, ShieldCheck, Shuffle,
  Star, Ticket, Users, Wrench, Zap, type LucideIcon,
} from 'lucide-react';

export const AVATAR_ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  bot: { icon: Bot, label: 'Robot' },
  plane: { icon: Plane, label: 'Plane' },
  'git-pull-request': { icon: GitPullRequest, label: 'Pull request' },
  users: { icon: Users, label: 'Team' },
  bell: { icon: Bell, label: 'Bell' },
  rocket: { icon: Rocket, label: 'Rocket' },
  'shield-check': { icon: ShieldCheck, label: 'Shield' },
  bug: { icon: Bug, label: 'Bug' },
  calendar: { icon: Calendar, label: 'Calendar' },
  mail: { icon: Mail, label: 'Mail' },
  'message-square': { icon: MessageSquare, label: 'Chat' },
  search: { icon: Search, label: 'Search' },
  database: { icon: Database, label: 'Database' },
  cloud: { icon: Cloud, label: 'Cloud' },
  zap: { icon: Zap, label: 'Lightning' },
  eye: { icon: Eye, label: 'Eye' },
  flag: { icon: Flag, label: 'Flag' },
  wrench: { icon: Wrench, label: 'Wrench' },
  'chart-line': { icon: ChartLine, label: 'Chart' },
  brain: { icon: Brain, label: 'Brain' },
  coffee: { icon: Coffee, label: 'Coffee' },
  star: { icon: Star, label: 'Star' },
  package: { icon: Package, label: 'Package' },
  newspaper: { icon: Newspaper, label: 'News' },
  radar: { icon: Radar, label: 'Radar' },
  'list-checks': { icon: ListChecks, label: 'Checklist' },
  ticket: { icon: Ticket, label: 'Ticket' },
  server: { icon: Server, label: 'Server' },
};

// Full class names so Tailwind keeps them.
export const AVATAR_COLORS: Record<string, { tile: string; swatch: string; label: string }> = {
  indigo: { tile: 'bg-indigo-500/20 text-indigo-300 ring-indigo-400/40', swatch: 'bg-indigo-400', label: 'Indigo' },
  sky: { tile: 'bg-sky-500/20 text-sky-300 ring-sky-400/40', swatch: 'bg-sky-400', label: 'Sky' },
  emerald: { tile: 'bg-emerald-500/20 text-emerald-300 ring-emerald-400/40', swatch: 'bg-emerald-400', label: 'Green' },
  amber: { tile: 'bg-amber-500/20 text-amber-300 ring-amber-400/40', swatch: 'bg-amber-400', label: 'Amber' },
  rose: { tile: 'bg-rose-500/20 text-rose-300 ring-rose-400/40', swatch: 'bg-rose-400', label: 'Rose' },
  violet: { tile: 'bg-violet-500/20 text-violet-300 ring-violet-400/40', swatch: 'bg-violet-400', label: 'Violet' },
  teal: { tile: 'bg-teal-500/20 text-teal-300 ring-teal-400/40', swatch: 'bg-teal-400', label: 'Teal' },
  orange: { tile: 'bg-orange-500/20 text-orange-300 ring-orange-400/40', swatch: 'bg-orange-400', label: 'Orange' },
  pink: { tile: 'bg-pink-500/20 text-pink-300 ring-pink-400/40', swatch: 'bg-pink-400', label: 'Pink' },
  slate: { tile: 'bg-slate-500/20 text-slate-300 ring-slate-400/40', swatch: 'bg-slate-400', label: 'Gray' },
};

const ICON_KEYS = Object.keys(AVATAR_ICONS);
const COLOR_KEYS = Object.keys(AVATAR_COLORS);

export type ResolvedAvatar =
  | { kind: 'image'; src: string }
  | { kind: 'icon'; icon: string; color: string; auto: boolean };

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

/** Picks the stored icon or image; agents without one get a stable icon and color from their id. */
export function resolveAvatar(avatar: string | null | undefined, seed: string): ResolvedAvatar {
  if (avatar && /^data:image\/(png|jpeg|webp|gif);base64,/.test(avatar)) return { kind: 'image', src: avatar };
  const match = /^icon:([a-z0-9-]+):([a-z]+)$/.exec(avatar ?? '');
  if (match && AVATAR_ICONS[match[1]] && AVATAR_COLORS[match[2]]) return { kind: 'icon', icon: match[1], color: match[2], auto: false };
  const h = hash(seed || 'agent');
  return { kind: 'icon', icon: ICON_KEYS[h % ICON_KEYS.length], color: COLOR_KEYS[Math.floor(h / ICON_KEYS.length) % COLOR_KEYS.length], auto: true };
}

export function iconAvatar(icon: string, color: string): string {
  return `icon:${icon}:${color}`;
}

export default function AgentAvatar({ avatar, seed, name, size = 28, className = '' }: {
  avatar: string | null | undefined; seed: string; name: string; size?: number; className?: string;
}) {
  const resolved = resolveAvatar(avatar, seed);
  const box = { width: size, height: size };
  if (resolved.kind === 'image') {
    return <img src={resolved.src} alt="" title={name} style={box} draggable={false}
      className={`shrink-0 rounded-lg object-cover ring-1 ring-canvas-border ${className}`} data-agent-avatar="image" />;
  }
  const Icon = AVATAR_ICONS[resolved.icon].icon;
  return (
    <span style={box} title={name} aria-hidden="true" data-agent-avatar={resolved.icon}
      className={`flex shrink-0 items-center justify-center rounded-lg ring-1 ${AVATAR_COLORS[resolved.color].tile} ${className}`}>
      <Icon size={Math.round(size * 0.55)} />
    </span>
  );
}

const AVATAR_PIXELS = 96;
const MAX_IMAGE_CHARS = 58_000;

/** Crops an uploaded picture to a small square so it is cheap to store and show. */
export async function shrinkImage(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Pick a PNG, JPEG, WebP or GIF image.');
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('That image could not be opened.'));
      img.src = url;
    });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_PIXELS;
    canvas.height = AVATAR_PIXELS;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Your browser cannot resize images.');
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, AVATAR_PIXELS, AVATAR_PIXELS);
    let data = canvas.toDataURL('image/png');
    if (data.length > MAX_IMAGE_CHARS) data = canvas.toDataURL('image/jpeg', 0.85);
    if (data.length > MAX_IMAGE_CHARS) throw new Error('That image is too detailed. Try a simpler one.');
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Button that shows the current picture and opens a small picker: icons, colors, upload, automatic. */
export function AvatarPicker({ value, seed, name, onChange }: {
  value: string | null; seed: string; name: string; onChange: (avatar: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const resolved = resolveAvatar(value, seed);
  const color = resolved.kind === 'icon' ? resolved.color : 'indigo';
  const icon = resolved.kind === 'icon' ? resolved.icon : 'bot';

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); };
  }, [open]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try { onChange(await shrinkImage(file)); setOpen(false); }
    catch (err) { setError((err as Error).message); }
  };

  return (
    <div ref={rootRef} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-label="Change agent picture" aria-expanded={open}
        className="rounded-xl p-0.5 ring-1 ring-transparent hover:ring-canvas-accent">
        <AgentAvatar avatar={value} seed={seed} name={name || 'Agent'} size={44} />
      </button>
      {open && (
        <div role="dialog" aria-label="Agent picture"
          className="absolute left-0 top-full z-20 mt-2 w-80 rounded-xl border border-canvas-border bg-canvas-surface p-3 shadow-2xl">
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">Icon</div>
          <div className="grid grid-cols-7 gap-1">
            {ICON_KEYS.map((key) => {
              const Icon = AVATAR_ICONS[key].icon;
              const selected = resolved.kind === 'icon' && !resolved.auto && resolved.icon === key;
              return (
                <button key={key} type="button" title={AVATAR_ICONS[key].label} aria-label={`Icon ${AVATAR_ICONS[key].label}`} aria-pressed={selected}
                  onClick={() => onChange(iconAvatar(key, color))}
                  className={`flex h-8 w-8 items-center justify-center rounded-md ${selected ? `ring-2 ring-canvas-accent ${AVATAR_COLORS[color].tile}` : 'text-canvas-muted hover:bg-canvas-bg hover:text-canvas-text'}`}>
                  <Icon size={16} />
                </button>
              );
            })}
          </div>
          <div className="mb-1.5 mt-3 text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">Color</div>
          <div className="flex flex-wrap gap-1.5">
            {COLOR_KEYS.map((key) => (
              <button key={key} type="button" title={AVATAR_COLORS[key].label} aria-label={`Color ${AVATAR_COLORS[key].label}`}
                aria-pressed={resolved.kind === 'icon' && !resolved.auto && color === key}
                onClick={() => onChange(iconAvatar(icon, key))}
                className={`h-6 w-6 rounded-full ${AVATAR_COLORS[key].swatch} ${resolved.kind === 'icon' && color === key ? 'ring-2 ring-white/80 ring-offset-2 ring-offset-canvas-surface' : ''}`} />
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2 border-t border-canvas-border pt-3">
            <button type="button" onClick={() => fileRef.current?.click()}
              className="flex items-center gap-1.5 rounded-md border border-canvas-border px-2 py-1 text-xs text-canvas-text hover:border-canvas-accent">
              <ImagePlus size={13} /> Upload image
            </button>
            <button type="button" onClick={() => { onChange(null); setOpen(false); }}
              className="flex items-center gap-1.5 rounded-md border border-canvas-border px-2 py-1 text-xs text-canvas-text hover:border-canvas-accent">
              <Shuffle size={13} /> Automatic
            </button>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden"
              aria-label="Upload agent image" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
          {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
        </div>
      )}
    </div>
  );
}
