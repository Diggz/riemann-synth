// RIFF/WAVE encoder. Pure and DOM-free: used by the encoder worker, the main-thread fallback and tests.
import { hash32 } from '../math/mapping.js';

export const FORMATS = {
  pcm16: { label: '16-bit PCM', bits: 16, float: false },
  pcm24: { label: '24-bit PCM', bits: 24, float: false },
  float32: { label: '32-bit float', bits: 32, float: true },
};

/**
 * Inspect and optionally fix a set of channels: replaces NaN/±Infinity with 0 and reports the peak.
 * Returns { peak, bad } and modifies the arrays in place.
 */
export function sanitize(channels) {
  let peak = 0, bad = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      if (!Number.isFinite(v)) { ch[i] = 0; bad++; continue; }
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
  }
  return { peak, bad };
}

/**
 * Encode channels (Float32Array per channel, equal lengths) to a WAV ArrayBuffer.
 * opts: { sampleRate, format: pcm16|pcm24|float32, dither (TPDF, integer formats only),
 *         normalize (peak-normalise to targetDb with ONE gain shared by all channels), targetDb, seed }
 * Returns { buffer, info: { peakBefore, gain, bad, frames, channels, sampleRate, format } }.
 */
export function encodeWav(channels, opts) {
  const { sampleRate, format = 'pcm24', dither = true, normalize = false, targetDb = -1, seed = 1 } = opts;
  const fmt = FORMATS[format];
  if (!fmt) throw new Error('Unknown WAV format ' + format);
  if (!(sampleRate > 0)) throw new Error('Invalid sample rate');
  const nch = channels.length, frames = channels[0]?.length || 0;
  if (!nch || channels.some(c => c.length !== frames)) throw new Error('Channels must be non-empty and equal length');

  const { peak, bad } = sanitize(channels);
  const gain = normalize && peak > 0 ? Math.pow(10, targetDb / 20) / peak : 1;

  const bytes = fmt.bits / 8, blockAlign = nch * bytes, dataBytes = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes), v = new DataView(buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, fmt.float ? 3 : 1, true); // 1 = PCM, 3 = IEEE float
  v.setUint16(22, nch, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * blockAlign, true); v.setUint16(32, blockAlign, true); v.setUint16(34, fmt.bits, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);

  let o = 44, n = 0;
  if (fmt.float) {
    for (let i = 0; i < frames; i++) for (let c = 0; c < nch; c++) { v.setFloat32(o, channels[c][i] * gain, true); o += 4; }
  } else {
    const max = Math.pow(2, fmt.bits - 1) - 1, min = -max - 1;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < nch; c++) {
        let x = channels[c][i] * gain * max;
        if (dither) { // TPDF: sum of two independent uniforms, ±1 LSB peak
          x += hash32(seed, n, 5) / 4294967296 - hash32(seed, n, 6) / 4294967296; n++;
        }
        let q = Math.round(x);
        if (q > max) q = max; else if (q < min) q = min;
        if (bytes === 2) v.setInt16(o, q, true);
        else { v.setUint8(o, q & 255); v.setUint8(o + 1, (q >> 8) & 255); v.setUint8(o + 2, (q >> 16) & 255); }
        o += bytes;
      }
    }
  }
  return { buffer, info: { peakBefore: peak, gain, bad, frames, channels: nch, sampleRate, format } };
}

/** Minimal WAV header reader, used by tests and the recorder's self-check. */
export function readWavHeader(buffer) {
  const v = new DataView(buffer), s = (o, n) => String.fromCharCode(...new Uint8Array(buffer, o, n));
  return {
    riff: s(0, 4), wave: s(8, 4), fmt: s(12, 4), audioFormat: v.getUint16(20, true), channels: v.getUint16(22, true),
    sampleRate: v.getUint32(24, true), byteRate: v.getUint32(28, true), blockAlign: v.getUint16(32, true),
    bits: v.getUint16(34, true), data: s(36, 4), dataBytes: v.getUint32(40, true), riffSize: v.getUint32(4, true),
  };
}

/** RIEMANN-<preset>-YYYY-MM-DD-HHMMSS.wav */
export function wavFileName(presetName, date = new Date(), suffix = '') {
  const p = n => String(n).padStart(2, '0');
  const clean = String(presetName || 'Untitled').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') || 'Untitled';
  return `RIEMANN-${clean}-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}${suffix}.wav`;
}
