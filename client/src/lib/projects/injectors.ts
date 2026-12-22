import type { Injector, InjectorRef } from '../../types';

export const MAX_ATTACHED_INJECTORS = 20;
export const MAX_INJECTOR_NAME = 80;
export const MAX_INJECTOR_BODY = 8000;
/** Above this many characters, injected text starts to crowd out the session's own instructions. */
export const INJECTOR_SIZE_WARNING = 6000;

export function moveInjector(list: readonly InjectorRef[], id: string, delta: -1 | 1): InjectorRef[] {
  const from = list.findIndex((ref) => ref.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export function toggleInjector(list: readonly InjectorRef[], id: string): InjectorRef[] {
  return list.map((ref) => (ref.id === id ? { ...ref, enabled: !ref.enabled } : ref));
}

export function detachInjector(list: readonly InjectorRef[], id: string): InjectorRef[] {
  return list.filter((ref) => ref.id !== id);
}

export function attachInjector(list: readonly InjectorRef[], injector: Pick<Injector, 'id' | 'name'>): InjectorRef[] {
  if (list.some((ref) => ref.id === injector.id) || list.length >= MAX_ATTACHED_INJECTORS) return [...list];
  return [...list, { id: injector.id, name: injector.name, enabled: true }];
}

export function sameInjectors(a: readonly InjectorRef[] | undefined, b: readonly InjectorRef[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length
    && left.every((ref, index) => ref.id === right[index].id && ref.enabled === right[index].enabled);
}

export const injectorChoices = (list: readonly InjectorRef[]) => list.map(({ id, enabled }) => ({ id, enabled }));

/**
 * The injectors a session really gets, in order: the space's first, then its own.
 * One on both follows the session's choice, in the session's place, so a session
 * can switch off a space injector by attaching it and turning it off.
 */
export function effectiveInjectors(own: readonly InjectorRef[] | undefined, space: readonly InjectorRef[] | undefined): InjectorRef[] {
  const mineIds = new Set((own ?? []).map((ref) => ref.id));
  return [...(space ?? []).filter((ref) => ref.enabled && !mineIds.has(ref.id)), ...(own ?? []).filter((ref) => ref.enabled)];
}

/** Characters the switched-on injectors add to the instructions. */
export function injectedSize(refs: readonly InjectorRef[], library: readonly Injector[] | null): number {
  const bodies = new Map((library ?? []).map((injector) => [injector.id, injector]));
  return refs.reduce((total, ref) => {
    const injector = bodies.get(ref.id);
    return ref.enabled && injector ? total + injector.name.length + injector.body.length : total;
  }, 0);
}
