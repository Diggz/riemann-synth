// Offline rendering: genuine synthesis at the chosen sample rate, faster than real time, off the UI thread.
import { createEngine, createOutput } from './engine.js';

export const OFFLINE_RATES = [44100, 48000, 96000];
export const MAX_OFFLINE_SECONDS = 300;

/**
 * Render one held note of the current configuration.
 * opts: { params, note, seconds, tail (include release tail), sampleRate, channels (1|2), velocity }
 * Returns { channels: Float32Array[], sampleRate, seconds }.
 */
export async function renderOffline({ params, note, seconds, tail = true, sampleRate = 48000, channels = 2, velocity = 1 }) {
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!C) throw new Error('Offline rendering is not supported in this browser.');
  seconds = Math.min(MAX_OFFLINE_SECONDS, Math.max(0.1, seconds));
  const rel = params.release / 1000;
  const total = tail ? seconds + rel + 0.25 : seconds;
  const ctx = new C(channels, Math.ceil(total * sampleRate), sampleRate);
  const out = createOutput(ctx, { analysers: false });
  out.master.gain.value = params.volume / 100 * 0.8;
  const P = { ...params, maxVoices: 1 };
  const eng = createEngine(ctx, out.input, () => P, { offline: true });
  eng.noteOn(note, velocity, { at: 0 });
  if (tail) eng.noteOff(note, { force: true, at: seconds });
  else eng.noteOff(note, { force: true, fast: true, at: Math.max(0, seconds - 0.05) });
  const buf = await ctx.startRendering();
  const chans = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c).slice());
  return { channels: chans, sampleRate, seconds: buf.length / sampleRate };
}

/**
 * Replay a session timeline offline with the live engine code. Each group of events is applied at its
 * render-quantum-aligned time using OfflineAudioContext.suspend(), exactly as the live engine would.
 * opts: { sampleRate, channels, tail, dry, partialFilter, signal }
 * Returns { channels, sampleRate, seconds, applied, quantumMs }.
 */
export async function renderTimeline(session, { sampleRate = 48000, channels = 2, tail = true, dry = false, partialFilter = null, signal = null } = {}) {
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!C) throw new Error('Offline rendering is not supported in this browser.');
  const P = { ...session.initial.preset.params, volume: session.initial.volume, maxVoices: session.initial.maxVoices || 4 };
  const perfSeconds = session.duration / session.sampleRate;
  let maxRelease = P.release;
  for (const e of session.events) { const r = e.type === 'params' ? e.set.release : e.type === 'preset' ? e.params.release : undefined; if (r > maxRelease) maxRelease = r; }
  const total = Math.max(0.05, perfSeconds + (tail ? maxRelease / 1000 + 0.3 : 0.01));
  if (total > MAX_OFFLINE_SECONDS + 3600) throw new Error('Session too long to render.');
  const frames = Math.ceil(total * sampleRate);
  const ctx = new C(channels, frames, sampleRate);
  const out = createOutput(ctx, { analysers: false, dry });
  out.master.gain.value = P.volume / 100 * 0.8;
  const eng = createEngine(ctx, out.input, () => P, { offline: true, partialFilter });
  let applied = 0;
  const apply = e => {
    applied++;
    switch (e.type) {
      case 'noteOn': eng.noteOn(e.note, e.vel); break;
      case 'noteOff': eng.noteOff(e.note, e.forced ? { force: true, fast: e.src !== 'end' } : {}); break;
      case 'sustain': eng.setSustain(e.on); break;
      case 'bend': eng.setBend(e.value); break;
      case 'expression': out.expr.gain.setTargetAtTime(e.value, ctx.currentTime, 0.02); break;
      case 'monitor': out.setMono(e.mono); break;
      case 'panic': eng.stopAll(); break;
      case 'params': case 'preset': {
        const set = e.type === 'params' ? e.set : e.params;
        Object.assign(P, set);
        if ('volume' in set) out.master.gain.setTargetAtTime(P.volume / 100 * 0.8, ctx.currentTime, 0.025);
        eng.update(); break;
      }
      default: applied--; // pause/resume/transport/cc/end: informational
    }
  };
  // Group events by render quantum (128 frames); suspend() resolves at the start of that quantum.
  const Q = 128, groups = new Map();
  for (const e of session.events) {
    const q = Math.floor(e.frame / session.sampleRate * sampleRate / Q) * Q;
    if (!groups.has(q)) groups.set(q, []);
    groups.get(q).push(e);
  }
  // At the end of the performance, release anything still sounding (e.g. held by the sustain pedal)
  // so the rendered tail is the natural release.
  const end = Math.floor(perfSeconds * sampleRate / Q) * Q;
  if (tail && end < frames) {
    if (!groups.has(end)) groups.set(end, []);
    groups.get(end).push({ type: '_releaseAll' });
  }
  const run = evs => evs.forEach(e => {
    if (e.type === '_releaseAll') { eng.setSustain(false); for (const n of Array.from(eng.voices.keys())) eng.noteOff(n, { force: true }); }
    else apply(e);
  });
  for (const [q, evs] of groups) {
    if (q === 0) { run(evs); continue; }
    if (q >= frames) continue;
    ctx.suspend(q / sampleRate).then(() => { if (!signal?.aborted) run(evs); ctx.resume(); });
  }
  const buf = await ctx.startRendering();
  if (signal?.aborted) throw new DOMException('Rendering cancelled', 'AbortError');
  const chans = []; for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c).slice());
  return { channels: chans, sampleRate, seconds: buf.length / sampleRate, applied, quantumMs: 128 / sampleRate * 1000 };
}
