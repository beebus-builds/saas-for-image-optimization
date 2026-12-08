process.env.NODE_ENV = 'test';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '..', 'public');

test('inline frontend script parses without SyntaxError', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 1, 'expected at least one inline script block');
  for (const code of blocks) {
    assert.doesNotThrow(() => new vm.Script(code));
  }
});

test('frontend includes reusable optimization preset controls', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  assert.match(html, /id="presetSelect"/);
  assert.match(html, /id="applyPresetBtn"/);
  assert.match(html, /id="savePresetBtn"/);
  assert.match(html, /BUILTIN_PRESETS/);
  assert.match(html, /imagepro_custom_presets/);
});

test('frontend includes IndexedDB project save and restore controls', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  assert.match(html, /id="projectSelect"/);
  assert.match(html, /id="saveProjectBtn"/);
  assert.match(html, /id="loadProjectBtn"/);
  assert.match(html, /indexedDB\.open/);
  assert.match(html, /PROJECT_STORE_NAME/);
});

test('service worker parses and precaches only files that exist', () => {
  const sw = fs.readFileSync(path.join(PUB, 'sw.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(sw));
  const assetsBlock = sw.match(/STATIC_ASSETS\s*=\s*\[([\s\S]*?)\]/)[1];
  const assets = [...assetsBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const asset of assets) {
    if (asset === '/') continue;
    const file = path.join(PUB, asset);
    assert.ok(fs.existsSync(file), `sw.js precaches missing file: ${asset}`);
  }
});
