import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ZEROS, DATASET_ID } from '../v2/src/math/zeta-zeros.js';
import { bank, weights, bankScale, phaseOf, pans, panGains, hash32, rand01, outputLimit, hz, normalizedGap, motionAmount } from '../v2/src/math/mapping.js';

const ref = JSON.parse(readFileSync(new URL('./reference-zeros.json', import.meta.url)));
const SHA = '03300217eb6510826a7a701c6b8ea596852fba9a54e9fda1f3b075ac379cde63';

test('dataset: count, id, checksum', () => {
  assert.equal(ZEROS.length, 15115);
  assert.equal(DATASET_ID, 'zeta-zeros-15115-v1');
  assert.equal(createHash('sha256').update(ZEROS.map(String).join(',')).digest('hex'), SHA);
  assert.ok(Object.isFrozen(ZEROS));
});
test('dataset: finite, positive, strictly increasing, no duplicates', () => {
  for (let i = 0; i < ZEROS.length; i++) {
    assert.ok(Number.isFinite(ZEROS[i]) && ZEROS[i] > 0, `zero ${i + 1}`);
    if (i) assert.ok(ZEROS[i] > ZEROS[i - 1], `order at ${i + 1}`);
  }
});
test('dataset: spec reference values (zeros 1–10)', () => {
  const spec = [14.1347251417347, 21.0220396387716, 25.0108575801457, 30.4248761258595, 32.9350615877392, 37.5861781588, 40.9187190121, 43.3270732809, 48.0051508812, 49.7738324777];
  spec.forEach((v, i) => assert.ok(Math.abs(ZEROS[i] - v) < 1e-9, `zero ${i + 1}`));
});
test('dataset: matches independent mpmath computation (46 zeros)', () => {
  for (const [n, v] of Object.entries(ref.zeros)) assert.ok(Math.abs(ZEROS[n - 1] - v) < 1e-9, `zero ${n}: ${ZEROS[n - 1]} vs ${v}`);
});
test('dataset: exactly the zeros with γ ≤ 1000·γ1 (20 Hz–20 kHz when zero 1 = 20 Hz)', () => {
  const cutoff = 1000 * ZEROS[0];
  assert.equal(ZEROS.filter(g => g <= cutoff).length, 15115);
  assert.ok(ref.zero15116 > cutoff, 'zero 15,116 lies beyond the cutoff');
  assert.equal(ref.nzeros_le_1000_gamma1, 15115);
  assert.ok(20 * ZEROS[15114] / ZEROS[0] < 20000);
});

