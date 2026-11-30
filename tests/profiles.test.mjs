import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, profileFor, effectiveLimits, BENCH_SIZES } from '../v2/src/audio/profiles.js';

test('spec targets', () => {
  assert.deepEqual([PROFILES.mobile.perVoice, PROFILES.mobile.total, PROFILES.mobile.poly, PROFILES.mobile.fps], [64, 256, 4, 30]);
  assert.deepEqual([PROFILES.studio.perVoice, PROFILES.studio.total, PROFILES.studio.poly], [256, 1024, 8]);
  assert.deepEqual([PROFILES.experimental.perVoice, PROFILES.experimental.total, PROFILES.experimental.poly], [512, 2048, 16]);
  assert.deepEqual(BENCH_SIZES, [8, 32, 128, 256, 512, 1024, 2048, 4096, 8192, 15115]);
});
test('limits are disclosed, never silent, and the total cap binds polyphony', () => {
  const e = effectiveLimits({ count: 512, maxVoices: 16 }, profileFor('experimental'));
  assert.equal(e.perVoice, 512); assert.equal(e.poly, 4); assert.ok(e.reasons.some(r => /2048-partial total/.test(r)));
  const m = effectiveLimits({ count: 128, maxVoices: 4 }, profileFor('mobile'));
  assert.equal(m.perVoice, 64); assert.equal(m.poly, 4); assert.equal(m.reasons.length, 1);
  const ok = effectiveLimits({ count: 8, maxVoices: 4 }, profileFor('mobile'));
  assert.equal(ok.reasons.length, 0);
});
test('Automatic never goes below the 1.x baseline (4 voices × 128 partials)', () => {
  for (const touch of [true, false]) { const e = effectiveLimits({ count: 128, maxVoices: 4 }, profileFor('auto', touch)); assert.equal(e.perVoice, 128); assert.equal(e.poly, 4); assert.equal(e.reasons.length, 0); }
});
