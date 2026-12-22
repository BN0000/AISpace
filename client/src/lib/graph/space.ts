/**
 * The night sky behind the 3D map, made to look like real outer space: a
 * Milky Way band with a warm core, dark dust lanes and faint pink gas clouds,
 * one far-away galaxy, and thousands of stars in true star colors (most faint,
 * a few bright), gathered more densely along the Milky Way.
 */

type V3 = [number, number, number];

const normalize = (v: V3): V3 => {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];

/**
 * Where the Milky Way lies: `core` points at its bright middle, `normal` is
 * straight out of its plane, `side` runs along it. The band crosses the view
 * diagonally where the camera usually looks (ahead and down), with the core
 * off to one side.
 */
export interface GalaxyFrame { core: V3; normal: V3; side: V3 }

function galaxyFrame(): GalaxyFrame {
  const ahead = normalize([0, -0.7071, -0.7071]);
  const across = normalize([1, 0.35, -0.35]);
  const core = normalize(add(scale(ahead, Math.cos(0.75)), across, Math.sin(0.75)));
  const normal = normalize(cross(ahead, across));
  return { core, normal, side: normalize(cross(normal, core)) };
}

export const GALAXY = galaxyFrame();

/** Direction of a small, far-away spiral galaxy. */
export const FAR_GALAXY: V3 = normalize([-0.55, -0.3, -0.78]);

/** A small seeded random, so the sky looks the same every time. */
export function seeded(seed: number): () => number {
  let value = seed % 2147483647 || 1;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

/**
 * Star colors by type, hottest to coolest (O/B blue-white to M orange-red),
 * with how common each looks to the eye.
 */
export const STAR_COLORS: { hex: number; share: number }[] = [
  { hex: 0x9bb0ff, share: 0.05 },
  { hex: 0xaabfff, share: 0.1 },
  { hex: 0xcad7ff, share: 0.17 },
  { hex: 0xf8f7ff, share: 0.24 },
  { hex: 0xfff4ea, share: 0.2 },
  { hex: 0xffd2a1, share: 0.16 },
  { hex: 0xffcc6f, share: 0.08 },
];

export interface StarCatalog {
  count: number;
  /** Unit directions, x y z per star. */
  directions: Float32Array;
  /** sRGB color 0..1, r g b per star. */
  colors: Float32Array;
  /** Size of the bright middle in CSS pixels. */
  sizes: Float32Array;
  /** How bright, 0..1. */
  intensities: Float32Array;
  /** Light spikes on the brightest stars, 0 (none) .. 1. */
  spikes: Float32Array;
}

function pickColor(random: () => number): number {
  let roll = random();
  for (const color of STAR_COLORS) {
    roll -= color.share;
    if (roll <= 0) return color.hex;
  }
  return STAR_COLORS[STAR_COLORS.length - 1].hex;
}

function gaussian(random: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(1e-9, random()))) * Math.cos(2 * Math.PI * random());
}

/**
 * `count` stars. About half are spread evenly; the rest crowd along the Milky
 * Way (thicker near its core) and are mostly faint, like its countless
 * distant suns. Brightness is very uneven, as in the real sky: a handful
 * shine, most are barely there.
 */
