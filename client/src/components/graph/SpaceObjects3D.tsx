import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { MapNode3D } from '../../lib/graph/map3d';
import { mixColor } from '../../lib/sessions/messagingView';

let glowTexture: THREE.Texture | null = null;
/** A soft round light used for orbs, floor glows, particles and message sparks. */
export function glow(): THREE.Texture {
  if (glowTexture) return glowTexture;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d')!;
  const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.2, 'rgba(255,255,255,0.6)');
  gradient.addColorStop(0.5, 'rgba(255,255,255,0.15)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  glowTexture = new THREE.CanvasTexture(canvas);
  return glowTexture;
}

export function GlowMaterial({ color, opacity = 1 }: { color: string; opacity?: number }) {
  return <spriteMaterial map={glow()} color={color} transparent opacity={opacity} depthWrite={false} blending={THREE.AdditiveBlending} />;
}

/** Kinds drawn as their own space object instead of the plain beam and orb. */
export const SPACE_OBJECT_KINDS = new Set<MapNode3D['kind']>(['database', 'queue', 'trigger', 'agent']);

/** Height of the object's centre above the floor; the name card floats above it. */
export const SPACE_OBJECT_LIFT = 1.3;

/** How far each object reaches below its centre, so the tether from the floor stops under it. */
export const SPACE_OBJECT_REACH: Partial<Record<MapNode3D['kind'], number>> = { database: 0.5, queue: 0.85, trigger: 0.17, agent: 0.55 };

const PLAIN_VERTEX = /* glsl */ `
  varying vec3 vPos;
  void main() {
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

function useShader(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, options: Partial<THREE.ShaderMaterialParameters> = {}, vertexShader = PLAIN_VERTEX) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const material = useMemo(() => new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, ...options }), []);
  React.useEffect(() => () => material.dispose(), [material]);
  return material;
}

const color = (value: string) => new THREE.Color(value);

// ---------------------------------------------------------------------------
// Database: a ringed data planet
// ---------------------------------------------------------------------------

const PLANET_RADIUS = 0.5;

const PLANET_VERTEX = /* glsl */ `
  varying vec3 vPos;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vPos = position;
    vNormal = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const PLANET_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uDeep;
  uniform float uTime;
  uniform float uFade;
  varying vec3 vPos;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec3 p = normalize(vPos);
    float lon = atan(p.z, p.x);
    float bands = 0.5 + 0.5 * sin(p.y * 13.0 + sin(lon * 3.0 + uTime * 0.25) * 0.7);
    float fine = 0.5 + 0.5 * sin(p.y * 41.0 + lon * 2.0);
    vec3 base = mix(uDeep, uColor, bands * 0.75 + fine * 0.12);
    float storm = smoothstep(0.32, 0.0, distance(p, normalize(vec3(0.75, -0.28, 0.6))));
    base = mix(base, vec3(1.0, 0.92, 0.97), storm * 0.65);
    // Lit from the upper left of the screen, whichever way you look.
    float light = clamp(dot(vNormal, normalize(vec3(-0.55, 0.6, 0.6))) * 0.85 + 0.3, 0.1, 1.0);
    float rim = pow(1.0 - max(dot(vNormal, vView), 0.0), 2.6);
    gl_FragColor = vec4(base * light + uColor * rim * 1.1, uFade);
  }
`;

const RING_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uInner;
  uniform float uOuter;
  uniform float uTime;
  uniform float uFade;
  varying vec3 vPos;
  void main() {
    float r = length(vPos.xy);
    float t = (r - uInner) / (uOuter - uInner);
    float edge = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.9, t);
    float gap = smoothstep(0.025, 0.06, abs(t - 0.62));
    float stripes = 0.5 + 0.5 * sin(t * 44.0);
    float angle = atan(vPos.y, vPos.x);
    // Bits of data running round the ring.
    float bits = pow(0.5 + 0.5 * sin(angle * 5.0 - uTime * 1.6 + floor(t * 6.0) * 1.7), 18.0) * step(0.5, fract(t * 3.0));
    float alpha = edge * gap * (0.28 + 0.3 * stripes + bits * 0.9) * uFade;
    gl_FragColor = vec4(mix(uColor, vec3(1.0), bits * 0.8), alpha);
  }
`;

