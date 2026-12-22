import assert from 'node:assert/strict';
import { agoLabel, cardLookStyle, focusNodeIds, latestTime, parseServerTime } from '../src/lib/graph/nodeLook';

const edges = [
  { source: 'a', target: 'b' },
  { source: 'c', target: 'a' },
  { source: 'b', target: 'd' },
];
assert.deepEqual([...focusNodeIds('a', edges)].sort(), ['a', 'b', 'c'], 'focus keeps the node and its direct neighbours only');
assert.deepEqual([...focusNodeIds('z', edges)], ['z'], 'a node with no links focuses alone');

assert.deepEqual(cardLookStyle({}), {}, 'no pick keeps the default card');
assert.equal(cardLookStyle({ card_size: 'large' }).width, 340);
assert.equal(cardLookStyle({ card_size: 'small' }).minWidth, 200, 'small overrides the default minimum width');
assert.match(String(cardLookStyle({ card_color: 'amber' }).backgroundImage), /245, 158, 11/);
assert.deepEqual(cardLookStyle({ card_size: 'huge', card_color: 'purple' }), {}, 'unknown values are ignored');

assert.equal(parseServerTime('2026-01-01 12:00:00'), Date.UTC(2026, 0, 1, 12), 'SQLite times are UTC');
assert.equal(latestTime('2026-01-01 12:00:00', null, '2026-01-02T00:00:00Z'), Date.UTC(2026, 0, 2));
assert.equal(latestTime(null, undefined), null);

const now = Date.UTC(2026, 0, 3);
assert.equal(agoLabel(now - 20_000, now), 'just now');
assert.equal(agoLabel(now - 5 * 60_000, now), '5 min ago');
assert.equal(agoLabel(now - 3 * 3_600_000, now), '3 h ago');
assert.equal(agoLabel(now - 3 * 86_400_000, now), '3 days ago');
assert.equal(agoLabel(null, now), 'unknown');

console.log('node look tests passed');
