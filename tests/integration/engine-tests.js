import { createEngine, createOutput } from '../../v2/src/audio/engine.js';
import { renderOffline, renderTimeline } from '../../v2/src/audio/offline.js';
import { heldNoteSession, validateSession } from '../../v2/src/perf/timeline.js';
import { renderStems } from '../../v2/src/perf/stems.js';
import { encodeWav } from '../../v2/src/audio/wav.js';
import { FACTORY, defaults } from '../../v2/src/presets/presets.js';
import { Z, hz, bank, weights, bankScale } from '../../v2/src/math/mapping.js';

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: String(detail) }); window.__partial = JSON.stringify(results); };
const P = (k, o = {}) => ({ ...defaults(), ...FACTORY[k].params, volume: 30, maxVoices: 4, ...o });
const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
const finite = a => a.every(Number.isFinite);
const peak = a => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
function goertzel(x, f, sr, from, n) { let s1 = 0, s2 = 0; const c = 2 * Math.cos(2 * Math.PI * f / sr); for (let i = 0; i < n; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)); const s = x[from + i] * w + c * s1 - s2; s2 = s1; s1 = s; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / n; } // Hann-windowed

// Reference: the 1.x signal path, rebuilt verbatim (osc → gain → env → master → compressor → destination, mono).
async function render1x(params, note, seconds, sr) {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr);
  const master = ctx.createGain(); master.gain.value = params.volume / 100 * 0.8;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.knee.value = 20; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.16;
  master.connect(comp); comp.connect(ctx.destination);
  const env = ctx.createGain(); env.gain.value = 0; env.connect(master);
  const data = bank(params, note, { sampleRate: sr }), w = weights(data, params.weight), scale = bankScale(w);
  data.forEach((d, i) => { const o = ctx.createOscillator(), g = ctx.createGain(); g.gain.value = 0; o.connect(g); g.connect(env); o.frequency.value = Math.min(Math.max(d.f, 1), sr * 0.45); o.start(0.006); g.gain.setTargetAtTime(w[i] * scale, 0, 0.002); o.frequency.setTargetAtTime(Math.min(Math.max(d.f, 1), sr * 0.45), 0, 0.002); });
  env.gain.setValueAtTime(0, 0); env.gain.linearRampToValueAtTime(1, params.attack / 1000 + 0.008);
  const b = await ctx.startRendering(); return [b.getChannelData(0), b.getChannelData(1)];
}