function DataPlanet({ tint, fade }: { tint: string; fade: number }) {
  const planet = useRef<THREE.Mesh>(null);
  const moon = useRef<THREE.Group>(null);
  const planetMaterial = useShader(PLANET_FRAGMENT, {
    uColor: { value: color(tint) }, uDeep: { value: color(mixColor(tint, 0.35, '#1e0b3a')) }, uTime: { value: 0 }, uFade: { value: fade },
  }, {}, PLANET_VERTEX);
  const ringMaterial = useShader(RING_FRAGMENT, {
    uColor: { value: color(mixColor(tint, 0.7, '#ffffff')) }, uInner: { value: 0.72 }, uOuter: { value: 1.22 }, uTime: { value: 0 }, uFade: { value: fade },
  }, { side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  useFrame(({ clock }, delta) => {
    const time = clock.elapsedTime;
    planetMaterial.uniforms.uTime.value = time;
    planetMaterial.uniforms.uFade.value = fade;
    ringMaterial.uniforms.uTime.value = time;
    ringMaterial.uniforms.uFade.value = fade;
    if (planet.current) planet.current.rotation.y += delta * 0.25;
    if (moon.current) moon.current.rotation.y = time * 0.6;
  });
  return (
    <group name="space-planet">
      <sprite scale={[2.4, 2.4, 1]}><GlowMaterial color={tint} opacity={0.45 * fade} /></sprite>
      <mesh ref={planet} material={planetMaterial}>
        <sphereGeometry args={[PLANET_RADIUS, 48, 32]} />
      </mesh>
      <group rotation={[-Math.PI / 2 + 0.42, 0, 0.18]}>
        <mesh material={ringMaterial}>
          <ringGeometry args={[0.72, 1.22, 96, 1]} />
        </mesh>
      </group>
      <group rotation={[0.35, 0, -0.25]}>
        <group ref={moon}>
          <mesh position={[1.55, 0, 0]}>
            <sphereGeometry args={[0.075, 16, 12]} />
            <meshBasicMaterial color={mixColor(tint, 0.35, '#e2e8f0')} transparent opacity={fade} />
          </mesh>
          <sprite position={[1.55, 0, 0]} scale={[0.4, 0.4, 1]}><GlowMaterial color={tint} opacity={0.5 * fade} /></sprite>
        </group>
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Queue: a star gate; each waiting item is a ship flying into it
// ---------------------------------------------------------------------------

const GATE_RADIUS = 0.72;
const CHEVRONS = 9;
const MAX_SHIPS = 6;

const HORIZON_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uFade;
  uniform float uEnergy;
  uniform float uRadius;
  varying vec3 vPos;
  void main() {
    float r = length(vPos.xy) / uRadius;
    float a = atan(vPos.y, vPos.x);
    float swirl = 0.5 + 0.5 * sin(a * 5.0 + r * 11.0 - uTime * 2.4);
    float ripple = 0.5 + 0.5 * sin(r * 26.0 - uTime * 4.0);
    float alpha = (0.18 + 0.55 * swirl * ripple) * smoothstep(1.0, 0.75, r) * uEnergy * uFade;
    gl_FragColor = vec4(mix(uColor, vec3(0.85, 1.0, 1.0), (1.0 - r) * 0.7 + swirl * 0.2), alpha);
  }
`;

function StarGate({ tint, fade, waiting }: { tint: string; fade: number; waiting: number }) {
  const gate = useRef<THREE.Group>(null);
  const chevrons = useRef<(THREE.Mesh | null)[]>([]);
  const ships = useRef<(THREE.Group | null)[]>([]);
  const busy = waiting > 0;
  const count = Math.min(MAX_SHIPS, waiting);
  const bright = useMemo(() => color(mixColor(tint, 0.55, '#ffffff')), [tint]);
  const dark = useMemo(() => color(mixColor(tint, 0.25, '#0b1220')), [tint]);
  const horizon = useShader(HORIZON_FRAGMENT, {
    uColor: { value: color(tint) }, uTime: { value: 0 }, uFade: { value: fade }, uEnergy: { value: 1 }, uRadius: { value: GATE_RADIUS - 0.05 },
  }, { side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  useFrame(({ clock }, delta) => {
    const time = clock.elapsedTime;
    horizon.uniforms.uTime.value = time;
    horizon.uniforms.uFade.value = fade;
    horizon.uniforms.uEnergy.value = THREE.MathUtils.lerp(horizon.uniforms.uEnergy.value, busy ? 1 : 0.3, Math.min(1, delta * 2));
    if (gate.current) gate.current.rotation.y += delta * 0.12;
    const lit = (time * (busy ? 4 : 1)) % CHEVRONS;
    chevrons.current.forEach((chevron, index) => {
      if (!chevron) return;
      const distance = (lit - index + CHEVRONS) % CHEVRONS;
      const glowAmount = Math.max(0, 1 - distance / 3);
      (chevron.material as THREE.MeshBasicMaterial).color.copy(dark).lerp(bright, glowAmount);
    });
    ships.current.forEach((ship, index) => {
      if (!ship) return;
      const t = (time * 0.18 + index / Math.max(1, count)) % 1;
      ship.position.set(Math.sin(t * Math.PI) * 0.35, Math.sin(t * Math.PI * 2) * 0.08, 2.3 * (1 - t));
      ship.scale.setScalar(t > 0.85 ? Math.max(0.001, (1 - t) / 0.15) : Math.min(1, t / 0.1));
    });
  });
  return (
    <group ref={gate} name="space-gate">
      <sprite scale={[2, 2, 1]}><GlowMaterial color={tint} opacity={(busy ? 0.4 : 0.2) * fade} /></sprite>
      <mesh>
        <torusGeometry args={[GATE_RADIUS, 0.075, 12, 64]} />
        <meshBasicMaterial color={mixColor(tint, 0.35, '#0f172a')} transparent opacity={fade} />
      </mesh>
      <mesh>
        <torusGeometry args={[GATE_RADIUS + 0.1, 0.012, 6, 64]} />
        <meshBasicMaterial color={tint} transparent opacity={0.8 * fade} />
      </mesh>
      {Array.from({ length: CHEVRONS }, (_, index) => {
        const angle = (index / CHEVRONS) * Math.PI * 2;
        return (
          <mesh
            key={index}
            ref={(mesh) => { chevrons.current[index] = mesh; }}
            position={[Math.cos(angle) * GATE_RADIUS, Math.sin(angle) * GATE_RADIUS, 0]}
            rotation-z={angle}
          >
            <boxGeometry args={[0.14, 0.1, 0.2]} />
            <meshBasicMaterial color={tint} transparent opacity={fade} />
          </mesh>
        );
      })}
      <mesh material={horizon}>
        <circleGeometry args={[GATE_RADIUS - 0.05, 64]} />
      </mesh>
      {Array.from({ length: count }, (_, index) => (
        <group key={index} ref={(ship) => { ships.current[index] = ship; }} scale={0.001}>
          <mesh>
            <boxGeometry args={[0.16, 0.09, 0.26]} />
            <meshBasicMaterial color={mixColor(tint, 0.3, '#e2e8f0')} transparent opacity={fade} />
          </mesh>
          <mesh position={[0, 0.06, -0.02]}>
            <boxGeometry args={[0.07, 0.04, 0.1]} />
            <meshBasicMaterial color={bright.getStyle()} transparent opacity={fade} />
          </mesh>
          <sprite position={[0, 0, 0.17]} scale={[0.28, 0.28, 1]}><GlowMaterial color={tint} opacity={0.9 * fade} /></sprite>
        </group>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Trigger: a pulsar that sweeps when on and sends a shockwave when it fires
// ---------------------------------------------------------------------------

const BEAM_LENGTH = 1.35;

const BEAM_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uFade;
  uniform float uLength;
  varying vec3 vPos;
  void main() {
    float fromCore = clamp((uLength * 0.5 - vPos.y) / uLength, 0.0, 1.0);
    float alpha = pow(1.0 - fromCore, 1.6) * 0.6 * uFade;
    gl_FragColor = vec4(mix(vec3(1.0, 0.97, 0.9), uColor, fromCore), alpha);
  }
`;

const SHOCK_SECONDS = 1.6;

function Pulsar({ tint, fade, armed, fired }: { tint: string; fade: number; armed: boolean; fired: number }) {
  const spin = useRef<THREE.Group>(null);
  const core = useRef<THREE.Sprite>(null);
  const coreMaterial = useRef<THREE.MeshBasicMaterial>(null);
  const shock = useRef<THREE.Mesh>(null);
  const shell = useRef<THREE.Mesh>(null);
  const seen = useRef(fired);
  const shockStart = useRef<number | null>(null);
  const on = useRef(armed ? 1 : 0);
  const beam = useShader(BEAM_FRAGMENT, {
    uColor: { value: color(tint) }, uFade: { value: 0 }, uLength: { value: BEAM_LENGTH },
  }, { side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  const hot = useMemo(() => color(mixColor(tint, 0.35, '#fff7ed')), [tint]);
  const cold = useMemo(() => color(mixColor(tint, 0.35, '#3f3f46')), [tint]);
  useFrame(({ clock }, delta) => {
    const time = clock.elapsedTime;
    if (fired > seen.current) shockStart.current = time;
    seen.current = fired;
    on.current = THREE.MathUtils.lerp(on.current, armed ? 1 : 0, Math.min(1, delta * 2.5));
    if (spin.current) spin.current.rotation.y += delta * 2.4 * on.current;
    beam.uniforms.uFade.value = fade * on.current;
    if (coreMaterial.current) coreMaterial.current.color.copy(cold).lerp(hot, on.current);
    const since = shockStart.current === null ? Infinity : time - shockStart.current;
    const flash = since < SHOCK_SECONDS ? 1 - since / SHOCK_SECONDS : 0;
    if (core.current) {
      const beat = Math.pow(Math.abs(Math.sin(time * Math.PI * 1.2)), 10) * on.current;
      const size = 0.7 + on.current * 0.4 + beat * 0.45 + flash * 2.2;
      core.current.scale.set(size, size, 1);
      (core.current.material as THREE.SpriteMaterial).opacity = (0.35 + on.current * 0.55) * fade;
    }
    for (const [ring, grow] of [[shock.current, 5], [shell.current, 2.6]] as const) {
      if (!ring) continue;
      ring.visible = flash > 0;
      ring.scale.setScalar(1 + (1 - flash) * grow);
      (ring.material as THREE.MeshBasicMaterial).opacity = flash * 0.85 * fade;
    }
  });
  return (
    <group name="space-pulsar">
      <group ref={spin}>
        <group rotation-z={0.42}>
          <mesh position-y={BEAM_LENGTH / 2} rotation-x={Math.PI} material={beam}>
            <coneGeometry args={[0.3, BEAM_LENGTH, 32, 1, true]} />
          </mesh>
          <mesh position-y={-BEAM_LENGTH / 2} material={beam}>
            <coneGeometry args={[0.3, BEAM_LENGTH, 32, 1, true]} />
          </mesh>
          <mesh rotation-x={-Math.PI / 2}>
            <ringGeometry args={[0.26, 0.5, 64]} />
            <meshBasicMaterial color={tint} transparent opacity={0.22 * fade} side={THREE.DoubleSide} depthWrite={false} blending={THREE.AdditiveBlending} />
          </mesh>
          <mesh rotation-x={-Math.PI / 2}>
            <torusGeometry args={[0.5, 0.01, 6, 64]} />
            <meshBasicMaterial color={tint} transparent opacity={0.7 * fade} />
          </mesh>
        </group>
      </group>
      <mesh>
        <sphereGeometry args={[0.17, 24, 16]} />
        <meshBasicMaterial ref={coreMaterial} color={hot} transparent opacity={fade} />
      </mesh>
      <sprite ref={core} scale={[1, 1, 1]}><GlowMaterial color={tint} opacity={0.9 * fade} /></sprite>
      <mesh ref={shock} rotation-x={-Math.PI / 2} visible={false}>
        <torusGeometry args={[0.4, 0.02, 6, 64]} />
        <meshBasicMaterial color={mixColor(tint, 0.6, '#ffffff')} transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh ref={shell} visible={false}>
        <sphereGeometry args={[0.35, 24, 16]} />
        <meshBasicMaterial color={tint} wireframe transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Scheduled agent: an orbital clock with a satellite on its orbit
// ---------------------------------------------------------------------------

const CLOCK_RADIUS = 0.5;
const TICKS = Array.from({ length: 12 }, (_, index) => (index / 12) * Math.PI * 2);

function OrbitalClock({ tint, fade, armed, running }: { tint: string; fade: number; armed: boolean; running: boolean }) {
  const dial = useRef<THREE.Group>(null);
  const hand = useRef<THREE.Group>(null);
  const orbit = useRef<THREE.Group>(null);
  const core = useRef<THREE.Sprite>(null);
  const halo = useRef<THREE.Mesh>(null);
  const on = useRef(armed ? 1 : 0);
  const busy = useRef(running ? 1 : 0);
  const dim = useMemo(() => mixColor(tint, 0.55, '#3f3f46'), [tint]);
  useFrame(({ clock }, delta) => {
    const time = clock.elapsedTime;
    const step = Math.min(1, delta * 2.5);
    on.current = THREE.MathUtils.lerp(on.current, armed ? 1 : 0, step);
    busy.current = THREE.MathUtils.lerp(busy.current, running ? 1 : 0, step);
    // A calm tick while it waits for its next run, a fast sweep while it works.
    if (hand.current) hand.current.rotation.z -= delta * (0.5 * on.current + 7 * busy.current);
    if (orbit.current) orbit.current.rotation.y += delta * (0.35 + 0.65 * on.current + 2.5 * busy.current);
    if (dial.current) dial.current.rotation.y = Math.sin(time * 0.25) * 0.5;
    if (core.current) {
      const beat = busy.current * (0.5 + 0.5 * Math.sin(time * 6));
      const size = 0.55 + on.current * 0.35 + beat * 0.6;
      core.current.scale.set(size, size, 1);
      (core.current.material as THREE.SpriteMaterial).opacity = (0.3 + on.current * 0.5 + busy.current * 0.2) * fade;
    }
    if (halo.current) {
      halo.current.visible = busy.current > 0.02;
      const wave = (time * 0.8) % 1;
      halo.current.scale.setScalar(1 + wave * 0.9);
      (halo.current.material as THREE.MeshBasicMaterial).opacity = busy.current * (1 - wave) * 0.7 * fade;
    }
  });
  const face = armed ? tint : dim;
  return (
    <group name="space-orbital-clock">
      <group ref={dial} rotation-x={-0.35}>
        <mesh>
          <torusGeometry args={[CLOCK_RADIUS, 0.03, 10, 64]} />
          <meshBasicMaterial color={face} transparent opacity={0.9 * fade} />
        </mesh>
        <mesh>
          <circleGeometry args={[CLOCK_RADIUS - 0.02, 48]} />
          <meshBasicMaterial color={face} transparent opacity={0.1 * fade} side={THREE.DoubleSide} depthWrite={false} blending={THREE.AdditiveBlending} />
        </mesh>
        {TICKS.map((angle, index) => (
          <mesh key={index} position={[Math.sin(angle) * (CLOCK_RADIUS - 0.08), Math.cos(angle) * (CLOCK_RADIUS - 0.08), 0]} rotation-z={-angle}>
            <boxGeometry args={[0.025, index % 3 === 0 ? 0.11 : 0.06, 0.02]} />
            <meshBasicMaterial color={face} transparent opacity={0.85 * fade} />
          </mesh>
        ))}
        <group ref={hand}>
          <mesh position-y={0.17}>
            <boxGeometry args={[0.035, 0.34, 0.02]} />
            <meshBasicMaterial color={mixColor(tint, 0.5, '#ffffff')} transparent opacity={fade} />
          </mesh>
        </group>
        <mesh>
          <sphereGeometry args={[0.06, 16, 12]} />
          <meshBasicMaterial color={mixColor(tint, 0.5, '#ffffff')} transparent opacity={fade} />
        </mesh>
        <mesh ref={halo} visible={false}>
          <torusGeometry args={[CLOCK_RADIUS, 0.015, 6, 64]} />
          <meshBasicMaterial color={tint} transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} />
        </mesh>
      </group>
      <group rotation-x={0.5} rotation-z={0.25}>
        <mesh rotation-x={Math.PI / 2}>
          <torusGeometry args={[0.78, 0.006, 4, 96]} />
          <meshBasicMaterial color={tint} transparent opacity={0.35 * fade} />
        </mesh>
        <group ref={orbit}>
          <mesh position-x={0.78}>
            <sphereGeometry args={[0.07, 16, 12]} />
            <meshBasicMaterial color={mixColor(tint, 0.3, '#ffffff')} transparent opacity={fade} />
          </mesh>
          <sprite position-x={0.78} scale={[0.4, 0.4, 1]}><GlowMaterial color={tint} opacity={0.8 * fade} /></sprite>
        </group>
      </group>
      <sprite ref={core} scale={[1, 1, 1]}><GlowMaterial color={tint} opacity={0.8 * fade} /></sprite>
    </group>
  );
}

/** The space object for a database, queue, trigger or scheduled agent node, centred at its origin. */
export function SpaceObject({ node, fade }: { node: MapNode3D; fade: number }) {
  if (node.kind === 'agent') return <OrbitalClock tint={node.color} fade={fade} armed={node.armed ?? true} running={!!node.running} />;
  if (node.kind === 'database') return <DataPlanet tint={node.color} fade={fade} />;
  if (node.kind === 'queue') return <StarGate tint={node.color} fade={fade} waiting={node.waiting ?? 0} />;
  if (node.kind === 'trigger') return <Pulsar tint={node.color} fade={fade} armed={node.armed ?? true} fired={node.fired ?? 0} />;
  return null;
}