export function makeStars(count: number, seed = 7): StarCatalog {
  const random = seeded(seed);
  const stars: StarCatalog = {
    count,
    directions: new Float32Array(count * 3),
    colors: new Float32Array(count * 3),
    sizes: new Float32Array(count),
    intensities: new Float32Array(count),
    spikes: new Float32Array(count),
  };
  for (let i = 0; i < count; i++) {
    const inBand = random() < 0.5;
    let direction: V3;
    if (inBand) {
      const towardCore = random() < 0.35;
      const lon = towardCore ? gaussian(random) * 0.6 : (random() * 2 - 1) * Math.PI;
      const width = 0.09 + 0.1 * Math.exp(-((lon / 0.6) ** 2));
      const lat = gaussian(random) * width;
      const along = add(scale(GALAXY.core, Math.cos(lon)), GALAXY.side, Math.sin(lon));
      direction = normalize(add(scale(along, Math.cos(lat)), GALAXY.normal, Math.sin(lat)));
    } else {
      const z = random() * 2 - 1;
      const angle = random() * Math.PI * 2;
      const ring = Math.sqrt(1 - z * z);
      direction = [ring * Math.cos(angle), z, ring * Math.sin(angle)];
    }
    const brightness = Math.pow(random(), inBand ? 11 : 7);
    const hex = pickColor(random);
    stars.directions.set(direction, i * 3);
    stars.colors.set([((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255], i * 3);
    stars.sizes[i] = 1.6 + brightness * 2.6;
    stars.intensities[i] = 0.12 + 0.7 * Math.sqrt(brightness);
    stars.spikes[i] = brightness > 0.9 ? 0.4 + 0.6 * ((brightness - 0.9) / 0.1) : 0;
  }
  return stars;
}

export const SKY_VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Paints the Milky Way, its dust and gas, and a far galaxy; drawn once into the sky box. */
export const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uCore;
uniform vec3 uNormal;
uniform vec3 uSide;
uniform vec3 uFarGalaxy;
varying vec3 vDirection;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}

float fbm(vec3 p) {
  float value = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 6; i++) {
    value += amplitude * noise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    amplitude *= 0.5;
  }
  return value;
}

void main() {
  vec3 d = normalize(vDirection);
  float lat = asin(clamp(dot(d, uNormal), -1.0, 1.0));
  float lon = atan(dot(d, uSide), dot(d, uCore));
  float bulge = exp(-pow(lon / 0.55, 2.0));
  float wobble = 0.03 * sin(lon * 3.0 + 1.3) + 0.02 * sin(lon * 7.0);
  float width = 0.13 + 0.12 * bulge;
  float band = exp(-pow((lat - wobble) / width, 2.0));

  // Star clouds: lumpy light along the band.
  float large = fbm(d * 3.2);
  float fine = fbm(d * 16.0 + 4.0);
  float clouds = band * (0.35 + 0.9 * large * large) * (0.65 + 0.55 * fine);

  // Dark dust lanes split the band down the middle and break it up.
  float laneWidth = 0.025 + 0.045 * bulge;
  float lane = exp(-pow((lat - wobble * 0.6 - 0.012) / laneWidth, 2.0)) * smoothstep(0.32, 0.62, fbm(d * 7.0 + 7.0));
  float filaments = smoothstep(0.52, 0.78, fbm(d * 11.0 + 3.0)) * band;
  clouds *= (1.0 - 0.75 * lane) * (1.0 - 0.55 * filaments);

  vec3 armColor = vec3(0.70, 0.78, 1.0);
  vec3 coreColor = vec3(1.0, 0.8, 0.55);
  vec3 color = mix(armColor, coreColor, clamp(bulge * 0.9 + 0.1, 0.0, 1.0)) * clouds * (0.04 + 0.13 * bulge);
  // The faint haze around the whole galaxy.
  color += vec3(0.003, 0.0035, 0.006) * exp(-pow(lat / 0.45, 2.0));

  // Glowing hydrogen clouds (pink) and a blue reflection cloud, faint as in long-exposure photos.
  float hydrogen = smoothstep(0.6, 0.82, fbm(d * 5.5 + 11.0)) * band * (1.0 - lane);
  color += vec3(0.08, 0.012, 0.026) * hydrogen;
  float reflection = smoothstep(0.66, 0.88, fbm(d * 4.0 + 21.0)) * exp(-pow(lat / 0.3, 2.0));
  color += vec3(0.004, 0.012, 0.022) * reflection;

  // A small spiral galaxy far away: a tilted oval with a bright middle.
  vec3 e1 = normalize(cross(uFarGalaxy, vec3(0.0, 1.0, 0.0)));
  vec3 e2 = cross(e1, uFarGalaxy);
  vec2 p = vec2(dot(d, e1), dot(d, e2)) / 0.022;
  float facing = dot(d, uFarGalaxy);
  vec2 q = vec2(p.x * 0.8 + p.y * 0.6, (-p.x * 0.6 + p.y * 0.8) * 3.2);
  float r = length(q);
  float galaxy = facing > 0.0 ? exp(-r * r * 0.9) * 0.9 + exp(-r * 2.2) * 0.25 : 0.0;
  color += vec3(0.05, 0.045, 0.04) * galaxy;

  gl_FragColor = vec4(max(color * 0.9, vec3(0.0)), 1.0);
}
`;

export const STAR_VERTEX = /* glsl */ `
attribute vec3 starColor;
attribute float size;
attribute float intensity;
attribute float spike;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vIntensity;
varying float vSpike;
void main() {
  vColor = starColor;
  vIntensity = intensity;
  vSpike = spike;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  // Room around the middle for the glow and, on bright stars, the spikes.
  gl_PointSize = size * uPixelRatio * (2.0 + spike * 5.0);
}
`;

/** A sharp middle, a soft glow, and thin cross-shaped spikes on the brightest stars. */
export const STAR_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vIntensity;
varying float vSpike;
void main() {
  vec2 c = (gl_PointCoord - 0.5) * 2.0;
  float room = 2.0 + vSpike * 5.0;
  vec2 s = c * room;
  float r2 = dot(s, s);
  float middle = exp(-r2 * 1.6);
  float glow = exp(-r2 * 0.25) * (0.05 + 0.12 * vSpike);
  float spikes = 0.0;
  if (vSpike > 0.0) {
    vec2 a = abs(c);
    spikes = vSpike * 0.55 * (exp(-a.x * room * 5.0) * pow(1.0 - a.y, 3.0) + exp(-a.y * room * 5.0) * pow(1.0 - a.x, 3.0));
  }
  float alpha = (middle + glow + spikes) * vIntensity;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(mix(vColor, vec3(1.0), middle * 0.2), min(alpha, 1.0));
}
`;

