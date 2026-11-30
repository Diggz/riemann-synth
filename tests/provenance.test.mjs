import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ZEROS } from '../v2/src/math/zeta-zeros.js';

const csvBytes = readFileSync(new URL('../data/riemann_15115_frequencies.csv', import.meta.url));
const CSV_SHA = 'a235eca36f1cb4fcc8b533c8eb557445ce94bcc8c3138cdbe2c58deb33d8e134';
const GEN_SHA = 'a971cb883e3c3e8dd3fbf0ae6e674c7ef71cbd335a53e7322fdbf6aac3bd668b';

test('original CSV is the recorded artifact', () => {
  assert.equal(createHash('sha256').update(csvBytes).digest('hex'), CSV_SHA);
});
test('historical generator source is unchanged', () => {
  assert.equal(createHash('sha256').update(readFileSync(new URL('../tools/riemann_original_zero_generator.cpp', import.meta.url))).digest('hex'), GEN_SHA);
});
test('app dataset is an exact float match to the original CSV', () => {
  const rows = csvBytes.toString('utf8').trim().split('\n');
  assert.equal(rows[0], 'zero_index,zeta_zero_ordinate,frequency_hz');
  assert.equal(rows.length - 1, ZEROS.length);
  rows.slice(1).forEach((r, i) => {
    const [k, g, f] = r.split(',');
    assert.equal(Number(k), i + 1);
    assert.equal(Number(g), ZEROS[i], `zero ${i + 1}`);
    assert.ok(Math.abs(Number(f) - 20 * ZEROS[i] / ZEROS[0]) < 1e-9, `frequency ${i + 1}`);
  });
});

test('RIEMANN.2 version is consistent across package.json, version.js and the page', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const { APP_VERSION } = await import('../v2/src/version.js');
  const html = readFileSync(new URL('../v2/index.html', import.meta.url), 'utf8');
  assert.equal(APP_VERSION, pkg.version);
  assert.ok(html.includes(`<span id="appVersion">${APP_VERSION}</span>`));
});
test('no page displays an email address', () => {
  for (const p of ['../index.html', '../v1/index.html', '../v2/index.html']) assert.ok(!/johnny@diggz\.org/.test(readFileSync(new URL(p, import.meta.url), 'utf8')), p);
});
