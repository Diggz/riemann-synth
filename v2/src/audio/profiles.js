// Performance profiles: limits for LIVE playback only. Presets keep the requested values; offline renders ignore these.
export const PROFILES = {
  mobile: { label: 'Mobile', perVoice: 64, total: 256, poly: 4, fps: 30 },
  studio: { label: 'Studio', perVoice: 256, total: 1024, poly: 8, fps: 60 },
  experimental: { label: 'Experimental', perVoice: 512, total: 2048, poly: 16, fps: 60 },
};
/** Automatic never drops below what RIEMANN 1.x already played everywhere (4 voices × 128 partials). */
export const AUTO = {
  touch: { label: 'Automatic (touch device)', perVoice: 128, total: 512, poly: 4, fps: 30 },
  desktop: { label: 'Automatic (computer)', perVoice: 256, total: 1024, poly: 8, fps: 60 },
};
export const BENCH_SIZES = [8, 32, 128, 256, 512, 1024, 2048, 4096, 8192, 15115];

export function profileFor(key, touch) {
  if (key === 'auto') return { key, ...(touch ? AUTO.touch : AUTO.desktop) };
  return { key, ...(PROFILES[key] || PROFILES.mobile) };
}

/**
 * Effective live limits for the requested count and polyphony. Returns the per-voice partials actually played,
 * the effective polyphony, and human-readable reasons whenever something was reduced (never silent).
 */
export function effectiveLimits(requested, prof) {
  const reasons = [];
  const perVoice = Math.min(requested.count, prof.perVoice);
  if (perVoice < requested.count) reasons.push(`${prof.label} profile plays ${perVoice} of the ${requested.count} requested partials per note (lowest-numbered zeros kept).`);
  let poly = Math.min(requested.maxVoices, prof.poly);
  if (poly < requested.maxVoices) reasons.push(`${prof.label} profile allows ${prof.poly} voices.`);
  const byTotal = Math.max(1, Math.floor(prof.total / perVoice));
  if (byTotal < poly) { reasons.push(`${prof.total}-partial total limit allows ${byTotal} voice${byTotal === 1 ? '' : 's'} of ${perVoice} partials.`); poly = byTotal; }
  return { perVoice, poly, total: prof.total, reasons };
}
