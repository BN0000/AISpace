/**
 * The quiet, living star sky behind the 2D map: small stars in true colors on
 * two depth layers that drift a little as you pan, some of them twinkling, and
 * now and then a shooting star.
 */
import { STAR_COLORS, seeded } from './space';

/** Stars repeat in square tiles this many pixels wide. */
export const SKY_TILE = 1024;

export interface SkyStar {
  x: number;
  y: number;
  /** Radius in CSS pixels. */
  size: number;
  /** Resting brightness, 0..1. */
  alpha: number;
  color: string;
  /** How far it moves with the map: far stars barely, near ones a little more. */
  depth: number;
  /** 0 for steady stars; otherwise how strongly it twinkles. */
  twinkle: number;
  /** Twinkle speed in radians per second, and where in its cycle it starts. */
  speed: number;
  phase: number;
}

const toCss = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;

function pickColor(random: () => number): string {
  let roll = random();
  for (const color of STAR_COLORS) {
    roll -= color.share;
    if (roll <= 0) return toCss(color.hex);
  }
  return toCss(STAR_COLORS[STAR_COLORS.length - 1].hex);
}

/** One tile of stars: many faint far ones, fewer brighter near ones. */
export function makeSkyTile(seed = 11, far = 208, near = 56): SkyStar[] {
  const random = seeded(seed);
  const stars: SkyStar[] = [];
  for (let i = 0; i < far + near; i++) {
    const isNear = i >= far;
    const brightness = Math.pow(random(), isNear ? 2.5 : 4);
    const twinkles = random() < (isNear ? 0.45 : 0.25);
    stars.push({
      x: random() * SKY_TILE,
      y: random() * SKY_TILE,
      size: isNear ? 0.65 + brightness * 0.65 : 0.5 + brightness * 0.45,
      alpha: isNear ? 0.45 + brightness * 0.55 : 0.25 + brightness * 0.5,
      color: pickColor(random),
      depth: isNear ? 0.06 : 0.02,
      twinkle: twinkles ? 0.35 + random() * 0.5 : 0,
      speed: 0.6 + random() * 1.8,
      phase: random() * Math.PI * 2,
    });
  }
  return stars;
}

/** How bright a star is at `seconds`; steady stars always shine the same. */
export function starAlpha(star: SkyStar, seconds: number): number {
  if (!star.twinkle) return star.alpha;
  const wave = 0.5 + 0.5 * Math.sin(seconds * star.speed + star.phase);
  return star.alpha * (1 - star.twinkle * wave);
}

/** Where a star lands on screen (before tiling) when the map is panned by `pan`. */
export function starOffset(star: SkyStar, pan: { x: number; y: number }): { x: number; y: number } {
  const wrap = (value: number) => ((value % SKY_TILE) + SKY_TILE) % SKY_TILE;
  return { x: wrap(star.x + pan.x * star.depth), y: wrap(star.y + pan.y * star.depth) };
}

export interface ShootingStar {
  start: number;
  /** Seconds it takes to cross. */
  duration: number;
  /** Where it starts, as a share of the screen width and height. */
  fromX: number;
  fromY: number;
  /** Unit direction and how far it travels in pixels. */
  dx: number;
  dy: number;
  distance: number;
  /** Length of the glowing tail in pixels. */
  tail: number;
}

/** The next shooting star, 6 to 16 seconds after `now`, diving down and sideways from the upper part of the view. */
export function nextShootingStar(now: number, random: () => number): ShootingStar {
  const toRight = random() < 0.5;
  // 15 to 35 degrees below the horizon.
  const angle = 0.26 + random() * 0.35;
  return {
    start: now + 6 + random() * 10,
    duration: 0.7 + random() * 0.5,
    fromX: toRight ? 0.1 + random() * 0.5 : 0.4 + random() * 0.5,
    fromY: 0.05 + random() * 0.35,
    dx: Math.cos(angle) * (toRight ? 1 : -1),
    dy: Math.sin(angle),
    distance: 260 + random() * 260,
    tail: 90 + random() * 90,
  };
}

/** Where a shooting star's head is (0..1 along its path) and how bright, or null when not in the sky. */
export function shootingStarAt(star: ShootingStar, now: number): { progress: number; alpha: number } | null {
  const progress = (now - star.start) / star.duration;
  if (progress < 0 || progress > 1) return null;
  // Flares up quickly, then fades out before the end.
  const alpha = Math.min(1, progress * 6) * Math.min(1, (1 - progress) * 2.5);
  return { progress, alpha };
}
