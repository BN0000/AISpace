import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES, applyLookPrefs, layoutKeys, readLookPrefs, saveLookPrefs } from '../src/lib/state/settings';

const store = (entries: Record<string, string>) => {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() { return map.size; },
    map,
  };
};

// Unknown or missing values fall back to the classic look.
assert.deepEqual(readLookPrefs(store({})), { theme: 'space', scale: 'default', reduceMotion: false });
assert.deepEqual(readLookPrefs(store({ 'ai-space.theme': 'pink', 'ai-space.uiScale': 'huge' })), { theme: 'space', scale: 'default', reduceMotion: false });
assert.deepEqual(
  readLookPrefs(store({ 'ai-space.theme': 'nebula', 'ai-space.uiScale': 'large', 'ai-space.reduceMotion': 'on' })),
  { theme: 'nebula', scale: 'large', reduceMotion: true },
);

// Saving the defaults removes the keys, so the pre-paint script has nothing to do.
const saved = store({ 'ai-space.theme': 'solar', 'ai-space.uiScale': 'small', 'ai-space.reduceMotion': 'on' });
saveLookPrefs({ theme: 'space', scale: 'default', reduceMotion: false }, saved);
assert.equal(saved.map.size, 0);
saveLookPrefs({ theme: 'aurora', scale: 'larger', reduceMotion: true }, saved);
assert.deepEqual(readLookPrefs(saved), { theme: 'aurora', scale: 'larger', reduceMotion: true });

// Applying sets the theme attribute, root font size and motion class, and undoes them.
const attrs = new Map<string, string>();
const classes = new Set<string>();
const root = {
  style: { fontSize: '' },
  setAttribute: (key: string, value: string) => attrs.set(key, value),
  removeAttribute: (key: string) => attrs.delete(key),
  classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) },
} as unknown as HTMLElement;
applyLookPrefs({ theme: 'deep', scale: 'large', reduceMotion: true }, root);
assert.equal(attrs.get('data-theme'), 'deep');
assert.equal(root.style.fontSize, '110%');
assert.ok(classes.has('reduce-motion'));
applyLookPrefs({ theme: 'space', scale: 'default', reduceMotion: false }, root);
assert.equal(attrs.has('data-theme'), false);
assert.equal(root.style.fontSize, '');
assert.equal(classes.size, 0);

// Every non-default theme has CSS and is accepted by the pre-paint script in index.html.
const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
for (const theme of THEMES.filter((t) => t.id !== 'space')) {
  assert.ok(css.includes(`[data-theme='${theme.id}']`), `index.css is missing ${theme.id}`);
  assert.ok(html.includes(theme.id), `index.html pre-paint script is missing ${theme.id}`);
}

// Reset view layout clears sizes and list views, never data or look choices.
const keys = layoutKeys(store({
  'ai-space.panel-width.todos': '400', 'ai-space.review-dialog.size': '{}', 'aiSpace.scheduledAgents.view': '{}',
  'ai-space.review-dialog.model': '"gpt"', 'ai-space.theme': 'nebula', 'ai-graph.activeTabId': 'x', 'ai-space.mapMode': '3d',
}));
assert.deepEqual(keys.sort(), ['ai-space.panel-width.todos', 'ai-space.review-dialog.size', 'aiSpace.scheduledAgents.view']);

console.log('settings tests passed');
