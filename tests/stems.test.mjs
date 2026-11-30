import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupOf, describeGroups, estimateStemBytes } from '../v2/src/perf/stems.js';

test('every partial belongs to exactly one group', () => {
  for (const G of [4, 8, 16, 32]) for (const strategy of ['index', 'frequency', 'spatial']) for (let i = 0; i < 128; i++) {
    const g = groupOf(strategy, G, i, { f: 20 * Math.pow(1000, i / 127) * 1.0001 }, -1 + 2 * i / 127, 128);
    assert.ok(Number.isInteger(g) && g >= 0 && g < G, `${strategy} ${G} ${i}`);
  }
  const counts = new Array(8).fill(0); for (let i = 0; i < 128; i++) counts[groupOf('index', 8, i, {}, 0, 128)]++;
  assert.deepEqual(counts, new Array(8).fill(16));
});
test('membership descriptions and size estimates', () => {
  const d = describeGroups('index', 8, { count: 16, start: 1 });
  assert.equal(d.length, 8); assert.match(d[0].initialZeros, /zeros 1–2/);
  const e = estimateStemBytes({ seconds: 10, sampleRate: 48000, channels: 2, format: 'pcm24', groups: 8 });
  assert.equal(e.files, 480000 * 2 * 3 * 10);
});