const P = (o = {}) => ({ count: 8, start: 1, mapping: 'local', stretch: 1, blend: 35, ...o });
test('frequency: exact ratios at spread 1 for many notes, windows and rates', () => {
  for (const sr of [44100, 48000, 96000]) for (const note of [33, 57, 69, 81]) for (const start of [1, 500, 7000, 15000]) {
    const d = bank(P({ start, count: 16 }), note, { sampleRate: sr });
    d.forEach(p => assert.ok(Math.abs(p.f / d[0].f - ZEROS[p.idx] / ZEROS[start - 1]) < 1e-12));
    assert.equal(d[0].f, hz(note));
  }
});
test('frequency: global anchoring uses zero 1; A4 tuning moves all partials together', () => {
  const d = bank(P({ mapping: 'global', start: 10 }), 57);
  assert.ok(Math.abs(d[0].f / hz(57) - ZEROS[9] / ZEROS[0]) < 1e-12);
  const a = bank(P(), 57, { a4: 432 }), b = bank(P(), 57, { a4: 440 });
  a.forEach((p, i) => assert.ok(Math.abs(p.f / b[i].f - 432 / 440) < 1e-12));
});
test('frequency: partials above the limit are flagged inactive, never retuned', () => {
  for (const sr of [44100, 48000, 96000]) {
    const lim = outputLimit(sr, 2);
    const d = bank(P({ count: 128 }), 96, { sampleRate: sr, bendRange: 2 });
    d.forEach(p => { assert.equal(p.active, p.f >= 20 && p.f <= lim); });
    assert.ok(lim * Math.pow(2, 2 / 12) <= 0.49 * sr + 1e-9, 'full bend stays below 0.49 × sample rate');
    assert.ok(lim <= 20000);
  }
  assert.equal(outputLimit(48000, 2), 20000); // unchanged from 1.x at 48 kHz
});
test('amplitude: prime weighting is 1/|ρ| relative, one common scale', () => {
  const d = bank(P({ count: 48 }), 45);
  const w = weights(d, 'prime');
  w.forEach((x, i) => assert.ok(Math.abs(x * Math.hypot(0.5, d[i].gamma) - 1) < 1e-12));
  const s = bankScale(w);
  assert.ok(Math.abs((w[3] * s) / (w[0] * s) - Math.hypot(0.5, d[0].gamma) / Math.hypot(0.5, d[3].gamma)) < 1e-12);
  assert.ok(weights(d, 'equal').every(x => x === 1));
});
test('phase: explicit-formula phase is arg(−1/ρ)', () => {
  for (const g of [ZEROS[0], ZEROS[100], ZEROS[15000]]) {
    const re = -0.5 / (0.25 + g * g), im = g / (0.25 + g * g); // −1/(½+iγ)
    const want = Math.atan2(im, re), got = phaseOf(0, g, 'prime');
    assert.ok(Math.abs(Math.cos(want) - Math.cos(got)) < 1e-12 && Math.abs(Math.sin(want) - Math.sin(got)) < 1e-12);
  }
});
test('PRNG: deterministic, seed-sensitive, uniform-ish, documented reference values', () => {
  assert.equal(hash32(1, 0), hash32(1, 0));
  assert.notEqual(hash32(1, 0), hash32(2, 0));
  assert.deepEqual([hash32(1, 0), hash32(1, 1), hash32(12345, 999, 3)], [hash32(1, 0), hash32(1, 1), hash32(12345, 999, 3)]);
  let sum = 0; for (let i = 0; i < 100000; i++) sum += rand01(7, i); assert.ok(Math.abs(sum / 100000 - 0.5) < 0.01);
  assert.equal(phaseOf(5, 100, 'random', 42), phaseOf(5, 100, 'random', 42));
  assert.notEqual(phaseOf(5, 100, 'random', 42), phaseOf(5, 100, 'random', 43));
  assert.equal(hash32(1, 0), 3531914258); // documented reference values: changing the PRNG breaks shared presets
  assert.equal(hash32(42, 7, 1), 3283880276);
});
test('stereo: equal-power law, width 0 centered, mono centered, seeded reproducible', () => {
  for (const p of [-1, -0.5, 0, 0.3, 1]) { const [l, r] = panGains(p); assert.ok(Math.abs(l * l + r * r - 1) < 1e-12); }
  const [l0, r0] = panGains(0); assert.ok(Math.abs(l0 - r0) < 1e-15);
  const d = bank(P({ count: 64 }), 57);
  const base = { mode: 'constellation', width: 0, center: 0, random: 0, bassHz: 0, seed: 9, depth: 0.5 };
  assert.ok(pans(d, base).every(x => x === 0));
  assert.ok(pans(d, { ...base, mode: 'mono', width: 1 }).every(x => x === 0));
  assert.deepEqual(pans(d, { ...base, width: 1 }), pans(d, { ...base, width: 1 }));
  assert.notDeepEqual(pans(d, { ...base, width: 1 }), pans(d, { ...base, width: 1, seed: 10 }));
  for (const mode of ['alternate', 'gradient', 'constellation', 'orbital', 'gaps', 'clusters']) {
    const p = pans(d, { ...base, mode, width: 1 });
    assert.ok(p.every(x => x >= -1 && x <= 1), mode);
    assert.ok(new Set(p.map(x => x.toFixed(3))).size > 1, mode + ' spreads partials');
  }
  const alt = pans(d, { ...base, mode: 'alternate', width: 1 });
  assert.equal(alt[0], -1); assert.equal(alt[1], 1); // zero 1 (odd) left, zero 2 right
  const bass = pans(d, { ...base, width: 1, bassHz: 300 });
  d.forEach((p, i) => { if (p.f < 300) assert.equal(bass[i], 0); });
  assert.equal(motionAmount({ ...base, mode: 'mono', width: 1 }), 0);
});
test('zero gaps: normalized gap has mean ≈ 1 over the dataset', () => {
  let s = 0; for (let i = 100; i < 15000; i++) s += normalizedGap(i);
  assert.ok(Math.abs(s / 14900 - 1) < 0.02);
});
