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

test('layered canvas editor is linked and its script parses', () => {
  const home = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const editor = fs.readFileSync(path.join(PUB, 'editor.html'), 'utf8');
  const script = fs.readFileSync(path.join(PUB, 'editor.js'), 'utf8');

  assert.match(home, /href="\/editor\.html"/);
  assert.match(editor, /id="documentCanvas"/);
  assert.match(editor, /id="layerList"/);
  assert.match(editor, /id="exportButton"/);
  assert.match(editor, /id="textTool"/);
  assert.match(editor, /id="rectangleTool"/);
  assert.match(editor, /id="ellipseTool"/);
  assert.match(editor, /id="layerOffsetX"/);
  assert.match(editor, /id="layerScale"/);
  assert.match(editor, /id="layerRotation"/);
  assert.match(editor, /id="resetLayerTransform"/);
  assert.doesNotThrow(() => new vm.Script(script));
});

test('preset snapshots exclude app-level controls from tool settings', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const source = script.match(/function capturePresetSettings\(\) \{[\s\S]*?\n\}/);
  assert.ok(source, 'expected capturePresetSettings helper');

  const panelInput = { id: 'resW', type: 'number', value: '800' };
  const presetSelect = { id: 'presetSelect', type: 'select-one', value: 'builtin-web' };
  const document = {
    querySelectorAll(selector) {
      return selector.includes('.tool-panel') ? [panelInput] : [panelInput, presetSelect];
    },
    querySelector() { return null; },
  };
  const capture = vm.runInNewContext(`(${source[0]})`, { document, activeTool: 'resize' });

  assert.deepEqual(JSON.parse(JSON.stringify(capture())), {
    tool: 'resize',
    controls: { resW: { value: '800' } },
    cropAspect: 'free',
  });
});

test('canvas encoding reports failures instead of returning an empty image', async () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const source = script.match(/function blobFromCanvas\(c, mime, q\) \{[\s\S]*?\n\}/);
  assert.ok(source, 'expected blobFromCanvas helper');
  const encode = vm.runInNewContext(`(${source[0]})`, { Blob });

  await assert.rejects(
    encode({ toBlob: callback => callback(null) }, 'image/png'),
    /could not encode/i
  );
  await assert.rejects(
    encode({ toBlob: () => { throw new Error('canvas failed'); } }, 'image/png'),
    /canvas failed/
  );
  const blob = await encode({
    toBlob: callback => callback(new Blob(['pixel'], { type: 'image/png' })),
  }, 'image/png');
  assert.equal(blob.size, 5);
});

test('convert UI only offers formats supported by the canvas encoder', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const convertSelect = html.match(/<select id="convFormat"[\s\S]*?<\/select>/);
  assert.ok(convertSelect, 'expected conversion format selector');
  assert.match(convertSelect[0], /value="jpeg"/);
  assert.match(convertSelect[0], /value="png"/);
  assert.match(convertSelect[0], /value="webp"/);
  assert.doesNotMatch(convertSelect[0], /value="gif"|value="bmp"/);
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