try {
  // 1. Regression: factory "First resonance" and "Slow interference" equal the 1.x engine in both channels.
  for (const k of ['pure', 'beat']) {
    const p = P(k, { pbRange: 0 });
    const ref = await render1x(p, 57, 1.5, 48000);
    const r = await renderOffline({ params: p, note: 57, seconds: 1.5, tail: false, sampleRate: 48000, channels: 2 });
    const n = Math.floor(1.4 * 48000);
    const d = Math.max(maxDiff(ref[0].subarray(0, n), r.channels[0].subarray(0, n)), maxDiff(ref[1].subarray(0, n), r.channels[1].subarray(0, n)));
    check(`1.x parity: ${FACTORY[k].name} matches the 1.x engine sample-for-sample`, d < 1e-4, 'max |diff| = ' + d.toExponential(2));
  }
  // 2. Frequencies present at exact ratios (48 kHz and true 96 kHz synthesis).
  for (const sr of [48000, 96000]) {
    const p = P('pure');
    const r = await renderOffline({ params: p, note: 57, seconds: 1.2, tail: false, sampleRate: sr, channels: 1 });
    const x = r.channels[0], from = Math.floor(0.2 * sr), n = sr;
    const exp = bank(p, 57, { sampleRate: sr }).map(d => d.f);
    const on = exp.map(f => goertzel(x, f, sr, from, n)), offB = exp.map(f => goertzel(x, f * 1.013, sr, from, n));
    const ok = on.every((m, i) => m > 20 * offB[i]);
    check(`frequencies: all 8 partials of First resonance at exact zeta ratios (${sr / 1000} kHz)`, ok, exp.map(f => f.toFixed(2)).join(', '));
  }
  // 3. Stereo: mono mode identical channels; constellation decorrelates; width 0 identical.
  {
    const mono = await renderOffline({ params: P('weighted'), note: 57, seconds: 1, tail: false, sampleRate: 48000 });
    check('stereo: Mono mode gives identical L and R', maxDiff(mono.channels[0], mono.channels[1]) < 1e-6);
    const wide = await renderOffline({ params: P('weighted', { spMode: 'constellation', spWidth: 100, spDepth: 0 }), note: 57, seconds: 1, tail: false, sampleRate: 48000 });
    const [L, R] = wide.channels; let lr = 0, ll = 0, rr = 0; for (let i = 4800; i < L.length; i++) { lr += L[i] * R[i]; ll += L[i] * L[i]; rr += R[i] * R[i]; }
    const corr = lr / Math.sqrt(ll * rr);
    check('stereo: seeded constellation at 100% width decorrelates the channels', corr < 0.95 && maxDiff(L, R) > 1e-3, 'correlation ' + corr.toFixed(3));
    const zero = await renderOffline({ params: P('weighted', { spMode: 'constellation', spWidth: 0, spDepth: 50 }), note: 57, seconds: 1, tail: false, sampleRate: 48000 });
    check('stereo: width 0 gives a centered output', maxDiff(zero.channels[0], zero.channels[1]) < 1e-6);
    const again = await renderOffline({ params: P('weighted', { spMode: 'constellation', spWidth: 100, spDepth: 0 }), note: 57, seconds: 1, tail: false, sampleRate: 48000 });
    check('stereo: the same seed reproduces the same stereo output', maxDiff(again.channels[0], L) < 1e-7 && maxDiff(again.channels[1], R) < 1e-7);
    // Equal-power: total energy stays close to mono reference (compressor in path, so allow a few %).
    const e = ch => ch.reduce((s, v) => s + v * v, 0);
    const ratio = (e(L) + e(R)) / (e(mono.channels[0]) + e(mono.channels[1]));
    check('stereo: widening keeps total energy (equal-power panning)', Math.abs(ratio - 1) < 0.06, 'energy ratio ' + ratio.toFixed(3));
    // Motion must not change pitch: partials stay at their frequency while orbiting.
    const orb = await renderOffline({ params: P('pure', { spMode: 'orbital', spWidth: 100, spDepth: 100, spRate: 2 }), note: 57, seconds: 1.2, tail: false, sampleRate: 48000, channels: 2 });
    const exp = bank(P('pure'), 57, { sampleRate: 48000 }).map(d => d.f);
    const sum = orb.channels[0].map((v, i) => v + orb.channels[1][i]);
    check('stereo: orbital motion adds no pitch modulation', exp.every(f => goertzel(sum, f, 48000, 9600, 48000) > 10 * goertzel(sum, f * 1.013, 48000, 9600, 48000)));
  }
  // 4. Mono audition equals (L+R)/2.
  {
    const sr = 48000, p = P('weighted', { spMode: 'alternate', spWidth: 100, spDepth: 0, maxVoices: 1 });
    const mk = async mono => { const ctx = new OfflineAudioContext(2, sr, sr); const out = createOutput(ctx, { analysers: false }); out.master.gain.value = 0.24; const e = createEngine(ctx, out.input, () => p, { offline: true }); if (mono) out.setMono(true); e.noteOn(57, 1, { at: 0 }); const b = await ctx.startRendering(); return [b.getChannelData(0), b.getChannelData(1)]; };
    const st = await mk(false), mo = await mk(true);
    const avg = st[0].map((v, i) => (v + st[1][i]) / 2);
    const from = 9600;
    check('mono audition: output equals (L+R)/2 of the stereo signal', maxDiff(mo[0].subarray(from), avg.subarray(from)) < 1e-4 && maxDiff(mo[0].subarray(from), mo[1].subarray(from)) < 1e-7, maxDiff(mo[0].subarray(from), avg.subarray(from)).toExponential(2));
  }
  // 5. Pitch bend moves every partial by the same ratio.
  {
    const sr = 48000, p = P('pure', { pbRange: 2, maxVoices: 1 });
    const ctx = new OfflineAudioContext(1, sr * 1.2, sr), out = createOutput(ctx, { analysers: false }); out.master.gain.value = 0.24;
    const e = createEngine(ctx, out.input, () => p, { offline: true }); e.noteOn(57, 1, { at: 0 }); e.setBend(1);
    const x = (await ctx.startRendering()).getChannelData(0);
    const exp = bank(p, 57, { sampleRate: sr, bendRange: 2 }).map(d => d.f * Math.pow(2, 2 / 12));
    check('pitch bend: +2 semitones shifts all partials by 2^(2/12)', exp.every(f => goertzel(x, f, sr, 9600, 48000) > 10 * goertzel(x, f / Math.pow(2, 2 / 12), sr, 9600, 48000)));
  }
  // 6. Velocity, sustain, release tail, no NaN, no clipping on all factory presets.
  for (const k of Object.keys(FACTORY)) {
    const r = await renderOffline({ params: P(k), note: 57, seconds: 1, tail: true, sampleRate: 48000 });
    const pk = Math.max(peak(r.channels[0]), peak(r.channels[1]));
    const tailStart = Math.floor((1 + P(k).release / 1000 + 0.1) * 48000);
    check(`factory "${FACTORY[k].name}": finite, no clipping, release tail decays to silence`, finite(r.channels[0]) && finite(r.channels[1]) && pk < 1 && peak(r.channels[0].subarray(tailStart)) < 1e-3, 'peak ' + pk.toFixed(3));
  }
  {
    const sr = 48000, p = P('pure', { velSens: 100 });
    const lvl = async v => { const r = await renderOffline({ params: p, note: 57, seconds: 0.6, tail: false, sampleRate: sr, channels: 1, velocity: v }); return peak(r.channels[0].subarray(12000)); };
    const hi = await lvl(1), lo = await lvl(0.3);
    check('velocity: softer notes are quieter at full sensitivity', lo < hi * 0.5, `peak ${lo.toFixed(3)} vs ${hi.toFixed(3)}`);
  }
  {
    const sr = 48000, p = P('pure', { maxVoices: 4 });
    const ctx = new OfflineAudioContext(1, sr * 2, sr), out = createOutput(ctx, { analysers: false }); out.master.gain.value = 0.24;
    const e = createEngine(ctx, out.input, () => p, { offline: true });
    e.noteOn(57, 1, { at: 0 }); e.setSustain(true); e.noteOff(57); // released while pedal down → keeps sounding
    const held = e.voices.has(57);
    e.noteOn(60); e.noteOn(62); e.noteOn(64); e.noteOn(65); // 5th note steals the sustained voice first
    check('sustain + voice stealing: pedal holds released notes; stealing takes the sustained voice first', held && !e.voices.has(57) && e.voices.size === 4);
    e.setSustain(false); e.stopAll();
    check('panic: stopAll leaves no voices', e.voices.size === 0);
  }
  // 7. Recorder worklet captures the output bit-exactly.
  {
    const sr = 48000, ctx = new OfflineAudioContext(2, sr, sr);
    await ctx.audioWorklet.addModule(new URL('../../v2/src/audio/recorder-worklet.js', import.meta.url));
    const out = createOutput(ctx, { analysers: false }); out.master.gain.value = 0.24;
    const p = P('weighted', { spMode: 'gradient', spWidth: 100 });
    const e = createEngine(ctx, out.input, () => p, { offline: true });
    const node = new AudioWorkletNode(ctx, 'riemann-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
    const sink = ctx.createGain(); sink.gain.value = 0; out.final.connect(node); node.connect(sink); sink.connect(ctx.destination);
    const L = [], R = []; let stopped = false;
    node.port.onmessage = m => { if (m.data.type === 'chunk') { L.push(m.data.l); R.push(m.data.r); } if (m.data.type === 'stopped') stopped = true; };
    node.port.postMessage('start'); e.noteOn(57, 1, { at: 0 });
    const b = await ctx.startRendering();
    await new Promise(r => setTimeout(r, 300));
    const cat = a => { const n = a.reduce((s, x) => s + x.length, 0), o = new Float32Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
    const cl = cat(L), cr = cat(R);
    const n = Math.min(cl.length, 40000);
    check('recording: worklet capture equals the rendered output exactly (stereo preserved)', n > 30000 && maxDiff(cl.subarray(0, n), b.getChannelData(0).subarray(0, n)) === 0 && maxDiff(cr.subarray(0, n), b.getChannelData(1).subarray(0, n)) === 0, `${cl.length} frames captured`);
  }

  // 8. Timeline replay: same as the direct offline render, deterministic, and stems reconstruct the dry mix.
  {
    const p = P('weighted');
    const held = heldNoteSession({ params: p, volume: 30, note: 57, seconds: 1, sampleRate: 48000 });
    const a = await renderTimeline(held, { sampleRate: 48000, channels: 2, tail: true });
    const b = await renderOffline({ params: p, note: 57, seconds: 1, tail: true, sampleRate: 48000, channels: 2 });
    const n = Math.min(a.channels[0].length, b.channels[0].length);
    check('timeline: held-note replay equals the direct offline render', maxDiff(a.channels[0].subarray(0, n), b.channels[0].subarray(0, n)) < 1e-6, maxDiff(a.channels[0].subarray(0, n), b.channels[0].subarray(0, n)).toExponential(2));
    // A richer performance: two notes, sustain, bend, a sweep-like parameter change, stereo motion.
    const f = t => Math.round(t * 48000);
    const perf = validateSession({ format: 'riemann-session', schema: 1, sampleRate: 48000, name: 'test', duration: f(2),
      initial: { preset: { format: 'riemann-preset', schema: 1, params: { ...P('weighted', { spMode: 'orbital', spWidth: 100, spDepth: 60, spRate: 1 }) } }, volume: 30, maxVoices: 4 },
      events: [
        { frame: 0, seq: 0, type: 'noteOn', id: 1, note: 57, vel: 1, src: 'midi' },
        { frame: f(0.3), seq: 1, type: 'sustain', on: true },
        { frame: f(0.4), seq: 2, type: 'noteOn', id: 2, note: 64, vel: 0.6, src: 'midi' },
        { frame: f(0.5), seq: 3, type: 'noteOff', id: 1, note: 57, src: 'midi' },
        { frame: f(0.8), seq: 4, type: 'params', set: { start: 400, spWidth: 60 } },
        { frame: f(1.0), seq: 5, type: 'bend', value: 0.5 },
        { frame: f(1.3), seq: 6, type: 'sustain', on: false },
        { frame: f(1.6), seq: 7, type: 'noteOff', id: 2, note: 64, src: 'midi' },
        { frame: f(2.0), seq: 8, type: 'end' }] });
    check('timeline: synthetic performance validates', perf.ok, perf.error || perf.warnings.join(' '));
    const r1 = await renderTimeline(perf.session, { sampleRate: 48000, channels: 2, tail: true });
    const r2 = await renderTimeline(perf.session, { sampleRate: 48000, channels: 2, tail: true });
    const rd = Math.max(maxDiff(r1.channels[0], r2.channels[0]), maxDiff(r1.channels[1], r2.channels[1]));
    check('timeline: replay is repeatable (two renders agree to < 1e-6)', rd < 1e-6 && r1.applied === 8, `max |diff| ${rd.toExponential(2)}, applied ${r1.applied} events`);
    const sustainHeld = peak(r1.channels[0].subarray(f(0.6), f(0.7))) > 0.01;
    const tailGone = peak(r1.channels[0].subarray(r1.channels[0].length - 2400)) < 1e-3;
    check('timeline: sustain holds released note; tail ends in silence', sustainHeld && tailGone && finite(r1.channels[0]));
    const encode = async (channels, o) => encodeWav(channels.map(c => c.slice()), o);
    for (const strategy of ['index', 'frequency', 'spatial']) {
      const st = await renderStems(perf.session, { groups: 8, strategy, sampleRate: 48000, channels: 2, tail: true, format: 'float32' }, { renderTimeline, encode });
      check(`stems (${strategy}, 8 groups): Σ stems equals the dry mix before quantisation (< −60 dB of peak)`, st.reconstructionError < 1e-3 * st.manifest.reconstruction.dryPeak && st.files.length === 11, 'max error ' + st.reconstructionError.toExponential(2) + ', dry peak ' + st.manifest.reconstruction.dryPeak.toFixed(3));
    }
    const st16 = await renderStems(perf.session, { groups: 16, strategy: 'index', sampleRate: 44100, channels: 2, tail: false, format: 'pcm24' }, { renderTimeline, encode });
    check('stems: 16 groups at 44.1 kHz align to the same frame count', new Set(st16.files.filter(x => x.name.endsWith('.wav')).map(x => x.data.length)).size === 1, st16.manifest.audio.frames + ' frames');
  }

  // 9. Release starts from the held level (1.x dropped to ~45% at note-off in Chrome).
  {
    const sr = 48000, p = P('pure', { release: 800 });
    const held = heldNoteSession({ params: p, volume: 30, note: 57, seconds: 2, sampleRate: sr });
    const r = await renderTimeline(held, { sampleRate: sr, channels: 1, tail: true });
    const x = r.channels[0], rmsW = (s, e) => Math.sqrt(x.subarray(s, e).reduce((t, v) => t + v * v, 0) / (e - s));
    const before = rmsW(1.9 * sr, 2.0 * sr), after = rmsW(2.0 * sr, 2.05 * sr), mid = rmsW(2.38 * sr, 2.42 * sr);
    check('release: fades from the held level (no drop at note-off), half level mid-release', after > 0.9 * before && Math.abs(mid / before - 0.5) < 0.08, `before ${before.toFixed(4)} after ${after.toFixed(4)} mid ${mid.toFixed(4)}`);
  }
} catch (err) { check('test harness', false, err && err.stack || err); }
document.getElementById('out').textContent = JSON.stringify(results, null, 1);
document.title = 'DONE';
