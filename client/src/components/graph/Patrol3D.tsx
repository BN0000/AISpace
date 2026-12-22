import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { MapNode3D, Point3D } from '../../lib/graph/map3d';
import { VERDICT_LOOK, flightMs } from '../../lib/graph/patrol';
import { SCAN_COLOR, hoverPoint, type Patrol } from './Patrol';

let engineTexture: THREE.Texture | null = null;
function glowTexture(): THREE.Texture {
  if (engineTexture) return engineTexture;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.3, 'rgba(255,255,255,0.55)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  engineTexture = new THREE.CanvasTexture(canvas);
  return engineTexture;
}

function Glow({ color, opacity = 1 }: { color: string; opacity?: number }) {
  return <spriteMaterial map={glowTexture()} color={color} transparent opacity={opacity} depthWrite={false} blending={THREE.AdditiveBlending} />;
}

/** A small starship built from simple shapes; its nose points along +Z. */
function ShipModel({ engine }: { engine: React.RefObject<THREE.Sprite> }) {
  return (
    <group>
      <mesh rotation-x={Math.PI / 2} position-z={0.15}>
        <coneGeometry args={[0.2, 0.8, 16]} />
        <meshBasicMaterial color="#e2e8f0" />
      </mesh>
      <mesh rotation-x={Math.PI / 2} position-z={-0.42}>
        <cylinderGeometry args={[0.2, 0.15, 0.36, 16]} />
        <meshBasicMaterial color="#94a3b8" />
      </mesh>
      <mesh position={[0, 0.1, 0.12]}>
        <sphereGeometry args={[0.11, 16, 12]} />
        <meshBasicMaterial color="#7dd3fc" />
      </mesh>
      <mesh position-z={-0.25}>
        <boxGeometry args={[1.1, 0.04, 0.34]} />
        <meshBasicMaterial color="#6366f1" />
      </mesh>
      <mesh position={[0, 0.17, -0.45]}>
        <boxGeometry args={[0.04, 0.3, 0.22]} />
        <meshBasicMaterial color="#6366f1" />
      </mesh>
      <mesh position={[0.56, 0, -0.25]}>
        <sphereGeometry args={[0.04, 8, 8]} />
        <meshBasicMaterial color="#4ade80" />
      </mesh>
      <mesh position={[-0.56, 0, -0.25]}>
        <sphereGeometry args={[0.04, 8, 8]} />
        <meshBasicMaterial color="#f87171" />
      </mesh>
      <sprite ref={engine} position-z={-0.72} scale={[0.7, 0.7, 1]}>
        <Glow color={SCAN_COLOR} />
      </sprite>
    </group>
  );
}

const TRAIL = 10;

