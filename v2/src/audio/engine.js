// RIEMANN additive engine. Works with a live AudioContext or an OfflineAudioContext.
import {
  bank, weights, bankScale, phaseOf, pans, MOTION_GROUPS, motionGroupOf, motionRate, motionPhase, motionAmount,
} from '../math/mapping.js';

export const ENGINE_VERSION = '2.0.0';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Spatial settings in engine units from flat params. */
export function spatialOf(P) {
  return {
    mode: P.spMode, width: P.spWidth / 100, center: P.spCenter / 100, rate: P.spRate,
    depth: P.spDepth / 100, random: P.spRandom / 100, bassHz: P.spBass, seed: P.spSeed >>> 0,
  };
}

/**
 * createEngine(ctx, destination, getParams, { offline })
 * getParams() returns the flat parameter object (see presets.js PARAMS) plus maxVoices and, for live playback,
 * the performance limits limitPerVoice / limitTotal (partials). partialFilter(i, d) → false silences a partial
 * (used by stem export; every partial keeps its common-normalised amplitude). onSteal(note) reports voice stealing.
 * Signal path per partial: Oscillator → Gain (amplitude) → StereoPanner (equal power) → voice envelope → bus (×√2).
 * The √2 bus gain makes a centered partial exactly as loud in each channel as the 1.x mono engine.
 */