export interface DeepStars {
  count: number;
  /** x y z per star, measured from the middle of the map. */
  positions: Float32Array;
  /** sRGB color 0..1, r g b per star. */
  colors: Float32Array;
  /** Real size in map units; the closer you are, the bigger it looks. */
  sizes: Float32Array;
  /** How bright, 0..1. */
  intensities: Float32Array;
}

/**
 * `count` stars at real places in the space around the map, from `inner` to
 * `outer` away from its middle (more of them nearer in) and at least
 * `clearance` above or below its floor, so zooming and turning moves you
 * among them instead of past a painted backdrop.
 */
export function makeDeepStars(count: number, inner: number, outer: number, clearance: number, seed = 23): DeepStars {
  const random = seeded(seed);
  const stars: DeepStars = {
    count,
    positions: new Float32Array(count * 3),
    colors: new Float32Array(count * 3),
    sizes: new Float32Array(count),
    intensities: new Float32Array(count),
  };
  for (let i = 0; i < count; i++) {
    let position: V3;
    do {
      const z = random() * 2 - 1;
      const angle = random() * Math.PI * 2;
      const ring = Math.sqrt(1 - z * z);
      const distance = inner + (outer - inner) * Math.pow(random(), 1.8);
      position = [ring * Math.cos(angle) * distance, z * distance, ring * Math.sin(angle) * distance];
    } while (Math.abs(position[1]) < clearance);
    const brightness = Math.pow(random(), 4);
    const hex = pickColor(random);
    stars.positions.set(position, i * 3);
    stars.colors.set([((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255], i * 3);
    stars.sizes[i] = 0.08 + brightness * 0.17;
    stars.intensities[i] = 0.35 + 0.55 * Math.sqrt(brightness);
  }
  return stars;
}

/**
 * Stars at real distances: their size follows how far away they are (up to a
 * small cap, so a star you fly close to stays a point), and ones too far to
 * see as a dot fade out instead of shrinking further. Uses STAR_FRAGMENT.
 */
export const DEEP_STAR_VERTEX = /* glsl */ `
attribute vec3 starColor;
attribute float size;
attribute float intensity;
uniform float uPixelRatio;
uniform float uProjScale;
varying vec3 vColor;
varying float vIntensity;
varying float vSpike;
void main() {
  vColor = starColor;
  vSpike = 0.0;
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  float distance = max(-view.z, 0.001);
  float pixels = size * uProjScale / distance;
  vIntensity = intensity * clamp(pixels, 0.0, 1.0) * smoothstep(0.5, 3.0, distance);
  gl_Position = projectionMatrix * view;
  gl_PointSize = clamp(pixels, 1.0, 4.5) * uPixelRatio * 2.0;
}
`;
