import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, readWavHeader, wavFileName } from '../v2/src/audio/wav.js';

const sine = (n, f, sr, a = 0.5) => Float32Array.from({ length: n }, (_, i) => a * Math.sin(2 * Math.PI * f * i / sr));

test('headers are valid for every format', () => {
  for (const [format, bits, code] of [['pcm16', 16, 1], ['pcm24', 24, 1], ['float32', 32, 3]]) {
    for (const sr of [44100, 48000, 96000]) {
      const ch = [sine(1000, 440, sr), sine(1000, 660, sr)];
      const { buffer } = encodeWav(ch, { sampleRate: sr, format });
      const h = readWavHeader(buffer);
      assert.equal(h.riff, 'RIFF'); assert.equal(h.wave, 'WAVE'); assert.equal(h.fmt, 'fmt '); assert.equal(h.data, 'data');
      assert.equal(h.audioFormat, code); assert.equal(h.channels, 2); assert.equal(h.sampleRate, sr); assert.equal(h.bits, bits);
      assert.equal(h.blockAlign, 2 * bits / 8); assert.equal(h.byteRate, sr * h.blockAlign);
      assert.equal(h.dataBytes, 1000 * h.blockAlign); assert.equal(h.riffSize, 36 + h.dataBytes); assert.equal(buffer.byteLength, 44 + h.dataBytes);
    }
  }
});
test('float32 round-trips exactly; 24-bit within 1 LSB + dither', () => {
  const ch = [sine(4800, 440, 48000), sine(4800, 220, 48000, 0.25)];
  const f = new DataView(encodeWav(ch.map(c => c.slice()), { sampleRate: 48000, format: 'float32' }).buffer);
  for (let i = 0; i < 4800; i++) { assert.equal(f.getFloat32(44 + i * 8, true), ch[0][i]); assert.equal(f.getFloat32(48 + i * 8, true), ch[1][i]); }
  const b = new Uint8Array(encodeWav(ch.map(c => c.slice()), { sampleRate: 48000, format: 'pcm24', dither: true }).buffer);
  for (let i = 0; i < 4800; i += 7) {
    const o = 44 + i * 6; let q = b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); if (q & 0x800000) q -= 0x1000000;
    assert.ok(Math.abs(q / 8388607 - ch[0][i]) <= 2 / 8388607);
  }
});
test('NaN and infinite samples are removed and reported', () => {
  const l = sine(100, 440, 48000), r = sine(100, 440, 48000); l[5] = NaN; r[9] = Infinity;
  const { buffer, info } = encodeWav([l, r], { sampleRate: 48000, format: 'float32' });
  assert.equal(info.bad, 2);
  const v = new DataView(buffer); for (let i = 0; i < 200; i++) assert.ok(Number.isFinite(v.getFloat32(44 + i * 4, true)));
});
test('normalization uses one gain for both channels (stereo balance preserved)', () => {
  const l = sine(2000, 440, 48000, 0.2), r = sine(2000, 440, 48000, 0.1);
  const { buffer, info } = encodeWav([l, r], { sampleRate: 48000, format: 'float32', normalize: true, targetDb: -1 });
  const v = new DataView(buffer); let pl = 0, pr = 0;
  for (let i = 0; i < 2000; i++) { pl = Math.max(pl, Math.abs(v.getFloat32(44 + i * 8, true))); pr = Math.max(pr, Math.abs(v.getFloat32(48 + i * 8, true))); }
  assert.ok(Math.abs(pl - Math.pow(10, -1 / 20)) < 1e-4);
  assert.ok(Math.abs(pl / pr - 2) < 1e-3);
  assert.ok(Math.abs(info.gain - Math.pow(10, -1 / 20) / 0.2) < 1e-3);
});
test('integer formats clip instead of wrapping', () => {
  const { buffer } = encodeWav([Float32Array.from([1.5, -1.5, 1, -1])], { sampleRate: 48000, format: 'pcm16', dither: false });
  const v = new DataView(buffer);
  assert.deepEqual([0, 1, 2, 3].map(i => v.getInt16(44 + i * 2, true)), [32767, -32768, 32767, -32767]);
});
test('file names carry preset, date and time', () => {
  assert.equal(wavFileName('Prime Nebula', new Date(2026, 10, 28, 17, 59, 0)), 'RIEMANN-Prime-Nebula-2026-11-28-175900.wav');
  assert.equal(wavFileName('a/b:c', new Date(2026, 0, 2, 3, 4, 5)), 'RIEMANN-abc-2026-01-02-030405.wav');
});

test('ZIP writer: readable by an independent unzip with correct CRCs', async () => {
  const { makeZip, crc32 } = await import('../v2/src/share/zip.js');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926); // standard check value
  const { buffer } = encodeWav([sine(480, 440, 48000)], { sampleRate: 48000, format: 'pcm16' });
  const zip = makeZip([{ name: 'stems/a.wav', data: new Uint8Array(buffer) }, { name: 'manifest.json', data: '{"ok":true}' }]);
  const { writeFileSync, mkdtempSync } = await import('node:fs'); const { join } = await import('node:path'); const { tmpdir } = await import('node:os'); const { spawnSync } = await import('node:child_process');
  const f = join(mkdtempSync(join(tmpdir(), 'zip-')), 't.zip'); writeFileSync(f, zip);
  const py = spawnSync('python3', ['-c', 'import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps([(i.filename,i.file_size) for i in z.infolist()]))', f], { encoding: 'utf8' });
  assert.equal(py.status, 0, py.stderr);
  assert.deepEqual(JSON.parse(py.stdout), [['stems/a.wav', buffer.byteLength], ['manifest.json', 11]]);
});