export function createEngine(ctx, destination, getParams, { offline = false, partialFilter = null, onSteal = null } = {}) {
  const sr = ctx.sampleRate;
  const bus = ctx.createGain();
  bus.gain.value = Math.SQRT2;
  bus.connect(destination);

  // Pitch bend: one constant source in cents feeds every oscillator's detune.
  const bend = ctx.createConstantSource();
  bend.offset.value = 0; bend.start();

  // Spatial motion: 8 shared sine LFOs. Phase φ_g is baked into a PeriodicWave: sin(ωt + φ).
  const lfoStart = ctx.currentTime;
  const lfos = [];
  for (let g = 0; g < MOTION_GROUPS; g++) {
    const o = ctx.createOscillator(), gain = ctx.createGain(), phi = motionPhase(g);
    o.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, Math.sin(phi)]), new Float32Array([0, Math.cos(phi)]), { disableNormalization: true }));
    o.frequency.value = 0.1; gain.gain.value = 0;
    o.connect(gain); o.start();
    lfos.push({ o, gain });
  }

  const voices = new Map(), tails = new Set(), waveCache = new Map();
  let sustain = false, disposed = false;

  function waveFor(idx, gamma, mode, seed) {
    if (mode === 'equal') return null;
    const key = mode === 'random' ? `r:${seed}:${idx}` : `p:${idx}`;
    let w = waveCache.get(key);
    if (w) return w;
    const phi = phaseOf(idx, gamma, mode, seed);
    w = ctx.createPeriodicWave(new Float32Array([0, Math.cos(phi)]), new Float32Array([0, -Math.sin(phi)]), { disableNormalization: true });
    if (waveCache.size > 4096) waveCache.clear();
    waveCache.set(key, w);
    return w;
  }

  function updateLfos(P, t = ctx.currentTime) {
    const sp = spatialOf(P), amt = motionAmount(sp);
    lfos.forEach((l, g) => {
      l.o.frequency.setTargetAtTime(motionRate(g, sp.rate), t, 0.05);
      l.gain.gain.setTargetAtTime(amt, t, 0.08);
    });
    return { sp, amt };
  }

  /** (Re)configure one voice's partials. Changes glide; oscillators keep running so phase stays continuous. */
  function sync(v, initial = false) {
    const P = getParams();
    let data = bank(P, v.note, { sampleRate: sr, a4: P.a4, bendRange: P.pbRange });
    if (P.limitPerVoice && data.length > P.limitPerVoice) data = data.slice(0, P.limitPerVoice); // disclosed in the UI
    const mode = P.weight, seed = P.seed >>> 0, t = ctx.currentTime;
    const w = weights(data, mode), scale = bankScale(w);
    const sp = spatialOf(P), pan = pans(data, sp), moving = motionAmount(sp) > 0;
    const fTau = initial ? 0.002 : 0.035, gTau = initial ? 0.002 : 0.025, pTau = initial ? 0.002 : 0.06;

    while (v.parts.length > data.length) {
      const p = v.parts.pop();
      p.g.gain.setTargetAtTime(0, t, 0.012);
      try { p.o.stop(t + 0.08); } catch { }
      if (!offline) setTimeout(() => { try { p.pn.disconnect(); if (p.group >= 0) lfos[p.group].gain.disconnect(p.pn.pan); } catch { } }, 200);
    }
    data.forEach((d, i) => {
      let p = v.parts[i];
      if (!p) {
        const o = ctx.createOscillator(), g = ctx.createGain(), pn = ctx.createStereoPanner();
        g.gain.value = 0; pn.pan.value = pan[i];
        o.connect(g); g.connect(pn); pn.connect(v.env); bend.connect(o.detune);
        o.frequency.value = clamp(d.f, 1, sr * 0.45);
        o.start(t + 0.006);
        p = { o, g, pn, idx: -1, mode: '', seed: -1, group: -1 };
        v.parts[i] = p;
      }
      if (p.mode !== mode || (mode !== 'equal' && p.idx !== d.idx) || (mode === 'random' && p.seed !== seed)) {
        const wave = waveFor(d.idx, d.gamma, mode, seed);
        if (wave) p.o.setPeriodicWave(wave); else p.o.type = 'sine';
        p.mode = mode; p.idx = d.idx; p.seed = seed;
      }
      p.o.frequency.setTargetAtTime(clamp(d.f, 1, sr * 0.45), t, fTau);
      p.g.gain.setTargetAtTime(partialFilter && !partialFilter(i, d, pan[i], data.length) ? 0 : w[i] * scale, t, gTau);
      p.pn.pan.setTargetAtTime(pan[i], t, pTau);
      // Motion groups are tied to the partial's slot, so sweeps don't reconnect anything.
      const group = moving && d.active && sp.mode !== 'mono' && !(sp.bassHz > 0 && d.f < sp.bassHz) ? motionGroupOf(i, sp.seed) : -1;
      if (group !== p.group) {
        if (p.group >= 0) try { lfos[p.group].gain.disconnect(p.pn.pan); } catch { }
        if (group >= 0) lfos[group].gain.connect(p.pn.pan);
        p.group = group;
      }
    });
  }

  function velocityGain(vel, P) {
    const s = clamp(P.velSens / 100, 0, 1), v = clamp(vel, 0, 1);
    return (1 - s) + s * v * v;
  }

  function noteOn(note, vel = 1, { at } = {}) {
    if (disposed) return null;
    const P = getParams();
    const existing = voices.get(note);
    if (existing) { existing.sustained = false; return existing; }
    const max = Math.max(1, P.maxVoices || 4);
    const need = Math.min(P.count, P.limitPerVoice || Infinity), cap = P.limitTotal || Infinity;
    // Global partial cap counts releasing voices too: free release tails first, then steal voices.
    while (tails.size && partialsInUse() + need > cap) killTail(tails.values().next().value);
    while (voices.size && (voices.size >= max || partialsInUse() + need > cap)) {
      let victim = null;
      for (const v of voices.values()) if (v.sustained) { victim = v; break; } // released-but-sustained first
      if (!victim) victim = voices.values().next().value; // then the oldest
      noteOff(victim.note, { fast: true, force: true });
      onSteal?.(victim.note);
      while (tails.size && partialsInUse() + need > cap) killTail(tails.values().next().value);
    }
    const t = at ?? ctx.currentTime;
    const env = ctx.createGain();
    env.gain.value = 0; env.connect(bus);
    const v = { note, env, parts: [], vel, sustained: false, t0: t, peak: velocityGain(vel, P), attackEnd: t + P.attack / 1000 + 0.008 };
    voices.set(note, v);
    sync(v, true);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(v.peak, v.attackEnd);
    return v;
  }

  function noteOff(note, { fast = false, force = false, at } = {}) {
    const v = voices.get(note);
    if (!v) return false;
    if (sustain && !force) { v.sustained = true; return false; }
    voices.delete(note);
    const P = getParams(), t = at ?? ctx.currentTime, r = fast ? 0.045 : P.release / 1000;
    // Anchor the release at the envelope's actual level. (Relying on cancelAndHoldAtTime made Chrome start the
    // release ramp from the end of the attack, so long-held notes dropped abruptly: a 1.x bug.)
    const level = t >= v.attackEnd ? v.peak : v.peak * Math.max(0, (t - v.t0) / (v.attackEnd - v.t0));
    if (t > ctx.currentTime + 0.001 && t < v.attackEnd) { // future release during the attack (offline scheduling)
      v.env.gain.cancelScheduledValues(v.t0 + 1e-6); v.env.gain.linearRampToValueAtTime(level, t);
    } else {
      v.env.gain.cancelScheduledValues(t); v.env.gain.setValueAtTime(level, t);
    }
    v.env.gain.linearRampToValueAtTime(0, t + r);
    for (const p of v.parts) try { p.o.stop(t + r + 0.04); } catch { }
    if (!offline) {
      tails.add(v);
      setTimeout(() => { try { v.env.disconnect(); } catch { } tails.delete(v); }, (t - ctx.currentTime + r + 0.08) * 1000);
    }
    return true;
  }

  function partialsInUse() {
    let n = 0;
    for (const v of voices.values()) n += v.parts.length;
    for (const v of tails) n += v.parts.length;
    return n;
  }
  function killTail(v) {
    const t = ctx.currentTime;
    try { v.env.gain.cancelScheduledValues(t); v.env.gain.setTargetAtTime(0, t, 0.004); } catch { }
    for (const p of v.parts) try { p.o.stop(t + 0.03); } catch { }
    tails.delete(v);
    setTimeout(() => { try { v.env.disconnect(); } catch { } }, 80);
  }

  function stopAll() {
    sustain = false;
    for (const n of Array.from(voices.keys())) noteOff(n, { fast: true, force: true });
    for (const v of tails) {
      try { v.env.gain.cancelScheduledValues(ctx.currentTime); v.env.gain.setTargetAtTime(0, ctx.currentTime, 0.01); } catch { }
    }
  }

  function setSustain(on) {
    sustain = !!on;
    if (!sustain) for (const v of Array.from(voices.values())) if (v.sustained) noteOff(v.note, { force: true });
  }

  /** norm in [−1, 1]; range from params (semitones). */
  function setBend(norm) {
    const P = getParams();
    bend.offset.setTargetAtTime(clamp(norm, -1, 1) * P.pbRange * 100, ctx.currentTime, 0.006);
  }

  function update() {
    const P = getParams();
    updateLfos(P);
    for (const v of voices.values()) sync(v);
  }

  function dispose() {
    disposed = true;
    stopAll();
    try { bend.stop(); } catch { }
    for (const l of lfos) try { l.o.stop(); } catch { }
    setTimeout(() => { try { bus.disconnect(); } catch { } }, 200);
  }

  updateLfos(getParams());

  return {
    ctx, voices, tails, lfoStart, noteOn, noteOff, stopAll, setSustain, setBend, update, dispose,
    get sustain() { return sustain; },
    partialsInUse, get releasing() { let n = 0; for (const v of tails) n += 1; return n; },
    /** Partials currently contributing to the output (active, non-zero gain) across voices. */
    contributing() { let n = 0; for (const v of voices.values()) for (const p of v.parts) if (p.g.gain.value > 1e-7) n++; return n; },
  };
}

