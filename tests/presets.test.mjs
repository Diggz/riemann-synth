import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACTORY, PARAMS, defaults, makePreset, validatePreset, encodePreset, decodePreset, shareUrl, presetFromHash, SCHEMA_VERSION } from '../v2/src/presets/presets.js';

const full = { ...defaults(), count: 32, start: 9000, mapping: 'fold', weight: 'random', seed: 777, stretch: 1.35, blend: 12, attack: 250, release: 1800,
  speed: 450, stride: 7, direction: 'bounce', a4: 432, pbRange: 7, velSens: 40, spMode: 'constellation', spWidth: 85, spCenter: -20,
  spRate: 0.25, spDepth: 33, spRandom: 15, spBass: 120, spSeed: 4242 };

test('round trip through a share link preserves every parameter', () => {
  const p = makePreset(full, { name: 'Prime Nebula', creator: 'Johnny Diggz' });
  const url = shareUrl(p, 'https://riemann-synth.netlify.app/');
  assert.match(url, /^https:\/\/riemann-synth\.netlify\.app\/#preset=[A-Za-z0-9_-]+$/);
  const r = presetFromHash(new URL(url).hash);
  assert.ok(r.ok); assert.deepEqual(r.preset.params, p.params); assert.equal(r.preset.name, 'Prime Nebula'); assert.equal(r.preset.creator, 'Johnny Diggz');
  assert.ok(url.length < 600, 'links stay short: ' + url.length);
});
test('JSON export/import round trip', () => {
  const p = makePreset(full, { name: 'X' });
  const r = validatePreset(JSON.parse(JSON.stringify(p)));
  assert.ok(r.ok); assert.deepEqual(r.preset.params, p.params); assert.equal(r.warnings.length, 0);
});
test('every factory preset is valid, mono and matches 1.x values', () => {
  for (const [k, f] of Object.entries(FACTORY)) {
    const r = validatePreset(makePreset({ ...defaults(), ...f.params }, { name: f.name }));
    assert.ok(r.ok, k); assert.equal(r.preset.params.spMode, 'mono');
  }
  assert.deepEqual([FACTORY.beat.params.count, FACTORY.beat.params.start, FACTORY.beat.params.release], [16, 1200, 900]);
  assert.equal(FACTORY.dense.params.count, 128);
});
test('invalid input fails gracefully', () => {
  for (const bad of [null, 1, 'x', [], {}, { format: 'other' }, { format: 'riemann-preset', schema: 0 }, { format: 'riemann-preset', schema: 'a' }])
    assert.equal(validatePreset(bad).ok, false);
  assert.match(validatePreset({ format: 'riemann-preset', schema: SCHEMA_VERSION + 1, params: {} }).error, /newer version/);
  for (const s of ['', '!!!', 'abc$', 'e30', 'a'.repeat(7000), encodeURIComponent('{"f":"rp"}')]) assert.equal(decodePreset(s).ok, false);
  assert.equal(presetFromHash('#other=1'), null);
});
test('out-of-range and wrong-type values are clamped or defaulted, unknown keys dropped', () => {
  const r = validatePreset({ format: 'riemann-preset', schema: 1, params: { count: 999, start: 15115, stretch: -5, mapping: 'evil', a4: 'NaN', spMode: 'orbital', extra: 1 } });
  assert.ok(r.ok);
  assert.equal(r.preset.params.count, 512); assert.equal(r.preset.params.start, 15115 - 512 + 1);
  assert.equal(r.preset.params.stretch, 0.05); assert.equal(r.preset.params.mapping, 'local'); assert.equal(r.preset.params.a4, 440);
  assert.equal(r.preset.params.spMode, 'orbital'); assert.ok(!('extra' in r.preset.params));
  assert.ok(r.warnings.length > 0);
});
test('imported data cannot execute code or pollute prototypes', () => {
  const evil = JSON.parse('{"format":"riemann-preset","schema":1,"name":"<img src=x onerror=alert(1)>","params":{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"count":"8"}}');
  const r = validatePreset(evil);
  assert.ok(r.ok);
  assert.equal({}.polluted, undefined); assert.equal(Object.prototype.polluted, undefined);
  assert.ok(!/[<>]/.test(r.preset.name));
  assert.deepEqual(Object.keys(r.preset.params).sort(), Object.keys(PARAMS).sort());
});
test('identical seeded configurations reproduce identical values', () => {
  const a = makePreset(full), b = makePreset({ ...full });
  assert.equal(encodePreset(a), encodePreset(b));
});

test('library groups: saved vs imported, favourites, recently used (with a fake localStorage)', async () => {
  const mem = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) } });
  const { library, favorites, recent } = await import('../v2/src/presets/presets.js');
  const a = library.save(makePreset(full, { name: 'Mine' }));
  const b = library.save(makePreset(full, { name: 'From a friend' }), null, { origin: 'imported' });
  const items = library.list();
  assert.equal(items.find(i => i.id === a).origin, 'saved'); assert.equal(items.find(i => i.id === b).origin, 'imported');
  assert.equal(favorites.toggle('lib:' + a), true); assert.equal(favorites.toggle('factory:pure'), true);
  assert.deepEqual(favorites.list(), ['lib:' + a, 'factory:pure']);
  library.remove(a); assert.deepEqual(favorites.list(), ['factory:pure']);
  for (let i = 0; i < 10; i++) recent.push('factory:' + ['pure', 'beat'][i % 2], makePreset(defaults(), { name: 'n' + i }));
  recent.push('', makePreset(full, { name: 'Shared' }));
  const r = recent.list();
  assert.equal(r.length, 3); assert.equal(r[0].preset.name, 'Shared'); // de-duplicated, newest first
  mem.set('riemann.favorites.v1', '["javascript:alert(1)","lib:<x>"]'); assert.deepEqual(favorites.list(), []);
  mem.set('riemann.library.v1', '{"items":[{"id":"<img>","preset":{}}]}'); assert.equal(library.list().length, 0);
});
