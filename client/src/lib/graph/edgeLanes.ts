import type { ContextLink } from '../../types';

const LANE_SPACING = 130;

export interface Point {
  x: number;
  y: number;
}

export interface RouteOffset {
  /** Displacement of the route away from the line joining the two sessions. */
  x: number;
  y: number;
  /** Where this route sits within its group; labels are staggered along it. */
  lane: number;
  /** True when the pair carries more than one relationship. */
  grouped: boolean;
  /** Position of the label along the route, kept away from other labels. */
  labelT: number;
  /** Non-zero for a self relationship; the sign selects above or below. */
  loop: number;
}

export interface RoutableRelationship {
  id: string;
  source: string;
  target: string;
  /** Stable discriminator used before the id when assigning lanes. */
  sortKey?: string;
}

function pairKey(link: RoutableRelationship): string {
  return JSON.stringify([link.source, link.target].sort());
}

function loopNumber(index: number): number {
  const distance = Math.floor(index / 2) + 1;
  return index % 2 === 0 ? distance : -distance;
}

/**
 * Give every relationship between the same two sessions its own lane.
 *
 * The displacement is measured against the line joining the two sessions, not
 * the line joining the handles a route happens to attach to. Both directions
 * leave from a right-hand handle and arrive at a left-hand one, so their handle
 * vectors are not opposites, and a perpendicular taken from them puts the two
 * routes on the same side once the sessions are stacked or diagonal.
 *
 * Without session positions the lanes fall back to a horizontal split, which is
 * still correct for the side-by-side layout.
 */
export function routeRelationships(
  links: RoutableRelationship[],
  centres?: Map<string, Point>
): Map<string, RouteOffset> {
  const groups = new Map<string, RoutableRelationship[]>();

  for (const link of links) {
    const key = pairKey(link);
    groups.set(key, [...(groups.get(key) ?? []), link]);
  }

  const offsets = new Map<string, RouteOffset>();
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) =>
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target) ||
      (a.sortKey ?? '').localeCompare(b.sortKey ?? '') ||
      a.id.localeCompare(b.id)
    );

    if (ordered[0].source === ordered[0].target) {
      ordered.forEach((link, index) => {
        offsets.set(link.id, {
          x: 0,
          y: 0,
          lane: index - (ordered.length - 1) / 2,
          grouped: true,
          labelT: 0.5,
          loop: loopNumber(index),
        });
      });
      continue;
    }

    if (ordered.length === 1) {
      offsets.set(ordered[0].id, {
        x: 0, y: 0, lane: 0, grouped: false, labelT: 0.5, loop: 0,
      });
      continue;
    }

    const [low, high] = [
      ordered[0].source,
      ordered[0].target,
    ].sort();
    const from = centres?.get(low);
    const to = centres?.get(high);

    let axisX = 0;
    let axisY = 1;
    if (from && to) {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length > 0) {
        axisX = dx / length;
        axisY = dy / length;
      }
    }

    ordered.forEach((link, index) => {
      const lane = index - (ordered.length - 1) / 2;
      offsets.set(link.id, {
        x: -axisY * lane * LANE_SPACING,
        y: axisX * lane * LANE_SPACING,
        lane,
        grouped: true,
        labelT: 0.25 + (index / (ordered.length - 1)) * 0.5,
        loop: 0,
      });
    });
  }

  return offsets;
}

export function relationshipOffsets(
  links: ContextLink[],
  centres?: Map<string, Point>
): Map<string, RouteOffset> {
  return routeRelationships(
    links.map((link) => ({
      id: link.id,
      source: link.source_session_id,
      target: link.target_session_id,
      sortKey: `${link.link_type}:${link.custom_name ?? ''}`,
    })),
    centres
  );
}

export function routedPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  route: RouteOffset
): [path: string, labelX: number, labelY: number] | null {
  if (route.loop) {
    const side = route.loop > 0 ? -1 : 1;
    const ring = Math.abs(route.loop);
    const height = 100 + (ring - 1) * 80;
    const reach = 90 + (ring - 1) * 35;
    const c1x = sourceX + reach;
    const c1y = sourceY + side * height;
    const c2x = targetX - reach;
    const c2y = targetY + side * height;
    const labelX = (sourceX + 3 * c1x + 3 * c2x + targetX) / 8;
    const labelY = (sourceY + 3 * c1y + 3 * c2y + targetY) / 8;
    return [
      `M${sourceX},${sourceY} C${c1x},${c1y} ${c2x},${c2y} ${targetX},${targetY}`,
      labelX,
      labelY,
    ];
  }

  if (!route.grouped) return null;

  const reach = Math.max(60, Math.abs(targetX - sourceX) * 0.5);
  const c1x = sourceX + reach + route.x;
  const c1y = sourceY + route.y;
  const c2x = targetX - reach + route.x;
  const c2y = targetY + route.y;
  const t = route.labelT;
  const u = 1 - t;
  return [
    `M${sourceX},${sourceY} C${c1x},${c1y} ${c2x},${c2y} ${targetX},${targetY}`,
    u * u * u * sourceX + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * targetX,
    u * u * u * sourceY + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * targetY,
  ];
}
