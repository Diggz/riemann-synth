// Pure, DOM-free mathematics shared by the live engine, the offline renderer and the tests.
import { ZEROS } from './zeta-zeros.js';

export const Z = ZEROS;
export const TAU = Math.PI * 2;

/** Equal-tempered MIDI note frequency with configurable A4. */
export const hz = (note, a4 = 440) => a4 * Math.pow(2, (note - 69) / 12);

/**
 * Highest frequency a live partial may sound at.
 * 20 kHz, or 0.45 × sample rate, whichever is lower (unchanged from 1.x), and additionally low enough
 * that a full upward pitch bend still stays below 0.49 × sample rate (no aliasing while bending).
 * With no sample rate (before audio starts) the 20 kHz conventional limit is used for display.
 */
export function outputLimit(sampleRate, bendSemitones = 0) {
  if (!sampleRate) return 20000;
  const bendRoom = bendSemitones > 0 ? 0.49 * sampleRate / Math.pow(2, bendSemitones / 12) : Infinity;
  return Math.min(20000, 0.45 * sampleRate, bendRoom);
}

/**
 * The oscillator bank for one played note: f_k = f_note × (γ_k / γ_ref)^s, plus the 1.x creative mappings.
 * p: { count, start (1-based), mapping: local|global|fold|hybrid, stretch, blend (0–100) }
 */
export function bank(p, note, { sampleRate = 0, a4 = 440, bendRange = 0 } = {}) {
  const start = p.start - 1, c = p.count, mode = p.mapping, s = p.stretch;
  const base = hz(note, a4), ref = mode === 'global' ? Z[0] : Z[start];
  const limit = outputLimit(sampleRate, bendRange);
  const out = new Array(c);
  for (let i = 0; i < c; i++) {
    const gamma = Z[start + i];
    let ratio = Math.pow(gamma / ref, s);
    if (mode === 'fold') ratio /= Math.pow(2, Math.floor(Math.log2(ratio)));
    if (mode === 'hybrid') { const t = p.blend / 100; ratio = Math.exp((1 - t) * Math.log(ratio) + t * Math.log(i + 1)); }
    const f = base * ratio;
    out[i] = { idx: start + i, gamma, f, active: f >= 20 && f <= limit };
  }
  return out;
}

/** |½ + iγ| — the modulus of the nontrivial zero ρ = ½ + iγ. */
export const rhoAbs = gamma => Math.hypot(0.5, gamma);

/** Relative amplitudes: equal, or the explicit-formula weighting 1/|ρ|. Inactive partials get 0. */
export function weights(data, mode) {
  return data.map(d => d.active ? (mode === 'prime' ? 1 / rhoAbs(d.gamma) : 1) : 0);
}

/** One common gain for a whole bank (never per-partial normalisation), unchanged from 1.x. */
export function bankScale(w) {
  let sq = 0, sum = 0;
  for (const x of w) { sq += x * x; sum += x; }
  const norm = Math.max(1e-20, Math.sqrt(sq)), total = Math.max(1e-20, sum);
  return Math.min(0.23 / norm, 0.85 / total);
}

/**
 * Documented deterministic PRNG. hash32 is the MurmurHash3 fmix32 finaliser applied to
 * seed XOR (i+1)·0x9E3779B9. Integer-only (Math.imul), so it gives identical results in every
 * JavaScript engine, unlike sin()-based hashes. `stream` separates independent uses of one seed.
 */
export function hash32(seed, i, stream = 0) {
  let x = ((seed >>> 0) ^ Math.imul(stream + 1, 0x632BE5AB) ^ Math.imul((i + 1) | 0, 0x9E3779B9)) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x85EBCA6B);
  x ^= x >>> 13; x = Math.imul(x, 0xC2B2AE35);
  x ^= x >>> 16;
  return x >>> 0;
}
export const rand01 = (seed, i, stream = 0) => hash32(seed, i, stream) / 4294967296;

export const STREAM = { phase: 0, pan: 1, panRandom: 2, cluster: 3, motionGroup: 4, dither: 5 };

