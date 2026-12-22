import assert from 'node:assert/strict';
import {
  attachInjector, detachInjector, effectiveInjectors, injectedSize, moveInjector, sameInjectors, toggleInjector,
} from '../src/lib/projects/injectors';
import type { Injector, InjectorRef } from '../src/types';

const ref = (id: string, enabled = true): InjectorRef => ({ id, name: id.toUpperCase(), enabled });
const list = [ref('a'), ref('b'), ref('c', false)];

assert.deepEqual(moveInjector(list, 'b', -1).map((r) => r.id), ['b', 'a', 'c']);
assert.deepEqual(moveInjector(list, 'c', 1).map((r) => r.id), ['a', 'b', 'c']);
assert.deepEqual(moveInjector(list, 'a', -1).map((r) => r.id), ['a', 'b', 'c']);
assert.equal(toggleInjector(list, 'c')[2].enabled, true);
assert.deepEqual(detachInjector(list, 'b').map((r) => r.id), ['a', 'c']);
assert.deepEqual(attachInjector(list, { id: 'd', name: 'D' }).at(-1), { id: 'd', name: 'D', enabled: true });
assert.equal(attachInjector(list, { id: 'a', name: 'A' }).length, 3);
assert.equal(attachInjector(Array.from({ length: 20 }, (_, i) => ref(`x${i}`)), { id: 'y', name: 'Y' }).length, 20);

assert.ok(sameInjectors(list, list.map((r) => ({ ...r }))));
assert.ok(!sameInjectors(list, moveInjector(list, 'b', -1)));
assert.ok(!sameInjectors(list, toggleInjector(list, 'a')));
assert.ok(sameInjectors(undefined, []));

// Space first, then the session's own; the session's choice wins for one on both, even "off".
assert.deepEqual(effectiveInjectors([ref('b'), ref('s')], [ref('a'), ref('b'), ref('z', false)]).map((r) => r.id), ['a', 'b', 's']);
assert.deepEqual(effectiveInjectors([ref('a', false)], [ref('a'), ref('b')]).map((r) => r.id), ['b']);
assert.deepEqual(effectiveInjectors(undefined, undefined), []);

const library = [
  { id: 'a', name: 'AB', body: '1234' },
  { id: 'c', name: 'C', body: '99' },
] as Injector[];
assert.equal(injectedSize(list, library), 6);
assert.equal(injectedSize(list, null), 0);

console.log('injectors client tests passed');
