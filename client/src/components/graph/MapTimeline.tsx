import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock3, Pause, Play, Radio } from 'lucide-react';
import { bornTimes, messageFlights, timeScale, type FlightEvent, type MapScene3D } from '../../lib/graph/map3d';
import { useStore } from '../../lib/state/store';
import type { GraphEvent, MessageHub, SessionMessage } from '../../types';

/** A live message takes this long to fly to its receiver. */
export const LIVE_FLIGHT_MS = 3500;
/** A full replay of the timeline takes this many seconds. */
export const REPLAY_SECONDS = 30;
/** While replaying, a message takes this long to arrive. */
export const REPLAY_FLIGHT_SECONDS = 1.2;

/**
 * Map time shared with a render loop without re-rendering React every frame.
 * Live, sparks use real time; replaying, they use the slider position.
 */
export interface MapClock { live: boolean; position: number; span: number }

/** A change an agent made to the graph, placed on the slider. */
export interface GraphMark { id: string; at: number; position: number; text: string }

/** Graph changes made by or to a node on this map, oldest first. */
export function graphEventsOnMap(events: GraphEvent[], nodeIds: Set<string>): { id: string; at: number; text: string }[] {
  return events
    .filter((event) => nodeIds.has(event.actor_session_id) || (event.target_id !== null && nodeIds.has(event.target_id)))
    .map((event) => ({ id: event.id, at: Date.parse(event.created_at), text: `${event.actor_name} ${event.summary}` }))
    .filter((event) => Number.isFinite(event.at))
    .sort((a, b) => a.at - b.at);
}

/** The graph change to caption at this slider position: the last one just behind it. */
export function captionAt(marks: GraphMark[], position: number, reach = 0.05): GraphMark | null {
  let found: GraphMark | null = null;
  for (const mark of marks) {
    if (mark.position > position + 0.0005) break;
    if (mark.position >= position - reach) found = mark;
  }
  return found;
}

export function formatMapTime(ms: number): string {
  return new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Play, pause and scrub a map's history, shared by the 2D and 3D maps.
 * `at` is the map time to draw: Infinity while live.
 */
export function useMapTimeline(scene: MapScene3D, messages: SessionMessage[], hubs: MessageHub[]) {
  const [live, setLive] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(1);
  const allGraphEvents = useStore((state) => state.graphEvents);
  const graphEvents = useMemo(
    () => graphEventsOnMap(allGraphEvents, new Set(scene.nodes.map((node) => node.id))),
    [allGraphEvents, scene.nodes]
  );

  const flightEvents = useMemo(
    () => messageFlights(messages, hubs, new Set(scene.nodes.map((node) => node.id))),
    [messages, hubs, scene.nodes]
  );
  // "Now" moves on while you look; take a fresh one whenever the replay starts or stops.
  const scale = useMemo(
    () => timeScale(
      [...bornTimes(scene), ...flightEvents.map((event) => event.at), ...graphEvents.map((event) => event.at)],
      Date.now()
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scene, flightEvents, graphEvents, live]
  );
  const graphMarks = useMemo<GraphMark[]>(
    () => graphEvents.map((event) => ({ ...event, position: scale.toPosition(event.at) })),
    [graphEvents, scale]
  );
  const replayEvents = useMemo<FlightEvent[]>(
    () => flightEvents.map((event) => ({ ...event, at: scale.toPosition(event.at) })),
    [flightEvents, scale]
  );
  const clock = useRef<MapClock>({ live: true, position: 1, span: REPLAY_FLIGHT_SECONDS / REPLAY_SECONDS });
  clock.current.live = live;

  const goLive = useCallback(() => {
    setPlaying(false);
    setLive(true);
    clock.current.position = 1;
    setPosition(1);
  }, []);
  const seek = useCallback((next: number) => {
    setPlaying(false);
    if (next >= 0.999) { goLive(); return; }
    setLive(false);
    clock.current.position = next;
    setPosition(next);
  }, [goLive]);
  const play = useCallback(() => {
    if (live || clock.current.position >= 0.999) {
      clock.current.position = 0;
      setPosition(0);
    }
    setLive(false);
    setPlaying(true);
  }, [live]);
  const pause = useCallback(() => {
    setPlaying(false);
    setPosition(clock.current.position);
  }, []);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let committed = 0;
    let frame = 0;
    const step = (now: number) => {
      const next = Math.min(1, clock.current.position + (now - last) / 1000 / REPLAY_SECONDS);
      last = now;
      clock.current.position = next;
      if (next >= 1) { goLive(); return; }
      if (now - committed > 100) { committed = now; setPosition(next); }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, goLive]);

  const time = scale.toTime(position);
  return {
    live, playing, position, time, at: live ? Infinity : time,
    clock, flightEvents, replayEvents, graphMarks, seek, play, pause, goLive,
  };
}

