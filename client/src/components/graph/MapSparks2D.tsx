import React, { useEffect, useRef } from 'react';
import { ViewportPortal, useReactFlow, useStoreApi } from '@xyflow/react';
import { flightsAt, type FlightEvent } from '../../lib/graph/map3d';
import { LIVE_FLIGHT_MS, type MapClock } from './MapTimeline';

const MAX_SPARKS = 48;

/** Messages as sparks flying across the 2D map, from sender to receiver (through the hub for group chats). */
export default function MapSparks2D({ events, replayEvents, clock }: {
  events: FlightEvent[];
  /** The same messages placed on the timeline's 0–1 scale. */
  replayEvents: FlightEvent[];
  clock: React.MutableRefObject<MapClock>;
}) {
  const { getInternalNode } = useReactFlow();
  const store = useStoreApi();
  const sparks = useRef<(SVGGElement | null)[]>([]);
  const tails = useRef<(SVGCircleElement | null)[]>([]);

  useEffect(() => {
    let frame = 0;
    const centre = (id: string) => {
      const node = getInternalNode(id);
      if (!node || node.hidden) return null;
      const { x, y } = node.internals.positionAbsolute;
      return { x: x + (node.measured.width ?? 0) / 2, y: y + (node.measured.height ?? 0) / 2 };
    };
    const step = () => {
      const { live, position, span } = clock.current;
      const flights = !events.length ? []
        : (live ? flightsAt(events, Date.now(), LIVE_FLIGHT_MS) : flightsAt(replayEvents, position, span)).slice(-MAX_SPARKS);
      // Keep sparks readable when zoomed out.
      const size = Math.min(4, Math.max(1, 1 / store.getState().transform[2]));
      for (let i = 0; i < MAX_SPARKS; i++) {
        const spark = sparks.current[i];
        const tail = tails.current[i];
        if (!spark || !tail) continue;
        const flight = flights[i];
        const a = flight && centre(flight.from);
        const b = flight && centre(flight.to);
        if (!flight || !a || !b) { spark.style.display = 'none'; tail.style.display = 'none'; continue; }
        // A gentle arc, so sparks do not hide under a straight line.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const cx = (a.x + b.x) / 2 - dy * 0.15;
        const cy = (a.y + b.y) / 2 + dx * 0.15;
        const at = (t: number) => ({
          x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * cx + t ** 2 * b.x,
          y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * cy + t ** 2 * b.y,
        });
        const p = flight.progress < 0.5 ? 2 * flight.progress ** 2 : 1 - (-2 * flight.progress + 2) ** 2 / 2;
        const head = at(p);
        const back = at(Math.max(0, p - 0.06));
        spark.style.display = '';
        spark.setAttribute('transform', `translate(${head.x} ${head.y}) scale(${size})`);
        spark.style.color = flight.color;
        tail.style.display = '';
        tail.setAttribute('cx', String(back.x));
        tail.setAttribute('cy', String(back.y));
        tail.setAttribute('r', String(3 * size));
        tail.setAttribute('fill', flight.color);
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [events, replayEvents, clock, getInternalNode, store]);

  return (
    <ViewportPortal>
      <svg
        data-map2d-sparks=""
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 overflow-visible"
        width={1}
        height={1}
        style={{ zIndex: 2000 }}
      >
        {Array.from({ length: MAX_SPARKS }, (_, i) => (
          <React.Fragment key={i}>
            <circle ref={(el) => { tails.current[i] = el; }} opacity={0.45} style={{ display: 'none' }} />
            <g ref={(el) => { sparks.current[i] = el; }} data-map2d-spark="" style={{ display: 'none' }}>
              <circle r={9} fill="currentColor" opacity={0.25} />
              <circle r={4.5} fill="currentColor" opacity={0.85} />
              <circle r={2} fill="#ffffff" />
            </g>
          </React.Fragment>
        ))}
      </svg>
    </ViewportPortal>
  );
}
