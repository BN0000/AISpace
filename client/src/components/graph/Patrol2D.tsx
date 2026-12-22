import React, { useEffect, useRef } from 'react';
import { ViewportPortal, useReactFlow, useStoreApi } from '@xyflow/react';
import { toWorld } from '../../lib/graph/map3d';
import { VERDICT_LOOK, flightMs, type PatrolReport } from '../../lib/graph/patrol';
import { PatrolBadge, SCAN_COLOR, type Patrol } from './Patrol';

const TRAIL = 10;
const PULSE_MS = 1200;

interface Box { x: number; y: number; width: number; height: number }
interface Point { x: number; y: number }

/** Where the ship hovers to scan a 2D card: just above the middle of its top edge. */
export function hoverPoint2D(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y - 30 };
}

/** A quadratic arc from a to b that bows upward, so the ship does not slide along links. */
export function arcPoint(a: Point, b: Point, t: number): Point {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const cx = (a.x + b.x) / 2;
  const cy = Math.min(a.y, b.y) - 40 - length * 0.18;
  return {
    x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * cx + t ** 2 * b.x,
    y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * cy + t ** 2 * b.y,
  };
}

/** How long a 2D hop takes: the same pace as the 3D ship for the same stretch of map. */
export function flightMs2D(lengthPx: number, speed: Patrol['settings']['speed']): number {
  return flightMs(lengthPx * toWorld(1, 0).x * 1.4, speed);
}

/**
 * The patrol ship on the 2D map: a small rocket that flies over the cards,
 * scans each one and leaves a result badge in its corner. Drawn above the
 * cards in map space, like the message sparks, so it follows pans, zooms and drags.
 */