export type MapTimelineState = ReturnType<typeof useMapTimeline>;

/** The fourth dimension: scrub or play the map's history, or follow it live. */
export function Timeline({ timeline, view }: { timeline: MapTimelineState; view: '2d' | '3d' }) {
  const { live, playing, position, time, graphMarks, seek, play, pause, goLive } = timeline;
  const percent = live ? 100 : Math.min(100, Math.max(0, position * 100));
  const caption = live ? null : captionAt(graphMarks, position);
  // Out of the way while live: it appears when the pointer comes near (or it
  // has keyboard focus), and stays while you look back so the date shows.
  const shown = !live || playing;
  return (
    <div
      data-map-timeline-zone=""
      data-shown={shown || undefined}
      className={`pointer-events-auto px-6 pt-6 transition-opacity duration-300 ${shown ? 'opacity-100' : 'opacity-0 hover:opacity-100 has-[:focus-visible]:opacity-100 touch:opacity-100'}`}
    >
      <div
        data-map3d-timeline=""
        data-map-timeline={view}
        className="flex w-[min(560px,60vw)] max-md:w-[min(560px,calc(100vw-9rem))] items-center gap-2 rounded-xl border border-canvas-border bg-canvas-surface/90 px-2.5 py-1.5 shadow-lg backdrop-blur"
      >
        <button
          type="button"
          data-map3d-play=""
          onClick={playing ? pause : play}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-canvas-accent text-white hover:brightness-110"
          title={playing ? 'Pause' : 'Replay how this map grew'}
          aria-label={playing ? 'Pause' : 'Play the timeline'}
        >
          {playing ? <Pause size={12} /> : <Play size={12} className="translate-x-px" />}
        </button>
        <Clock3 size={12} className="shrink-0 text-canvas-muted" />
        <div className="relative flex min-w-0 flex-1 items-center">
          <input
            type="range"
            aria-label="Map time"
            min={0}
            max={1000}
            step={1}
            value={Math.round(percent * 10)}
            onChange={(event) => seek(Number(event.target.value) / 1000)}
            className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full accent-indigo-400"
            style={{ background: `linear-gradient(90deg, #818cf8 ${percent}%, #263042 ${percent}%)` }}
          />
          {graphMarks.map((mark) => (
            <button
              key={mark.id}
              type="button"
              data-map-graph-mark=""
              onClick={() => seek(Math.min(0.998, mark.position + 0.001))}
              className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-[calc(50%+7px)] rounded-full border border-canvas-surface bg-amber-300 hover:scale-150"
              style={{ left: `${mark.position * 100}%` }}
              title={`${formatMapTime(mark.at)}: ${mark.text}`}
              aria-label={`Go to: ${mark.text}`}
            />
          ))}
        </div>
        <span data-map3d-time="" className="w-[92px] shrink-0 text-right text-[10px] tabular-nums text-canvas-text">
          {live ? 'Now' : formatMapTime(time)}
        </span>
        <button
          type="button"
          data-map3d-live=""
          onClick={goLive}
          aria-pressed={live}
          className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${live ? 'bg-emerald-500/15 text-emerald-300' : 'text-canvas-muted hover:text-canvas-text'}`}
          title={live ? 'Following the map live' : 'Back to now (editing is paused while you look back)'}
        >
          <Radio size={11} className={live ? 'animate-pulse' : ''} />
          Live
        </button>
      </div>
      {caption && (
        <p
          data-map-graph-caption=""
          className="mx-auto mt-1 w-fit max-w-[min(560px,60vw)] max-md:max-w-[calc(100vw-9rem)] truncate rounded-md bg-canvas-surface/90 px-2 py-0.5 text-[10px] text-amber-200 shadow"
        >
          {caption.text}
        </p>
      )}
    </div>
  );
}
