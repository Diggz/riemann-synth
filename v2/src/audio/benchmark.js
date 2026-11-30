// On-device benchmark: measures offline render speed of real oscillator banks. Reports only what it measured.
import { Z } from '../math/mapping.js';

/**
 * Render `seconds` of N oscillators (20·γ/γ1 mapping: the full-spectrum layout) and time it.
 * voices > 1 splits N across that many envelope groups to measure polyphony overhead separately.
 */
async function trial(N, { seconds, sampleRate, voices = 1 }) {
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new C(1, Math.round(seconds * sampleRate), sampleRate);
  const t0 = performance.now();
  const per = Math.ceil(N / voices), limit = sampleRate * 0.45;
  for (let v = 0; v < voices; v++) {
    const env = ctx.createGain(); env.gain.value = 1 / voices; env.connect(ctx.destination);
    for (let k = v * per; k < Math.min(N, (v + 1) * per); k++) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = Math.min(limit, 20 * Z[k % Z.length] / Z[0]); g.gain.value = 1 / N;
      o.connect(g); g.connect(env); o.start();
    }
  }
  const t1 = performance.now();
  await ctx.startRendering();
  const t2 = performance.now();
  return { partials: N, voices, buildMs: t1 - t0, renderMs: t2 - t1, realtime: seconds * 1000 / Math.max(0.01, t2 - t1) };
}

/** Runs sizes in order; stops early once a trial takes longer than stopMs or the signal aborts. */
export async function runBenchmark({ sizes, polyphony = [1, 4, 8, 16], perVoice = 128, seconds = 0.5, sampleRate = 48000, stopMs = 6000, signal, onResult }) {
  const results = [];
  let tooSlow = false;
  for (const N of sizes) {
    if (signal?.aborted) break;
    if (tooSlow) { const r = { partials: N, voices: 1, skipped: 'skipped: previous size was already too slow' }; results.push(r); onResult?.(r); continue; }
    const r = await trial(N, { seconds, sampleRate });
    results.push(r); onResult?.(r);
    if (r.renderMs + r.buildMs > stopMs) tooSlow = true;
    await new Promise(res => setTimeout(res, 30)); // let the UI breathe
  }
  for (const V of polyphony) {
    if (signal?.aborted) break;
    const r = await trial(V * perVoice, { seconds, sampleRate, voices: V });
    results.push(r); onResult?.(r);
    await new Promise(res => setTimeout(res, 30));
  }
  return results;
}
