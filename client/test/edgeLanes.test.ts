import assert from 'node:assert/strict';
import {
  relationshipOffsets, routeRelationships, routedPath, type Point,
} from '../src/lib/graph/edgeLanes';
import type { ContextLink } from '../src/types';

function link(
  id: string,
  source: string,
  target: string,
  linkType: ContextLink['link_type']
): ContextLink {
  return {
    id,
    source_session_id: source,
    target_session_id: target,
    link_type: linkType,
    created_at: '',
  };
}

const centres = (a: Point, b: Point) => new Map([['a', a], ['b', b]]);
const reciprocal = [
  link('forward', 'a', 'b', 'full_history'),
  link('reverse', 'b', 'a', 'summary'),
];

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

check('an unpaired link is not displaced', () => {
  const only = relationshipOffsets([link('solo', 'c', 'd', 'boundary')]);
  assert.deepEqual(only.get('solo'), {
    x: 0, y: 0, lane: 0, grouped: false, labelT: 0.5, loop: 0,
  });
});

check('reciprocal links are displaced to exactly opposite sides', () => {
  const offsets = relationshipOffsets(reciprocal, centres({ x: 0, y: 0 }, { x: 400, y: 0 }));
  const f = offsets.get('forward')!;
  const r = offsets.get('reverse')!;
  assert.ok(Math.hypot(f.x, f.y) > 0, 'forward is displaced');
  assert.equal(f.x, -r.x);
  assert.equal(f.y, -r.y);
});

check('side-by-side sessions are separated vertically', () => {
  const offsets = relationshipOffsets(reciprocal, centres({ x: 0, y: 0 }, { x: 400, y: 0 }));
  const f = offsets.get('forward')!;
  assert.ok(Math.abs(f.y) > Math.abs(f.x), `expected a vertical split, got ${JSON.stringify(f)}`);
});

check('stacked sessions are separated horizontally', () => {
  const offsets = relationshipOffsets(reciprocal, centres({ x: 0, y: 0 }, { x: 0, y: 400 }));
  const f = offsets.get('forward')!;
  assert.ok(Math.abs(f.x) > Math.abs(f.y), `expected a horizontal split, got ${JSON.stringify(f)}`);
});

check('the split follows the sessions when they are diagonal', () => {
  const offsets = relationshipOffsets(reciprocal, centres({ x: 0, y: 0 }, { x: 300, y: 300 }));
  const f = offsets.get('forward')!;
  // Perpendicular to a 45 degree axis, so both components are equal and opposed
  assert.ok(Math.abs(Math.abs(f.x) - Math.abs(f.y)) < 1e-9, JSON.stringify(f));
  assert.ok(f.x * f.y < 0, JSON.stringify(f));
});

check('lanes are stable however the links are ordered', () => {
  const c = centres({ x: 0, y: 0 }, { x: 400, y: 0 });
  const a = relationshipOffsets(reciprocal, c);
  const b = relationshipOffsets([...reciprocal].reverse(), c);
  assert.deepEqual(a.get('forward'), b.get('forward'));
  assert.deepEqual(a.get('reverse'), b.get('reverse'));
});

check('labels are staggered to opposite ends of their curves', () => {
  const offsets = relationshipOffsets(reciprocal, centres({ x: 0, y: 0 }, { x: 400, y: 0 }));
  assert.equal(offsets.get('forward')!.lane, -offsets.get('reverse')!.lane);
  assert.notEqual(offsets.get('forward')!.lane, 0);
});

check('different custom names on the same pair retain separate routes', () => {
  const links = [
    { ...link('review', 'a', 'b', 'custom'), custom_name: 'Review' },
    { ...link('audit', 'a', 'b', 'custom'), custom_name: 'Audit' },
    link('summary', 'a', 'b', 'summary'),
  ];
  const offsets = relationshipOffsets(links, centres({ x: 0, y: 0 }, { x: 400, y: 0 }));
  assert.equal(new Set([...offsets.values()].map((offset) => `${offset.x}:${offset.y}`)).size, 3);
  assert.ok([...offsets.values()].every((offset) => offset.grouped));
});

check('missing positions still split the pair', () => {
  const offsets = relationshipOffsets(reciprocal);
  const f = offsets.get('forward')!;
  const r = offsets.get('reverse')!;
  assert.ok(Math.hypot(f.x, f.y) > 0);
  assert.equal(f.x, -r.x);
  assert.equal(f.y, -r.y);
});

check('context and flow relationships share deterministic lanes', () => {
  const relationships = [
    { id: 'context', source: 'a', target: 'b', sortKey: 'context:summary' },
    { id: 'flow-success', source: 'a', target: 'b', sortKey: 'flow:success' },
    { id: 'flow-reject', source: 'a', target: 'b', sortKey: 'flow:reject' },
  ];
  const c = centres({ x: 0, y: 0 }, { x: 400, y: 0 });
  const forward = routeRelationships(relationships, c);
  const reversed = routeRelationships([...relationships].reverse(), c);
  assert.deepEqual([...forward], [...reversed]);
  assert.equal(new Set([...forward.values()].map(({ x, y }) => `${x}:${y}`)).size, 3);
  assert.ok([...forward.values()].every(({ labelT }) => labelT >= 0.25 && labelT <= 0.75));
});

check('opposite flow directions are routed to opposite sides', () => {
  const routes = routeRelationships([
    { id: 'forward', source: 'a', target: 'b', sortKey: 'flow:success' },
    { id: 'reverse', source: 'b', target: 'a', sortKey: 'flow:failure' },
  ], centres({ x: 0, y: 0 }, { x: 400, y: 0 }));
  assert.equal(routes.get('forward')!.y, -routes.get('reverse')!.y);
  assert.notEqual(routes.get('forward')!.y, 0);
});

check('self relationships receive distinct alternating loops', () => {
  const routes = routeRelationships([
    { id: 'a', source: 'same', target: 'same' },
    { id: 'b', source: 'same', target: 'same' },
    { id: 'c', source: 'same', target: 'same' },
  ]);
  assert.deepEqual([...routes.values()].map(({ loop }) => loop), [1, -1, 2]);
  const paths = [...routes.values()].map((route) => routedPath(220, 60, 0, 60, route)?.[0]);
  assert.equal(new Set(paths).size, 3);
});

console.log(`\n${passed}/${passed} relationship lane checks passed`);