/** The patrol ship flying over the 3D map. Lives inside the three.js canvas. */
export function PatrolShip({ patrol, nodeById, center }: {
  patrol: Patrol;
  nodeById: ReadonlyMap<string, MapNode3D>;
  center: Point3D;
}) {
  const ship = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const engine = useRef<THREE.Sprite>(null);
  const beam = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const pulse = useRef<THREE.Mesh>(null);
  const trail = useRef<(THREE.Sprite | null)[]>([]);
  const history = useRef<THREE.Vector3[]>([]);
  const position = useRef(new THREE.Vector3(center.x, center.y + 6, center.z));
  const flight = useRef<{ id: string; curve: THREE.QuadraticBezierCurve3; start: number; duration: number; arrived: boolean } | null>(null);
  const tmp = useMemo(() => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) }), []);
  const { leg, arrive, shipAt, lastResult } = patrol;

  // A new flight leg: arc from where the ship is to the hover point of the target.
  useEffect(() => {
    if (!leg) { flight.current = null; return; }
    if (leg.phase !== 'flying') return;
    const node = nodeById.get(leg.id);
    if (!node) return;
    const from = position.current.clone();
    const goal = hoverPoint(node);
    const to = new THREE.Vector3(goal.x, goal.y, goal.z);
    const length = from.distanceTo(to);
    const mid = from.clone().lerp(to, 0.5);
    mid.y = Math.max(from.y, to.y) + 4 + length * 0.35;
    flight.current = { id: leg.id, curve: new THREE.QuadraticBezierCurve3(from, mid, to), start: performance.now(), duration: flightMs(length, patrol.settings.speed), arrived: false };
  }, [leg, nodeById, patrol.settings.speed]);

  useFrame(({ clock, camera }) => {
    const group = ship.current;
    if (!group) return;
    const now = performance.now();
    const t = clock.elapsedTime;
    const current = flight.current;
    const scanning = leg?.phase === 'scanning' ? nodeById.get(leg.id) : undefined;
    if (current && !current.arrived) {
      const raw = Math.min(1, (now - current.start) / current.duration);
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - (-2 * raw + 2) ** 2 / 2;
      current.curve.getPoint(eased, position.current);
      current.curve.getTangent(Math.min(0.999, eased + 0.001), tmp.a);
      group.lookAt(tmp.b.copy(position.current).add(tmp.a));
      if (raw >= 1) {
        current.arrived = true;
        arrive(current.id);
      }
    } else if (scanning) {
      // Hover and slowly circle the node while the check runs.
      const base = hoverPoint(scanning);
      position.current.set(base.x, base.y + Math.sin(t * 2.4) * 0.12, base.z);
      tmp.b.set(scanning.floor.x, position.current.y, scanning.floor.z);
      group.lookAt(tmp.b);
    } else {
      position.current.y += Math.sin(t * 2) * 0.002;
    }
    group.position.copy(position.current);
    shipAt.current = { x: position.current.x, y: position.current.y, z: position.current.z };

    // Bigger when the camera is far, so the ship stays easy to spot.
    const scale = THREE.MathUtils.clamp(camera.position.distanceTo(position.current) / 16, 0.7, 5);
    body.current?.scale.setScalar(scale);
    if (body.current) body.current.rotation.z = current && !current.arrived ? Math.sin(t * 3) * 0.12 : 0;
    if (engine.current) {
      const flicker = (current && !current.arrived ? 0.9 : 0.55) + Math.sin(t * 40) * 0.08;
      engine.current.scale.set(flicker, flicker, 1);
    }

    history.current.unshift(position.current.clone());
    if (history.current.length > TRAIL * 2) history.current.length = TRAIL * 2;
    trail.current.forEach((sprite, index) => {
      const point = history.current[index * 2 + 2];
      if (!sprite) return;
      sprite.visible = !!point && !!current && !current.arrived;
      if (point) sprite.position.copy(point);
    });

    // Scan beam from the ship to the node's orb, and a ring sweeping its stalk.
    if (beam.current && ring.current) {
      beam.current.visible = !!scanning;
      ring.current.visible = !!scanning;
      if (scanning) {
        tmp.a.set(scanning.card.x, scanning.card.y, scanning.card.z);
        tmp.b.copy(tmp.a).sub(position.current);
        const length = tmp.b.length();
        beam.current.position.copy(position.current).addScaledVector(tmp.b, 0.5);
        beam.current.quaternion.setFromUnitVectors(tmp.up, tmp.b.normalize().negate());
        beam.current.scale.set(1, length, 1);
        (beam.current.material as THREE.MeshBasicMaterial).opacity = 0.28 + Math.sin(t * 18) * 0.08;
        const height = scanning.card.y - scanning.floor.y;
        ring.current.position.set(scanning.floor.x, scanning.floor.y + (0.5 + 0.5 * Math.sin(t * 3)) * height, scanning.floor.z);
      }
    }

    // A ring in the verdict color spreads from the node when a check lands.
    if (pulse.current) {
      const node = lastResult && nodeById.get(lastResult.id);
      const age = lastResult ? (Date.now() - lastResult.at) / 1200 : 1;
      pulse.current.visible = !!node && age < 1;
      if (node && age < 1) {
        pulse.current.position.set(node.floor.x, node.floor.y + 0.05, node.floor.z);
        pulse.current.scale.setScalar(0.6 + age * 2.6);
        const material = pulse.current.material as THREE.MeshBasicMaterial;
        material.opacity = 0.9 * (1 - age);
        material.color.set(VERDICT_LOOK[lastResult!.verdict].color);
      }
    }
  });

  return (
    <>
      <group ref={ship} name="patrol-ship">
        <group ref={body}>
          <ShipModel engine={engine} />
        </group>
      </group>
      {Array.from({ length: TRAIL }, (_, index) => (
        <sprite key={index} ref={(el) => { trail.current[index] = el; }} visible={false} scale={[0.35 * (1 - index / TRAIL) + 0.1, 0.35 * (1 - index / TRAIL) + 0.1, 1]}>
          <Glow color={SCAN_COLOR} opacity={0.5 * (1 - index / TRAIL)} />
        </sprite>
      ))}
      <mesh ref={beam} visible={false}>
        <cylinderGeometry args={[0.03, 0.32, 1, 16, 1, true]} />
        <meshBasicMaterial color={SCAN_COLOR} transparent opacity={0.3} depthWrite={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
      </mesh>
      <mesh ref={ring} visible={false} rotation-x={-Math.PI / 2}>
        <torusGeometry args={[0.42, 0.035, 8, 40]} />
        <meshBasicMaterial color={SCAN_COLOR} transparent opacity={0.85} depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh ref={pulse} visible={false} rotation-x={-Math.PI / 2}>
        <ringGeometry args={[0.9, 1, 48]} />
        <meshBasicMaterial color="#34d399" transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </>
  );
}