export default function Patrol2D({ patrol }: { patrol: Patrol }) {
  const { getInternalNode } = useReactFlow();
  const store = useStoreApi();
  const ship = useRef<SVGGElement>(null);
  const flame = useRef<SVGCircleElement>(null);
  const beam = useRef<SVGPathElement>(null);
  const frameRect = useRef<SVGRectElement>(null);
  const sweep = useRef<SVGLineElement>(null);
  const pulse = useRef<SVGRectElement>(null);
  const trail = useRef<(SVGCircleElement | null)[]>([]);
  const badges = useRef(new Map<string, HTMLDivElement>());
  const position = useRef<Point | null>(null);
  const history = useRef<Point[]>([]);
  const flight = useRef<{ id: string; from: Point; start: number; duration: number; arrived: boolean } | null>(null);
  const live = useRef(patrol);
  live.current = patrol;
  const { leg } = patrol;

  const boxOf = (id: string): Box | null => {
    const node = getInternalNode(id);
    if (!node || node.hidden) return null;
    const { x, y } = node.internals.positionAbsolute;
    return { x, y, width: node.measured.width ?? 0, height: node.measured.height ?? 0 };
  };

  // The ship starts in the middle of the view; the 3D ship's spot means nothing here.
  useEffect(() => {
    const { transform: [tx, ty, zoom], width, height } = store.getState();
    position.current = { x: (width / 2 - tx) / zoom, y: (height / 2 - ty) / zoom };
    patrol.shipAt.current = null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new leg: fly from where the ship is to the card it is heading for.
  useEffect(() => {
    if (!leg || leg.phase !== 'flying') { if (!leg) flight.current = null; return; }
    const from = { ...(position.current ?? { x: 0, y: 0 }) };
    const box = boxOf(leg.id);
    const to = box ? hoverPoint2D(box) : from;
    const duration = box ? flightMs2D(Math.hypot(to.x - from.x, to.y - from.y), patrol.settings.speed) : 0;
    flight.current = { id: leg.id, from, start: performance.now(), duration, arrived: false };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leg, patrol.settings.speed]);

  useEffect(() => {
    let frame = 0;
    const step = () => {
      const now = performance.now();
      const t = now / 1000;
      const current = live.current;
      const zoom = store.getState().transform[2];
      const size = Math.min(4, Math.max(1, 0.9 / zoom));
      const trip = flight.current;
      const scanningId = current.leg?.phase === 'scanning' ? current.leg.id : null;
      const scanBox = scanningId ? boxOf(scanningId) : null;
      let heading = 0;
      let flying = false;
      const at = position.current ?? { x: 0, y: 0 };

      if (trip && !trip.arrived) {
        const box = boxOf(trip.id);
        const raw = trip.duration > 0 ? Math.min(1, (now - trip.start) / trip.duration) : 1;
        if (box) {
          const to = hoverPoint2D(box);
          const eased = raw < 0.5 ? 2 * raw * raw : 1 - (-2 * raw + 2) ** 2 / 2;
          const next = arcPoint(trip.from, to, eased);
          const ahead = arcPoint(trip.from, to, Math.min(1, eased + 0.01));
          heading = Math.atan2(ahead.y - next.y, ahead.x - next.x);
          at.x = next.x;
          at.y = next.y;
          flying = raw < 1;
        }
        if (raw >= 1 || !box) {
          trip.arrived = true;
          current.arrive(trip.id);
        }
      } else if (scanBox) {
        const hover = hoverPoint2D(scanBox);
        at.x = hover.x + Math.sin(t * 1.6) * 6;
        at.y = hover.y + Math.sin(t * 2.4) * 2;
      } else {
        at.y += Math.sin(t * 2) * 0.15;
      }
      position.current = at;
      current.shipAt.current = toWorld(at.x, at.y, 3);

      if (ship.current) {
        // Face the way it flies; while scanning, nose tipped down at the card.
        const angle = flying ? heading : scanBox ? Math.PI / 2 - 0.35 : 0;
        ship.current.setAttribute('transform', `translate(${at.x} ${at.y}) scale(${size}) rotate(${(angle * 180) / Math.PI})`);
      }
      if (flame.current) flame.current.setAttribute('r', String((flying ? 6 : 4) + Math.sin(t * 40) * 0.8));

      history.current.unshift({ ...at });
      if (history.current.length > TRAIL * 2) history.current.length = TRAIL * 2;
      trail.current.forEach((dot, index) => {
        const point = history.current[index * 2 + 2];
        if (!dot) return;
        dot.style.display = flying && point ? '' : 'none';
        if (point) {
          dot.setAttribute('cx', String(point.x));
          dot.setAttribute('cy', String(point.y));
          dot.setAttribute('r', String((3.5 * (1 - index / TRAIL) + 1) * size));
        }
      });

      // Scanning: a beam onto the card, a dashed frame round it and a line sweeping down it.
      for (const el of [beam.current, frameRect.current, sweep.current]) if (el) el.style.display = scanBox ? '' : 'none';
      if (scanBox && beam.current && frameRect.current && sweep.current) {
        const left = scanBox.x + 10;
        const right = scanBox.x + scanBox.width - 10;
        beam.current.setAttribute('d', `M ${at.x} ${at.y + 6 * size} L ${left} ${scanBox.y} L ${right} ${scanBox.y} Z`);
        beam.current.setAttribute('opacity', String(0.16 + Math.sin(t * 18) * 0.05));
        frameRect.current.setAttribute('x', String(scanBox.x - 6));
        frameRect.current.setAttribute('y', String(scanBox.y - 6));
        frameRect.current.setAttribute('width', String(scanBox.width + 12));
        frameRect.current.setAttribute('height', String(scanBox.height + 12));
        frameRect.current.setAttribute('stroke-dashoffset', String(-t * 40));
        frameRect.current.setAttribute('stroke-width', String(2 * size));
        const sweepY = scanBox.y + (0.5 - 0.5 * Math.cos(t * 3)) * scanBox.height;
        sweep.current.setAttribute('x1', String(scanBox.x));
        sweep.current.setAttribute('x2', String(scanBox.x + scanBox.width));
        sweep.current.setAttribute('y1', String(sweepY));
        sweep.current.setAttribute('y2', String(sweepY));
        sweep.current.setAttribute('stroke-width', String(2 * size));
      }

      // A frame in the verdict colour spreads from the card when a check lands.
      if (pulse.current) {
        const result = current.lastResult;
        const box = result && boxOf(result.id);
        const age = result ? (Date.now() - result.at) / PULSE_MS : 1;
        pulse.current.style.display = box && age < 1 ? '' : 'none';
        if (box && result && age < 1) {
          const grow = 6 + age * 28;
          pulse.current.setAttribute('x', String(box.x - grow));
          pulse.current.setAttribute('y', String(box.y - grow));
          pulse.current.setAttribute('width', String(box.width + grow * 2));
          pulse.current.setAttribute('height', String(box.height + grow * 2));
          pulse.current.setAttribute('stroke', VERDICT_LOOK[result.verdict].color);
          pulse.current.setAttribute('opacity', String(0.9 * (1 - age)));
          pulse.current.setAttribute('stroke-width', String(3 * size));
        }
      }

      // Result badges sit on each card's top-right corner and stay readable when zoomed out.
      for (const [id, badge] of badges.current) {
        const box = boxOf(id);
        badge.style.display = box ? '' : 'none';
        if (box) badge.style.transform = `translate(${box.x + box.width}px, ${box.y}px) scale(${size})`;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const scanningId = leg?.phase === 'scanning' ? leg.id : null;
  const badgeIds = new Set<string>(patrol.reports.keys());
  if (scanningId) badgeIds.add(scanningId);

  return (
    <ViewportPortal>
      <svg
        data-map2d-patrol=""
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 overflow-visible"
        width={1}
        height={1}
        style={{ zIndex: 2001 }}
      >
        <rect ref={pulse} rx={16} fill="none" style={{ display: 'none' }} />
        <path ref={beam} fill={SCAN_COLOR} style={{ display: 'none' }} />
        <rect ref={frameRect} rx={14} fill="none" stroke={SCAN_COLOR} strokeDasharray="10 7" opacity={0.85} style={{ display: 'none' }} />
        <line ref={sweep} stroke={SCAN_COLOR} opacity={0.55} style={{ display: 'none' }} />
        {Array.from({ length: TRAIL }, (_, index) => (
          <circle key={index} ref={(el) => { trail.current[index] = el; }} fill={SCAN_COLOR} opacity={0.5 * (1 - index / TRAIL)} style={{ display: 'none' }} />
        ))}
        <g ref={ship} data-map2d-patrol-ship="">
          <circle ref={flame} cx={-14} cy={0} r={5} fill={SCAN_COLOR} opacity={0.55} />
          <circle cx={-12} cy={0} r={2.5} fill="#ffffff" opacity={0.9} />
          <path d="M -4 0 L -13 -12 L -7 -12 L 5 0 L -7 12 L -13 12 Z" fill="#6366f1" />
          <path d="M 17 0 C 11 -6 -2 -6.5 -11 -5 L -11 5 C -2 6.5 11 6 17 0 Z" fill="#e2e8f0" stroke="#94a3b8" strokeWidth={0.8} />
          <ellipse cx={6} cy={0} rx={4.2} ry={2.6} fill="#7dd3fc" />
          <circle cx={-12.5} cy={-12} r={1.6} fill="#4ade80" />
          <circle cx={-12.5} cy={12} r={1.6} fill="#f87171" />
        </g>
      </svg>
      {[...badgeIds].map((id) => (
        <div
          key={id}
          data-map2d-patrol-node={id}
          ref={(el) => { if (el) badges.current.set(id, el); else badges.current.delete(id); }}
          className="pointer-events-auto absolute left-0 top-0 origin-top-left"
          style={{ zIndex: 2002, display: 'none' }}
        >
          <PatrolBadge report={patrol.reports.get(id) as PatrolReport | undefined} scanning={id === scanningId} />
        </div>
      ))}
    </ViewportPortal>
  );
}
