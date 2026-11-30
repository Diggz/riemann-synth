// Per-group stem export: deterministic offline renders of the same timeline, one per oscillator group.
import { FORMATS } from '../audio/wav.js';

export const STEM_GROUPS = [4, 8, 16, 32];
export const GROUPINGS = {
  index: 'Contiguous index bands (partial slots within each note)',
  frequency: 'Frequency bands (equal log widths, 20 Hz–20 kHz)',
  spatial: 'Spatial clusters (stereo position bands, left to right)',
};

/** Group of partial slot i (of n in its bank) with data d and static pan position. */
export function groupOf(strategy, G, i, d, pan, n) {
  let g;
  if (strategy === 'frequency') g = Math.floor(Math.log(Math.max(20, d.f) / 20) / Math.log(1000) * G);
  else if (strategy === 'spatial') g = Math.floor((pan + 1) / 2 * G);
  else g = Math.floor(i * G / Math.max(1, n));
  return Math.min(G - 1, Math.max(0, g));
}

/** Human description of each group's membership. */
export function describeGroups(strategy, G, initialParams) {
  return Array.from({ length: G }, (_, g) => {
    if (strategy === 'frequency') { const lo = 20 * Math.pow(1000, g / G), hi = 20 * Math.pow(1000, (g + 1) / G); return { group: g + 1, rule: `partials with ${lo.toFixed(1)} Hz ≤ f < ${hi.toFixed(1)} Hz${g === G - 1 ? ' (and above)' : ''}` }; }
    if (strategy === 'spatial') { const lo = -1 + 2 * g / G, hi = -1 + 2 * (g + 1) / G; return { group: g + 1, rule: `partials whose static pan p satisfies ${lo.toFixed(3)} ≤ p < ${hi.toFixed(3)}` }; }
    const n = initialParams.count, a = Math.ceil(g * n / G), b = Math.ceil((g + 1) * n / G) - 1;
    return { group: g + 1, rule: `partial slots ${a + 1}–${b + 1} of each note's bank`, initialZeros: b >= a ? `zeros ${initialParams.start + a}–${initialParams.start + b} at the starting preset` : 'empty at the starting preset' };
  });
}

/** Bytes needed: encoded WAVs (G stems + dry + master) plus float working buffers. */
export function estimateStemBytes({ seconds, sampleRate, channels, format, groups }) {
  const frames = Math.ceil(seconds * sampleRate), bps = FORMATS[format].bits / 8;
  return { files: frames * channels * bps * (groups + 2), working: frames * channels * 4 * 3 };
}
export const STEM_MEMORY_LIMIT = mobile => mobile ? 300e6 : 1500e6;

/**
 * renderStems(session, opts, deps)
 * opts: { groups, strategy, sampleRate, channels, tail, format, signal, onProgress(text, fraction) }
 * deps: { renderTimeline, encode(channels, opts) → { buffer } }  (injected so the logic is testable)
 * Returns { files: [{ name, data }], manifest, reconstructionError }.
 */
export async function renderStems(session, opts, deps) {
  const { groups: G, strategy, sampleRate, channels, tail, format, signal, onProgress } = opts;
  const step = (t, f) => onProgress?.(t, f), check = () => { if (signal?.aborted) throw new DOMException('Stem export cancelled', 'AbortError'); };
  const base = { sampleRate, channels, tail, signal };
  const total = G + 2;
  step('Rendering dry mix…', 0);
  const dry = await deps.renderTimeline(session, { ...base, dry: true }); check();
  const sum = dry.channels.map(c => new Float32Array(c.length));
  const files = [], wavOpts = { sampleRate, format, dither: false, normalize: false };
  const pad = n => String(n).padStart(2, '0');
  for (let g = 0; g < G; g++) {
    step(`Rendering stem ${g + 1} of ${G}…`, (g + 1) / total);
    const r = await deps.renderTimeline(session, { ...base, dry: true, partialFilter: (i, d, pan, n) => groupOf(strategy, G, i, d, pan, n) === g }); check();
    r.channels.forEach((c, ch) => { const s = sum[ch]; for (let k = 0; k < c.length; k++) s[k] += c[k]; });
    const { buffer } = await deps.encode(r.channels, wavOpts); check();
    files.push({ name: `stems/stem-${pad(g + 1)}-of-${pad(G)}.wav`, data: new Uint8Array(buffer) });
  }
  // Reconstruction check before any quantisation: Σ stems must equal the dry mix.
  let err = 0, peak = 0;
  sum.forEach((s, ch) => { const d = dry.channels[ch]; for (let k = 0; k < s.length; k++) { err = Math.max(err, Math.abs(s[k] - d[k])); peak = Math.max(peak, Math.abs(d[k])); } });
  files.push({ name: 'dry_mix.wav', data: new Uint8Array((await deps.encode(dry.channels, wavOpts)).buffer) });
  step('Rendering master mix…', (G + 1) / total);
  const master = await deps.renderTimeline(session, { ...base, dry: false }); check();
  files.push({ name: 'master_mix.wav', data: new Uint8Array((await deps.encode(master.channels, wavOpts)).buffer) });
  const manifest = {
    format: 'riemann-stems', version: 1, created: new Date().toISOString(), session: { name: session.name, engine: session.engine, dataset: session.dataset },
    audio: { sampleRate, channels, sampleFormat: FORMATS[format].label, dither: 'none', normalisation: 'none (common gain preserved)', startFrame: 0, frames: dry.channels[0].length, seconds: dry.seconds, includesReleaseTail: !!tail },
    grouping: { strategy, description: GROUPINGS[strategy], groups: G, membership: describeGroups(strategy, G, session.initial.preset.params) },
    processing: {
      stems: 'Dry, pre-master: master level and expression applied, compressor bypassed. Every partial keeps its common-normalised amplitude, phase, envelope and stereo position; each partial belongs to exactly one group at any moment.',
      dry_mix: 'Same dry path with all partials. Sum of stems = dry_mix within floating-point tolerance.',
      master_mix: 'Full output path including the compressor. Because the compressor is nonlinear, the stems do NOT sum to master_mix.',
      frequencyNote: strategy === 'frequency' ? 'Partials that glide across a band edge (sweeps, bends) crossfade between neighbouring stems with the engine gain time constant (25 ms).' : undefined,
      offlineLimits: 'Offline renders use the requested settings without live performance-profile limits.',
    },
    reconstruction: { maxAbsError: err, dryPeak: peak, relativeDb: peak > 0 && err > 0 ? Math.round(20 * Math.log10(err / peak) * 10) / 10 : null, checkedBeforeQuantisation: true,
      note: 'Exact to float precision when group membership is fixed. Partials that change group mid-performance crossfade between stems with the engine’s exponential gain glides, which leave a small residual (typically below −60 dB).' },
    files: files.map(f => f.name),
  };
  files.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) });
  step('Done', 1);
  return { files, manifest, reconstructionError: err };
}