/**
 * Output chain shared by live playback and offline rendering:
 * input(master level) → expression → compressor (skipped when dry) → [stereo | mono-sum audition] → final → destination.
 * The compressor settings are unchanged from 1.x.
 */
export function createOutput(ctx, { analysers = true, dry = false } = {}) {
  const master = ctx.createGain(), expr = ctx.createGain(), comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.knee.value = 20; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.16;
  const stereo = ctx.createGain(), monoSum = ctx.createGain(), monoGain = ctx.createGain(), final = ctx.createGain();
  monoSum.channelCount = 1; monoSum.channelCountMode = 'explicit'; monoSum.channelInterpretation = 'speakers'; // (L+R)/2
  monoGain.gain.value = 0;
  // dry = pre-master-processing (no compressor): used for stems, which must sum to the dry mix.
  const pre = dry ? expr : comp;
  master.connect(expr); if (!dry) expr.connect(comp);
  pre.connect(stereo); stereo.connect(final);
  pre.connect(monoSum); monoSum.connect(monoGain); monoGain.connect(final);
  final.connect(ctx.destination);
  const out = { input: master, master, expr, comp, final, mono: false };
  if (analysers) {
    out.analyser = ctx.createAnalyser(); out.analyser.fftSize = 2048;
    final.connect(out.analyser);
    const split = ctx.createChannelSplitter(2);
    final.connect(split);
    out.anL = ctx.createAnalyser(); out.anR = ctx.createAnalyser();
    out.anL.fftSize = out.anR.fftSize = 2048;
    split.connect(out.anL, 0); split.connect(out.anR, 1);
  }
  out.setMono = on => {
    out.mono = !!on; const t = ctx.currentTime;
    stereo.gain.setTargetAtTime(on ? 0 : 1, t, 0.02);
    monoGain.gain.setTargetAtTime(on ? 1 : 0, t, 0.02);
  };
  return out;
}
