import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { qrMatrix, qrPixels, qrScale, qrSvg, QUIET } from '../v2/src/share/qr.js';
import { makePreset, shareUrl, presetFromHash, defaults } from '../v2/src/presets/presets.js';

// Independent decoder (jsQR, Apache-2.0), installed only for tests: npm i --no-save jsqr
const require = createRequire(import.meta.url);
let jsQR = null; try { jsQR = require('jsqr'); } catch { }

const params = { ...defaults(), count: 32, start: 9000, mapping: 'fold', weight: 'random', seed: 777, stretch: 1.35, spMode: 'constellation', spWidth: 85, spSeed: 4242, a4: 432 };
const url = shareUrl(makePreset(params, { name: 'Prime Nebula', creator: 'Johnny Diggz' }), 'https://riemann-synth.netlify.app/');

test('QR uses ECC M, a 4-module quiet zone and integer scaling ≥ 1024 px', () => {
  const m = qrMatrix(url);
  assert.equal(m.ecc, 'M'); assert.ok(m.version >= 1 && m.version <= 40);
  const s = qrScale(m, 1024), img = qrPixels(m, s);
  assert.ok(Number.isInteger(s) && img.width >= 1024 && img.width === (m.size + 2 * QUIET) * s);
  for (let x = 0; x < QUIET * s; x++) assert.equal(img.data[(x * img.width + x) * 4], 255); // corner quiet zone is white
  assert.match(qrSvg(m), /^<svg[^>]+viewBox="0 0 \d+ \d+"/);
});
test('an independent decoder reads back exactly the share URL, which restores the preset', { skip: !jsQR && 'jsqr not installed' }, () => {
  for (const scale of [1, 3, 8]) {
    const m = qrMatrix(url), img = qrPixels(m, scale);
    const r = jsQR(img.data, img.width, img.height);
    assert.ok(r, 'decoded at scale ' + scale);
    assert.equal(r.data, url);
    const p = presetFromHash(new URL(r.data).hash);
    assert.ok(p.ok); assert.equal(p.preset.params.start, 9000); assert.equal(p.preset.params.spSeed, 4242); assert.equal(p.preset.name, 'Prime Nebula');
  }
});
test('payloads too long for any QR version throw instead of truncating', () => {
  assert.throws(() => qrMatrix('x'.repeat(3000)));
});
