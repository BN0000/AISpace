import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginRoot = path.join(root, 'copilot-plugin');

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(pluginRoot, relativePath), 'utf8'));
}

const plugin = await readJson('plugin.json');
assert.match(plugin.name, /^[a-z0-9-]+$/, 'plugin name must be kebab-case');
assert.match(plugin.version, /^\d+\.\d+\.\d+$/, 'plugin version must be semantic');
if (plugin.logo !== undefined) await readFile(path.join(pluginRoot, plugin.logo));

const marketplace = JSON.parse(
  await readFile(path.join(root, '.github/plugin/marketplace.json'), 'utf8')
);
const listing = marketplace.plugins?.find((entry) => entry.name === plugin.name);
assert.ok(listing, 'marketplace must list the plugin');
assert.equal(listing.source, 'copilot-plugin', 'marketplace source must point at the plugin');
assert.equal(listing.version, plugin.version, 'marketplace and plugin versions must match');

assert.equal(plugin.extensions, 'extensions/', 'plugin must publish its standard extensions directory');
const extensionNames = await readdir(path.join(pluginRoot, plugin.extensions), { withFileTypes: true });
const extensionPaths = extensionNames
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${plugin.extensions}${entry.name}`);
assert.ok(extensionPaths.length > 0, 'plugin must publish a canvas extension');

for (const extensionPath of extensionPaths) {
  assert.ok(extensionPath.startsWith('extensions/'), 'canvas must stay inside the plugin');
  const relativeRoot = extensionPath.replace(/^\.\//, '');
  const extensionPackage = await readJson(`${relativeRoot}/package.json`);
  const manifest = await readJson(`${relativeRoot}/extension.json`);
  const entrypoint = extensionPackage.main ?? 'extension.mjs';
  const source = await readFile(path.join(pluginRoot, relativeRoot, entrypoint), 'utf8');

  assert.equal(extensionPackage.type, 'module', 'canvas extension must be an ES module');
  for (const sdk of ['@github/copilot-sdk', '@microsoft/copilot-sdk']) {
    assert.equal(
      extensionPackage.dependencies?.[sdk],
      undefined,
      'Copilot resolves its SDK for canvas extensions; do not bundle a second copy'
    );
  }
  assert.equal(manifest.schemaVersion, 1, 'extension.json schemaVersion must be 1');
  assert.equal(manifest.initialization, 'module', 'extension.json must opt into on-demand start');
  assert.ok(Array.isArray(manifest.canvases) && manifest.canvases.length > 0, 'extension.json must declare a canvas');
  for (const canvas of manifest.canvases) {
    assert.match(canvas.id, /^[a-z0-9-]+$/, 'canvas id must be kebab-case');
    assert.equal(typeof canvas.displayName, 'string', 'canvas needs a display name');
    if (canvas.icon !== undefined) {
      // Copilot accepts only a PNG icon, resolved relative to the extension entrypoint.
      const icon = await readFile(path.join(pluginRoot, relativeRoot, canvas.icon));
      assert.ok(
        icon.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        `canvas icon ${canvas.icon} must be a PNG`
      );
    }
    for (const action of canvas.actions ?? []) {
      assert.doesNotMatch(action.name, /^canvas\./, 'canvas. action names are reserved');
    }
  }
  assert.match(source, /\bcreateCanvas\b/, 'canvas entrypoint must create a canvas');
  assert.match(source, /\bjoinSession\b/, 'canvas entrypoint must join the Copilot session');
  assert.doesNotMatch(source, /\.listen\([^)]*,\s*["']0\.0\.0\.0["']/, 'canvas server must not bind publicly');
}

console.log(`Validated ${extensionPaths.length} Copilot canvas extension(s).`);