/**
 * Initial phase φ of a partial, so that the partial is cos(2πft + φ).
 * prime: arg(−1/ρ) = π − atan2(γ, ½) (explicit-formula phase). random: seeded uniform. equal: 0.
 */
export function phaseOf(idx, gamma, mode, seed = 1) {
  if (mode === 'prime') return Math.PI - Math.atan2(gamma, 0.5);
  if (mode === 'random') return rand01(seed, idx, STREAM.phase) * TAU;
  return 0;
}

/** Local mean zero spacing 2π / log(γ / 2π) (Riemann–von Mangoldt). */
export const meanSpacing = gamma => TAU / Math.log(gamma / TAU);

/** Adjacent-zero gap normalised by the local mean spacing (mean ≈ 1). Uses the previous gap for the last zero. */
export function normalizedGap(idx) {
  const k = Math.min(idx, Z.length - 2);
  return (Z[k + 1] - Z[k]) / meanSpacing(Z[k]);
}

export const SPATIAL_MODES = {
  mono: 'Mono',
  alternate: 'Alternating',
  gradient: 'Spectral gradient',
  constellation: 'Seeded constellation',
  orbital: 'Orbital',
  gaps: 'Zero gaps (creative mapping)',
  clusters: 'Spectral clusters',
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * Static stereo position in [−1, 1] for partial i of a bank (before width and center).
 * sp: { mode, random (0–1), seed }
 */
export function basePan(d, i, n, sp) {
  const seed = sp.seed >>> 0;
  let p = 0;
  switch (sp.mode) {
    case 'mono': return 0;
    case 'alternate': p = ((d.idx + 1) % 2 === 1) ? -1 : 1; break; // odd zero numbers left, even right
    case 'gradient': p = n > 1 ? -1 + 2 * i / (n - 1) : 0; break;
    case 'constellation': p = rand01(seed, d.idx, STREAM.pan) * 2 - 1; break;
    case 'orbital': p = 0.35 * (rand01(seed, d.idx, STREAM.pan) * 2 - 1); break;
    case 'gaps': p = Math.tanh((normalizedGap(d.idx) - 1) / 0.42); break; // creative mapping of gap statistics
    case 'clusters': p = rand01(seed, Math.floor(d.idx / 4), STREAM.cluster) * 2 - 1; break; // runs of 4 adjacent zeros
    default: p = 0;
  }
  const r = clamp(sp.random || 0, 0, 1);
  if (r > 0) p = (1 - r) * p + r * (rand01(seed, d.idx, STREAM.panRandom) * 2 - 1);
  return clamp(p, -1, 1);
}

/**
 * Final static pan per partial. sp: { mode, width (0–1), center (−1..1), random, bassHz (0 = off), seed }.
 * Bass partials below bassHz sit at the stereo center position.
 */
export function pans(data, sp) {
  const n = data.length;
  return data.map((d, i) => {
    if (sp.mode === 'mono' || (sp.bassHz > 0 && d.f < sp.bassHz)) return clamp(sp.center, -1, 1);
    return clamp(sp.center + sp.width * basePan(d, i, n, sp), -1, 1);
  });
}

/** Equal-power gains used by StereoPannerNode for a mono source: L = cos((p+1)π/4), R = sin((p+1)π/4). */
export const panGains = p => [Math.cos((p + 1) * Math.PI / 4), Math.sin((p + 1) * Math.PI / 4)];

/** Motion LFO groups: 8 shared sine LFOs at 0.6×–1.4× the motion rate, phases spread around the circle. */
export const MOTION_GROUPS = 8;
export const motionGroupOf = (idx, seed) => hash32(seed >>> 0, idx, STREAM.motionGroup) % MOTION_GROUPS;
export const motionRate = (g, rate) => rate * (0.6 + 0.8 * g / (MOTION_GROUPS - 1));
export const motionPhase = g => TAU * g / MOTION_GROUPS;
/** Motion amplitude in pan units: depth × width, and none in mono mode. */
export const motionAmount = sp => sp.mode === 'mono' ? 0 : clamp(sp.depth, 0, 1) * clamp(sp.width, 0, 1);

/** Note name for a MIDI number. */
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const noteName = n => NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
