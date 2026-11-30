// RIEMANN 2.0 user interface. Keeps every 1.x behaviour; adds stereo, MIDI, recording and presets.
import { Z, bank, pans, hz, noteName, motionAmount, motionGroupOf, motionRate, motionPhase, MOTION_GROUPS } from './math/mapping.js';
import { DATASET_ID } from './math/zeta-zeros.js';
import { createEngine, createOutput, spatialOf, ENGINE_VERSION } from './audio/engine.js';
import { APP_VERSION } from './version.js';
import { LiveRecorder, encodeInWorker, RECORD_LIMIT_SECONDS, isMobile } from './audio/recording.js';
import { renderOffline, renderTimeline } from './audio/offline.js';
import { profileFor, effectiveLimits, BENCH_SIZES } from './audio/profiles.js';
import { runBenchmark } from './audio/benchmark.js';
import { qrMatrix, qrPixels, qrScale, qrSvg } from './share/qr.js';
import { makeZip } from './share/zip.js';
import { TimelineRecorder, validateSession, heldNoteSession, describeSession, DATASET_SHA256 } from './perf/timeline.js';
import { sessionToSmf } from './perf/smf.js';
import { renderStems, estimateStemBytes, STEM_MEMORY_LIMIT } from './perf/stems.js';
import { wavFileName, FORMATS } from './audio/wav.js';
import { createMidi, midiSupported, loadCcMap, saveCcMap, resetCcMap } from './midi/midi.js';
import { FACTORY, PARAMS, defaults, makePreset, validatePreset, shareUrl, presetFromHash, library, session, favorites, recent } from './presets/presets.js';

const $ = id => document.getElementById(id), num = id => Number($(id).value), clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ---------------- state ---------------- */
let ac = null, out = null, engine = null, recorder = null;
let octave = 3, lastNote = 57, hold = false, timer = null, bounce = 1, drone = false, droneNote = 57, pending = 0;
let activeFactory = 'pure', currentLibId = null, ccMap = loadCcMap(), learning = false, learnTarget = null;
const pointerNotes = new Map(), heldKeys = new Map(), wanted = new Set();
const touchDevice = navigator.maxTouchPoints > 0 || isMobile();
const pref = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };
let profileKey = ['auto', 'mobile', 'studio', 'experimental'].includes(pref.get('riemann.profile')) ? pref.get('riemann.profile') : 'auto';
let limits = null, tl = null, perfSession = null, replay = null, renderBusy = '';
const errors = [], logError = (where, e) => { errors.push(`${new Date().toISOString().slice(11, 19)} ${where}: ${String(e && e.message || e).slice(0, 160)}`); if (errors.length > 10) errors.shift(); };
window.addEventListener('error', e => logError('error', e.message));
window.addEventListener('unhandledrejection', e => logError('promise', e.reason));

/* ---------------- parameters <-> DOM ---------------- */
const LOG = { min: 0.01, max: 10 };
const rateFromSlider = x => LOG.min * Math.pow(LOG.max / LOG.min, x / 1000);
const sliderFromRate = r => Math.round(1000 * Math.log(r / LOG.min) / Math.log(LOG.max / LOG.min));
const TUNING_KEYS = ['a4', 'pbRange', 'velSens'];

function getParams() {
  const p = {};
  for (const k of Object.keys(PARAMS)) {
    if (k === 'spRate') { p[k] = Math.round(rateFromSlider(num('spRate')) * 1e4) / 1e4; continue; }
    const el = $(k), s = PARAMS[k];
    p[k] = s.type === 'enum' ? el.value : Number(el.value);
    if (s.type !== 'enum' && !Number.isFinite(p[k])) p[k] = s.def;
  }
  p.start = clamp(p.start, 1, Z.length - p.count + 1);
  p.volume = num('volume');
  p.maxVoices = num('maxVoices');
  return p;
}
/** Requested parameters plus the live performance limits (engine only). */
function computeLimits() { limits = effectiveLimits({ count: num('count'), maxVoices: num('maxVoices') }, profileFor(profileKey, touchDevice)); return limits; }
function getLiveParams() {
  const p = getParams(), l = limits || computeLimits();
  p.maxVoices = l.poly; p.limitPerVoice = l.perVoice; p.limitTotal = l.total;
  return p;
}

function applyParams(p, { includeTuning = true } = {}) {
  if (p.count !== undefined) { $('count').value = p.count; $('start').max = Z.length - p.count + 1; $('startExact').max = $('start').max; }
  for (const k of Object.keys(PARAMS)) {
    if (k === 'count' || p[k] === undefined) continue;
    if (!includeTuning && TUNING_KEYS.includes(k)) continue;
    if (k === 'spRate') { $('spRate').value = sliderFromRate(p.spRate); continue; }
    $(k).value = String(p[k]);
  }
}

const currentName = () => $('presetName').value.trim() || (activeFactory ? FACTORY[activeFactory].name : 'Untitled');

/* ---------------- labels + redraw ---------------- */
const SP_INFO = {
  mono: 'Mono keeps every partial centered: the original sonification.',
  alternate: 'Odd-numbered zeros lean left, even-numbered zeros lean right.',
  gradient: 'Partials spread from left (lowest) to right (highest frequency).',
  constellation: 'Each zero gets a fixed pseudo-random position from the spatial seed. Same seed, same sky.',
  orbital: 'Partials gather near the center and orbit in eight groups at slightly different rates. Raise motion depth for wider orbits.',
  gaps: 'Creative mapping: zeros followed by a wider-than-average gap lean right, narrower lean left. Not a mathematical result.',
  clusters: 'Runs of four adjacent zeros share a position, forming spatial clusters.',
};

function sync() {
  const c = num('count');
  $('start').max = Z.length - c + 1;
  $('start').value = clamp(num('start'), 1, Z.length - c + 1);
  $('startExact').max = $('start').max; $('startExact').value = num('start');
  $('countVal').textContent = c;
  $('startVal').textContent = num('start').toLocaleString();
  $('stretchVal').textContent = num('stretch').toFixed(2) + '×';
  $('blendVal').textContent = num('blend') + '%';
  $('attackVal').textContent = num('attack') + ' ms';
  $('releaseVal').textContent = num('release') + ' ms';
  $('volumeVal').textContent = num('volume') + '%';
  $('speedVal').textContent = num('speed') + ' ms';
  $('strideVal').textContent = num('stride');
  $('blend').disabled = $('mapping').value !== 'hybrid';
  $('mapInfo').textContent = {
    local: 'The first selected zero becomes the played note. Ratios are exact at spread 1.00×.',
    global: 'Zero 1 is always the played pitch reference. High windows may exceed the audible band.',
    fold: 'Octave displacement folds every partial into the octave above the played note.',
    hybrid: 'Interpolates in log frequency between zeta ratios and integer harmonics.',
  }[$('mapping').value];
  const P = getParams();
  $('spWidthVal').textContent = P.spWidth + '%';
  $('spCenterVal').textContent = P.spCenter === 0 ? 'C' : (P.spCenter < 0 ? 'L' + (-P.spCenter) : 'R' + P.spCenter);
  $('spRandomVal').textContent = P.spRandom + '%';
  $('spRateVal').textContent = P.spRate.toFixed(P.spRate < 1 ? 2 : 1) + ' Hz';
  $('spDepthVal').textContent = P.spDepth + '%';
  $('spBassVal').textContent = P.spBass ? P.spBass + ' Hz' : 'Off';
  $('spInfo').textContent = SP_INFO[P.spMode];
  ['spWidth', 'spCenter', 'spRandom', 'spRate', 'spDepth', 'spBass', 'spSeed'].forEach(id => { $(id).disabled = P.spMode === 'mono' && id !== 'spCenter'; });
  $('velSensVal').textContent = P.velSens + '%';
  $('pbRangeVal').textContent = '±' + P.pbRange + ' st';
  $('a4Val').textContent = P.a4 + ' Hz';
  $('offSecondsVal').textContent = num('offSeconds') + ' s';
  computeLimits(); renderIndicators(P); renderStemEstimate();
  if (out) out.master.gain.setTargetAtTime(num('volume') / 100 * 0.8, ac.currentTime, 0.025);
  renderSpectrum(); renderField(true);
}

function update() { sync(); if (engine) engine.update(); tl?.params(getParams(), num('volume')); saveSessionSoon(); }
function queue() { if (!pending) pending = requestAnimationFrame(() => { pending = 0; update(); }); }

/* ---------------- audio start (Safari-safe, unchanged sequence from 1.x) ---------------- */
let interruptions = 0, audioWasRunning = false;
function audioStatus() {
  if (!ac) return;
  const running = ac.state === 'running';
  $('enable').textContent = running ? 'Audio enabled' : 'Enable / retry audio';
  $('status').textContent = 'Audio ' + ac.state + ' · ' + (ac.sampleRate / 1000).toFixed(1) + ' kHz';
  $('recRate').textContent = (ac.sampleRate / 1000).toFixed(1) + ' kHz';
}
function unlockPulse() { const src = ac.createBufferSource(); src.buffer = ac.createBuffer(1, 1, ac.sampleRate); src.connect(ac.destination); src.start(0); }
async function audio() {
  if (!ac || ac.state === 'closed') {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) throw Error('Web Audio unavailable in this viewer. Open the page in a current browser.');
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { }
    ac = new C();
    out = createOutput(ac);
    out.master.gain.value = num('volume') / 100 * 0.8;
    engine = createEngine(ac, out.input, getLiveParams, { onSteal: n => tl?.noteOff(n, 'steal', true) });
    ac.onstatechange = () => {
      audioStatus();
      if (ac.state === 'interrupted' || (ac.state === 'suspended' && audioWasRunning)) { interruptions++; $('status').textContent = 'Audio was interrupted (another app, a call or the system). Tap Enable audio to resume.'; }
      audioWasRunning = ac.state === 'running';
    };
    recorder = null;
  }
  if (ac.state !== 'running') {
    const result = ac.resume(); unlockPulse();
    await Promise.race([result, new Promise((_, reject) => setTimeout(() => reject(Error('Audio permission timed out. Tap Enable audio again.')), 2000))]);
  }
  audioStatus();
  if (ac.state !== 'running') throw Error('Audio ' + ac.state + '. Tap Enable audio again.');
  return ac;
}
async function testTone() {
  await audio();
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
  o.frequency.value = 440; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12, t + 0.03); g.gain.setValueAtTime(0.12, t + 0.38); g.gain.linearRampToValueAtTime(0, t + 0.48);
  o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 0.5);
  $('status').textContent = 'Playing 440 Hz test tone · check media volume';
  o.onended = () => audioStatus();
}

/* ---------------- notes ---------------- */
async function on(note, vel = 1, src = 'touch', ch) {
  wanted.add(note); lastNote = note; renderSpectrum(); renderField(true);
  await audio();
  if (!wanted.has(note) || engine.voices.has(note)) return;
  engine.noteOn(note, vel); tl?.noteOn(note, vel, src, ch); mark();
}
function off(note, fast = false, force = false) {
  wanted.delete(note);
  if (!engine) return;
  const had = engine.voices.has(note);
  engine.noteOff(note, { fast, force });
  if (had && !engine.voices.has(note)) tl?.noteOff(note, 'off', force); // only when the voice really released (not held by the pedal)
  else if (had && !force) tl?.noteOff(note, 'off'); // released key while the pedal sustains: replay applies the same pedal logic
  mark();
}
function mark() {
  document.querySelectorAll('.key').forEach(k => k.classList.toggle('on', !!engine && engine.voices.has(Number(k.dataset.note))));
  const n = engine ? engine.voices.size : 0;
  $('voiceInfo').textContent = n + ' active voice' + (n === 1 ? '' : 's');
}
function stopAll() {
  if (timer) stopSweep();
  drone = false; $('drone').textContent = 'Start drone'; $('drone').classList.remove('active');
  midi.releaseAll('panic');
  if (engine) { for (const n of engine.voices.keys()) tl?.noteOff(n, 'panic', true); tl?.push('panic'); engine.stopAll(); engine.setBend(0); }
  pointerNotes.clear(); heldKeys.clear(); wanted.clear(); mark();
}
function releasePerformance(reason) { // MIDI CC123, device loss, hidden tab: release played notes, keep drone/hold
  if (!engine) return;
  engine.setSustain(false);
  for (const n of Array.from(engine.voices.keys())) if (!(drone && n === droneNote) && !hold) off(n, false, true);
  mark();
}

/* ---------------- sweep ---------------- */
function setStart(v) { $('start').value = clamp(Math.round(v), 1, Number($('start').max)); update(); }
function stopSweep() { if (timer) tl?.push('transport', { sweep: false }); clearInterval(timer); timer = null; $('sweep').textContent = 'Start spectral sweep'; $('sweep').classList.remove('active'); }
function sweepStep() {
  const dir = $('direction').value, max = Number($('start').max);
  const d = dir === 'bounce' ? bounce : Number(dir);
  let v = num('start') + d * num('stride');
  if (v > max || v < 1) { if (dir === 'bounce') { bounce *= -1; v = clamp(v, 1, max); } else v = v > max ? 1 : max; }
  setStart(v);
}
function startSweep() { if (timer) clearInterval(timer); else tl?.push('transport', { sweep: true }); timer = setInterval(sweepStep, num('speed')); $('sweep').textContent = 'Stop spectral sweep'; $('sweep').classList.add('active'); }

/* ---------------- keyboard ---------------- */
function keyboard() {
  const k = $('keys'); k.innerHTML = ''; let white = 0;
  for (let i = 0; i < 24; i++) {
    const midi = (octave + 1) * 12 + i, black = [1, 3, 6, 8, 10].includes(i % 12), b = document.createElement('button');
    b.className = 'key' + (black ? ' black' : ''); b.dataset.note = midi; b.setAttribute('aria-label', noteName(midi));
    b.innerHTML = '<span>' + noteName(midi) + '</span>';
    if (black) b.style.left = (white / 14 * 100) + '%'; else white++;
    k.appendChild(b);
  }
  $('octLabel').textContent = 'C' + octave + '–B' + (octave + 1); mark();
}
function trigger(n, src = 'touch') { if (hold && engine && engine.voices.has(n)) off(n); else on(n, 1, src).catch(e => $('status').textContent = e.message); }
['contextmenu', 'selectstart', 'dragstart'].forEach(t => $('keys').addEventListener(t, e => e.preventDefault()));
$('keys').addEventListener('touchstart', e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
$('keys').addEventListener('pointerdown', e => {
  const k = e.target.closest('.key'); if (!k) return;
  e.preventDefault(); const n = Number(k.dataset.note);
  pointerNotes.set(e.pointerId, n);
  try { k.setPointerCapture(e.pointerId); } catch { }
  trigger(n);
});
// Slide: while a mouse button or finger is down, moving onto another key plays that key and releases the previous one.
// Pointer capture keeps events on the first key, so the key under the pointer is found by position.
const heldByPointer = n => { for (const v of pointerNotes.values()) if (v === n) return true; return false; };
$('keys').addEventListener('pointermove', e => {
  const cur = pointerNotes.get(e.pointerId); if (cur === undefined) return;
  if (e.pointerType === 'mouse' && !(e.buttons & 1)) return;
  const el = document.elementFromPoint(e.clientX, e.clientY), k = el && el.closest ? el.closest('#keys .key') : null;
  if (!k) return; // off the keys or in a gap: keep the current note
  const n = Number(k.dataset.note); if (n === cur) return;
  pointerNotes.set(e.pointerId, n);
  if (!hold && !(drone && cur === droneNote) && !heldByPointer(cur)) off(cur); // with Hold on, slid-over notes stay latched
  if (!(engine && engine.voices.has(n))) on(n, 1, 'touch').catch(err => $('status').textContent = err.message);
});
function pointerUp(e) { const n = pointerNotes.get(e.pointerId); if (n !== undefined) { pointerNotes.delete(e.pointerId); if (!hold && !(drone && n === droneNote) && !heldByPointer(n)) off(n); } }
window.addEventListener('pointerup', pointerUp); window.addEventListener('pointercancel', pointerUp);
const computer = 'awsedftgyhujkolp;';
window.addEventListener('keydown', e => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  const i = computer.indexOf(e.key.toLowerCase()); if (i < 0) return;
  e.preventDefault(); const n = (octave + 1) * 12 + i; heldKeys.set(e.key, n); trigger(n, 'key');
});
window.addEventListener('keyup', e => { const n = heldKeys.get(e.key); if (n !== undefined) { heldKeys.delete(e.key); if (!hold && !(drone && n === droneNote)) off(n); } });
window.addEventListener('blur', () => {
  for (const n of heldKeys.values()) if (!hold && !(drone && n === droneNote)) off(n);
  for (const n of pointerNotes.values()) if (!hold && !(drone && n === droneNote)) off(n);
  heldKeys.clear(); pointerNotes.clear();
});
document.addEventListener('visibilitychange', () => { if (document.hidden) { midi.releaseAll('hidden'); releasePerformance('hidden'); } });

/* ---------------- canvases ---------------- */
function setupCanvas(c) {
  const r = c.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const x = c.getContext('2d'); x.setTransform(d, 0, 0, d, 0, 0);
  return { x, w: w / d, h: h / d };
}
const bankNow = () => { const P = getParams(); return { P, d: bank(P, lastNote, { sampleRate: ac ? ac.sampleRate : 0, a4: P.a4, bendRange: P.pbRange }) }; };
function renderSpectrum() {
  const { P, d } = bankNow(), a = d.filter(p => p.active).sort((a, b) => a.f - b.f), { x, w, h } = setupCanvas($('spectrum'));
  x.clearRect(0, 0, w, h);
  const left = 24, right = w - 14, top = 10, bot = h - 25, pos = f => left + Math.log(f / 20) / Math.log(1000) * (right - left);
  x.font = '10px system-ui'; x.fillStyle = '#92a5b5';
  for (const f of [20, 100, 1000, 10000, 20000]) {
    const px = pos(f); x.strokeStyle = '#263747'; x.beginPath(); x.moveTo(px, top); x.lineTo(px, bot); x.stroke();
    x.textAlign = f === 20 ? 'left' : f === 20000 ? 'right' : 'center'; x.fillText(f >= 1000 ? (f / 1000) + 'k' : f, px, h - 8);
  }
  for (const p of a) {
    const hh = P.weight === 'prime' ? (bot - top) * Z[P.start - 1] / p.gamma : bot - top;
    x.strokeStyle = '#6ce1ce'; x.globalAlpha = 0.72; x.beginPath(); x.moveTo(pos(p.f), bot); x.lineTo(pos(p.f), bot - Math.max(2, hh)); x.stroke();
  }
  x.globalAlpha = 1;
  let gap = Infinity; for (let i = 1; i < a.length; i++) gap = Math.min(gap, a[i].f - a[i - 1].f);
  $('windowMetric').textContent = P.start.toLocaleString() + '–' + (P.start + P.count - 1).toLocaleString();
  $('partialsMetric').textContent = d.length + ' / ' + a.length;
  $('noteMetric').textContent = noteName(lastNote);
  $('gapMetric').textContent = isFinite(gap) ? gap.toFixed(2) + ' Hz' : '—';
  $('rangeInfo').textContent = a.length ? 'Audible bank: ' + a[0].f.toFixed(2) + '–' + a[a.length - 1].f.toFixed(2) + ' Hz. ' + (d.length - a.length) + ' partials outside the playback range (muted, not retuned).' : 'No partials in playback range. Try a lower note or window anchoring.';
}
let fieldStatic = null;
function renderField(rebuild = false) {
  if (rebuild || !fieldStatic) {
    const { P, d } = bankNow(), sp = spatialOf(P);
    fieldStatic = { sp, amt: motionAmount(sp), d, pan: pans(d, sp) };
  }
  const { sp, amt, d, pan } = fieldStatic, { x, w, h } = setupCanvas($('field'));
  x.clearRect(0, 0, w, h);
  const pad = 14, X = p => pad + (p + 1) / 2 * (w - 2 * pad), Y = f => h - 12 - Math.log(Math.max(20, f) / 20) / Math.log(1000) * (h - 24);
  x.strokeStyle = '#263747'; x.beginPath(); x.moveTo(X(0), 6); x.lineTo(X(0), h - 6); x.stroke();
  x.font = '10px system-ui'; x.fillStyle = '#92a5b5'; x.textAlign = 'left'; x.fillText('L', 2, h / 2); x.textAlign = 'right'; x.fillText('R', w - 2, h / 2);
  const t = ac && engine ? ac.currentTime - engine.lfoStart : 0;
  d.forEach((p, i) => {
    if (!p.active) return;
    let q = pan[i];
    const moving = amt > 0 && sp.mode !== 'mono' && !(sp.bassHz > 0 && p.f < sp.bassHz);
    if (moving) { const g = motionGroupOf(i, sp.seed); q = clamp(q + amt * Math.sin(2 * Math.PI * motionRate(g, sp.rate) * t + motionPhase(g)), -1, 1); }
    x.fillStyle = moving ? '#f0c477' : '#6ce1ce'; x.globalAlpha = 0.85;
    x.beginPath(); x.arc(X(q), Y(p.f), 2.4, 0, Math.PI * 2); x.fill();
  });
  x.globalAlpha = 1;
}

/* ---------------- animation: waveform, meters, field motion ---------------- */
const waveData = new Float32Array(2048), lData = new Float32Array(2048), rData = new Float32Array(2048);
let peakHoldL = 0, peakHoldR = 0, lastSlow = 0;
const dbfs = v => v > 1e-6 ? 20 * Math.log10(v) : -Infinity;
function frame(now) {
  const { x, w, h } = setupCanvas($('wave'));
  x.clearRect(0, 0, w, h); x.strokeStyle = '#263747'; x.beginPath(); x.moveTo(0, h / 2); x.lineTo(w, h / 2); x.stroke();
  if (out) out.analyser.getFloatTimeDomainData(waveData);
  x.strokeStyle = '#6ce1ce'; x.lineWidth = 1.3; x.beginPath();
  for (let i = 0; i < waveData.length; i += 2) { const px = i / (waveData.length - 1) * w, py = h / 2 - waveData[i] * h * 0.46; if (i === 0) x.moveTo(px, py); else x.lineTo(px, py); }
  x.stroke();
  if (out) {
    out.anL.getFloatTimeDomainData(lData); out.anR.getFloatTimeDomainData(rData);
    let pl = 0, pr = 0, lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < lData.length; i++) { const a = lData[i], b = rData[i]; pl = Math.max(pl, Math.abs(a)); pr = Math.max(pr, Math.abs(b)); lr += a * b; ll += a * a; rr += b * b; }
    peakHoldL = Math.max(pl, peakHoldL * 0.95); peakHoldR = Math.max(pr, peakHoldR * 0.95);
    const pct = v => clamp((dbfs(v) + 60) / 60, 0, 1) * 100 + '%';
    $('meterL').style.width = pct(pl); $('meterR').style.width = pct(pr);
    if (now - lastSlow > 250) {
      lastSlow = now;
      const fmt = v => { const d = dbfs(v); return d === -Infinity ? '−∞' : (d > -0.05 ? '0.0' : d.toFixed(1)); };
      $('peakL').textContent = fmt(peakHoldL); $('peakR').textContent = fmt(peakHoldR);
      $('corr').textContent = ll > 1e-9 && rr > 1e-9 ? (lr / Math.sqrt(ll * rr)).toFixed(2) : '—';
      if (engine) $('contribMetric').textContent = engine.contributing();
    }
  }
  if (fieldStatic && fieldStatic.amt > 0) renderField(false);
  requestAnimationFrame(frame);
}

/* ---------------- factory presets + library ---------------- */
function preset(k) {
  const f = FACTORY[k];
  applyParams(f.params, { includeTuning: false });
  activeFactory = k; currentLibId = null;
  $('presetName').value = ''; $('library').value = '';
  $('presetInfo').textContent = f.info;
  document.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === k));
  tl?.preset(f.name, 'factory:' + k, getParams()); recent.push('factory:' + k, makePreset(getParams(), { name: f.name }));
  clearHash(); update(); if (timer) startSweep(); refreshLibrary();
}
function loadPresetDoc(p, info, ref = '') {
  applyParams(p.params);
  tl?.preset(p.name, ref, getParams());
  if (ref !== 'session') recent.push(ref, p);
  activeFactory = null;
  document.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('active'));
  $('presetName').value = p.name || '';
  $('presetInfo').textContent = info;
  update(); if (timer) startSweep(); refreshLibrary();
}
/** Library select with groups: Favourites, My presets, Imported, Recently used, Factory. */
const currentRef = () => activeFactory ? 'factory:' + activeFactory : currentLibId ? 'lib:' + currentLibId : null;
function refreshLibrary() {
  const sel = $('library'), items = library.list(), byId = new Map(items.map(i => [i.id, i]));
  sel.innerHTML = '';
  const add = (parent, value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; parent.appendChild(o); };
  add(sel, '', 'Sound library…');
  const group = (label, rows) => { if (!rows.length) return; const g = document.createElement('optgroup'); g.label = label; rows.forEach(([v, t]) => add(g, v, t)); sel.appendChild(g); };
  const name = ref => ref.startsWith('factory:') ? FACTORY[ref.slice(8)]?.name : byId.get(ref.slice(4))?.preset.name;
  group('★ Favourites', favorites.list().filter(name).map(r => [r, name(r)]));
  const mine = items.filter(i => i.origin === 'saved').sort((a, b) => a.preset.name.localeCompare(b.preset.name));
  group('My presets', mine.map(i => ['lib:' + i.id, i.preset.name]));
  const imported = items.filter(i => i.origin === 'imported').sort((a, b) => b.updated - a.updated);
  group('Imported', imported.map(i => ['lib:' + i.id, i.preset.name]));
  group('Recently used', recent.list().map((r, i) => ['recent:' + i, r.preset.name]));
  group('Factory', Object.entries(FACTORY).map(([k, f]) => ['factory:' + k, f.name]));
  const ref = currentRef();
  sel.value = ref && [...sel.options].some(o => o.value === ref) ? ref : '';
  const fav = !!ref && favorites.has(ref);
  $('favorite').textContent = fav ? '★' : '☆'; $('favorite').setAttribute('aria-pressed', fav);
  $('favorite').title = $('favorite').ariaLabel = fav ? 'Remove from favourites' : 'Add to favourites';
}
function msg(id, text, kind = '') { const el = $(id); el.textContent = text; el.className = 'msg' + (kind ? ' ' + kind : ''); }
function banner(text, kind = '') { $('bannerText').textContent = text; $('banner').className = 'banner show' + (kind ? ' ' + kind : ''); }
function clearHash() { if (location.hash) history.replaceState(null, '', location.pathname + location.search); }
let sessionTimer = 0;
function saveSessionSoon() { clearTimeout(sessionTimer); sessionTimer = setTimeout(() => session.save(makePreset(getParams(), { name: currentName() })), 800); }

$('library').addEventListener('change', () => {
  const v = $('library').value; if (!v) return;
  if (v.startsWith('factory:')) { preset(v.slice(8)); }
  else if (v.startsWith('lib:')) {
    const it = library.list().find(x => x.id === v.slice(4)); if (!it) return;
    currentLibId = it.id; loadPresetDoc(it.preset, `Loaded “${it.preset.name}” from your library.`, 'lib:' + it.id); clearHash();
  } else if (v.startsWith('recent:')) {
    const r = recent.list()[Number(v.slice(7))]; if (!r) return;
    if (r.ref.startsWith('factory:') && FACTORY[r.ref.slice(8)]) preset(r.ref.slice(8));
    else { currentLibId = r.ref.startsWith('lib:') ? r.ref.slice(4) : null; loadPresetDoc(r.preset, `Loaded “${r.preset.name}” from recently used.`, r.ref); clearHash(); }
  }
  msg('libraryMsg', '');
});
$('favorite').onclick = () => {
  const ref = currentRef();
  if (!ref) return msg('libraryMsg', 'Save this sound first, then star it.', 'warn');
  const on = favorites.toggle(ref); refreshLibrary(); msg('libraryMsg', on ? 'Added to favourites.' : 'Removed from favourites.', 'ok');
};
function saveToLibrary(asNew) {
  const name = $('presetName').value.trim() || currentName();
  const id = library.save(makePreset(getParams(), { name }), asNew ? null : currentLibId);
  if (!id) return msg('libraryMsg', 'Could not save: this browser is blocking local storage (private mode?).', 'err');
  currentLibId = id; activeFactory = null; $('presetName').value = name; refreshLibrary();
  msg('libraryMsg', `Saved “${name}” in this browser.`, 'ok');
}
$('libSave').onclick = () => saveToLibrary(false);
$('libSaveNew').onclick = () => saveToLibrary(true);
$('libRename').onclick = () => {
  if (!currentLibId) return msg('libraryMsg', 'Choose a saved sound first, then type the new name.', 'warn');
  const name = $('presetName').value.trim(); if (!name) return msg('libraryMsg', 'Type the new name in the name box.', 'warn');
  library.rename(currentLibId, name); refreshLibrary(); msg('libraryMsg', `Renamed to “${name}”.`, 'ok');
};
let deleteArmed = 0;
$('libDelete').onclick = () => {
  if (!currentLibId) return msg('libraryMsg', 'Choose a saved sound to delete.', 'warn');
  if (Date.now() - deleteArmed > 3000) { deleteArmed = Date.now(); $('libDelete').textContent = 'Tap again to delete'; setTimeout(() => $('libDelete').textContent = 'Delete', 3000); return; }
  const name = $('library').selectedOptions[0]?.textContent || 'sound';
  library.remove(currentLibId); currentLibId = null; deleteArmed = 0; $('libDelete').textContent = 'Delete'; refreshLibrary();
  msg('libraryMsg', `Deleted “${name}”.`, 'ok');
};
$('shareLink').onclick = async () => {
  const p = makePreset(getParams(), { name: currentName() });
  const url = currentShareUrl(p);
  history.replaceState(null, '', url);
  const touch = navigator.maxTouchPoints > 0;
  if (navigator.share && touch) {
    try { await navigator.share({ title: 'RIEMANN · ' + p.name, text: 'A sound made from the zeros of the Riemann zeta function', url }); msg('libraryMsg', 'Shared.', 'ok'); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); msg('libraryMsg', 'Share link copied. The address bar now holds it too.', 'ok'); }
  catch { msg('libraryMsg', 'Copy this link from the address bar to share the sound.', 'warn'); }
};
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('exportJson').onclick = () => {
  const p = makePreset(getParams(), { name: currentName() });
  download(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }), `RIEMANN-${p.name.replace(/[^\w-]+/g, '-')}.json`);
  msg('libraryMsg', 'Preset JSON downloaded.', 'ok');
};
$('importJson').onclick = () => $('importFile').click();
$('importFile').onchange = async () => {
  const file = $('importFile').files[0]; $('importFile').value = '';
  if (!file) return;
  if (file.size > 65536) return msg('libraryMsg', 'That file is too large to be a RIEMANN preset.', 'err');
  let data; try { data = JSON.parse(await file.text()); } catch { return msg('libraryMsg', 'That file is not valid JSON.', 'err'); }
  const v = validatePreset(data);
  if (!v.ok) return msg('libraryMsg', v.error, 'err');
  const id = library.save(v.preset, null, { origin: 'imported' });
  currentLibId = id; loadPresetDoc(v.preset, `Imported “${v.preset.name}”.`, id ? 'lib:' + id : ''); clearHash();
  msg('libraryMsg', (id ? 'Imported and saved under Imported.' : 'Imported (could not save: storage unavailable).') + (v.warnings.length ? ' ' + v.warnings.join(' ') : ''), v.warnings.length ? 'warn' : 'ok');
};
$('resetFactory').onclick = () => {
  applyParams({ a4: 440, pbRange: 2, velSens: 70 });
  preset(activeFactory || 'pure');
  msg('libraryMsg', `Reset to the factory “${FACTORY[activeFactory].name}” sound and default tuning.`, 'ok');
};
$('bannerClose').onclick = () => { $('banner').className = 'banner'; };

function loadFromHash() {
  const r = presetFromHash(location.hash);
  if (!r) return false;
  if (!r.ok) { banner(r.error + ' Loaded the default sound instead.', 'warn'); preset('pure'); return true; }
  currentLibId = null;
  loadPresetDoc(r.preset, `Shared sound “${r.preset.name}”${r.preset.creator ? ' by ' + r.preset.creator : ''}.`, '');
  banner(`Loaded shared sound “${r.preset.name}”${r.preset.creator ? ' by ' + r.preset.creator : ''}. Tap Enable audio, then play.` + (r.warnings.length ? ' ' + r.warnings.join(' ') : ''), r.warnings.length ? 'warn' : '');
  return true;
}
window.addEventListener('hashchange', () => { if (/preset=/.test(location.hash)) loadFromHash(); });

/* ---------------- MIDI ---------------- */
let actTimer = 0;
const midi = createMidi({
  noteOn: (n, v, ch) => on(n, v, 'midi', ch).catch(e => $('status').textContent = e.message),
  noteOff: n => { if (!(drone && n === droneNote)) off(n); },
  sustain: (v, ch) => { if (engine) { engine.setSustain(v); tl?.push('sustain', { on: v, ch }); } },
  bend: (x, ch) => { if (engine) { engine.setBend(x); tl?.push('bend', { value: Math.round(x * 1e4) / 1e4, ch }); } },
  cc: (cc, v, ch) => { tl?.push('cc', { cc, value: v, ch }); applyCC(cc, v); },
  allNotesOff: reason => releasePerformance(reason),
  allSoundOff: () => stopAll(),
  status: (t, k) => msg('midiMsg', t, k === 'ok' ? 'ok' : k === 'warn' ? 'warn' : ''),
  activity: () => { $('midiDot').classList.add('on'); clearTimeout(actTimer); actTimer = setTimeout(() => $('midiDot').classList.remove('on'), 90); },
  devices: list => {
    const sel = $('midiInput'), cur = sel.value;
    sel.innerHTML = '<option value="all">All inputs</option>';
    for (const d of list) { const o = document.createElement('option'); o.value = d.id; o.textContent = d.name + (d.state === 'disconnected' ? ' (disconnected)' : ''); sel.appendChild(o); }
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : 'all';
    $('midiActivity').textContent = list.length ? list.length + ' device' + (list.length === 1 ? '' : 's') : 'No devices';
  },
});
{ const ch = $('midiChannel'); for (let c = 1; c <= 16; c++) { const o = document.createElement('option'); o.value = c; o.textContent = 'Channel ' + c; ch.appendChild(o); } }
if (!midiSupported()) msg('midiMsg', 'This browser has no Web MIDI (Safari and iOS browsers don’t). Use Chrome, Edge or Firefox on a computer for MIDI. Touch and computer keys work everywhere.', 'warn');
$('midiConnect').onclick = async () => {
  try { await audio(); } catch { }
  if (await midi.connect()) { $('midiInput').disabled = false; $('midiChannel').disabled = false; $('midiConnect').textContent = 'MIDI connected'; $('midiConnect').classList.remove('primary'); }
};
$('midiInput').onchange = () => midi.selectInput($('midiInput').value);
$('midiChannel').onchange = () => midi.selectChannel(Number($('midiChannel').value));

const controlLabel = id => id === '@expression' ? 'Expression' : (document.querySelector(`label[for="${id}"]`)?.childNodes[0]?.textContent || id).trim();
function $q(sel) { return document.querySelector(sel); }
function renderMap() {
  const entries = Object.entries(ccMap).sort((a, b) => a[0] - b[0]);
  $('mapList').innerHTML = entries.map(([cc]) => `<span data-cc="${cc}"><code>CC${cc}</code> → <span></span></span>`).join(' · ');
  entries.forEach(([cc, id]) => { $q(`#mapList [data-cc="${cc}"] > span`).textContent = controlLabel(id); });
}
function applyCC(cc, v) {
  if (learning && learnTarget) {
    for (const k of Object.keys(ccMap)) if (Number(k) === cc) delete ccMap[k];
    ccMap[cc] = learnTarget.id; saveCcMap(ccMap); renderMap();
    $('learnInfo').textContent = `CC${cc} now controls ${controlLabel(learnTarget.id)}. Touch another slider, or press MIDI Learn to finish.`;
    learnTarget.classList.remove('learn-target'); learnTarget = null; return;
  }
  const id = ccMap[cc]; if (!id) return;
  if (id === '@expression') { if (out) { out.expr.gain.setTargetAtTime(v / 127, ac.currentTime, 0.02); tl?.push('expression', { value: Math.round(v / 127 * 1e4) / 1e4 }); } return; }
  const el = $(id); if (!el || el.disabled) return;
  if (el.tagName === 'SELECT') el.selectedIndex = Math.min(el.options.length - 1, Math.floor(v / 128 * el.options.length));
  else {
    const min = Number(el.min), max = Number(el.max), step = Number(el.step) || 1;
    el.value = String(Math.round((min + (max - min) * v / 127) / step) * step);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
$('midiLearn').onclick = () => {
  learning = !learning; document.body.classList.toggle('learning', learning);
  $('midiLearn').classList.toggle('active', learning); $('midiLearn').setAttribute('aria-pressed', learning);
  if (learnTarget) { learnTarget.classList.remove('learn-target'); learnTarget = null; }
  $('learnInfo').textContent = learning ? (midi.connected ? 'Touch a slider or menu, then move a knob or fader on your controller.' : 'Connect MIDI first, then touch a slider and move a knob.') : 'MIDI Learn: press the button, touch a slider, then move a knob or fader.';
};
document.addEventListener('pointerdown', e => {
  if (!learning) return;
  const el = e.target.closest('input[type=range], select'); if (!el || !el.id || el.closest('#midiInput, #midiChannel')) return;
  if (learnTarget) learnTarget.classList.remove('learn-target');
  learnTarget = el; el.classList.add('learn-target');
  $('learnInfo').textContent = `Move a knob or fader to control ${controlLabel(el.id)}.`;
}, true);
$('midiReset').onclick = () => { ccMap = resetCcMap(); renderMap(); $('learnInfo').textContent = 'Mappings reset to defaults.'; };

/* ---------------- recording ---------------- */
let recUrl = null, lastTake = null, recTick = 0;
const fmtTime = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
{
  const lim = RECORD_LIMIT_SECONDS();
  $('recLimit').textContent = `Limit on this device: ${lim / 60} minutes (about ${Math.round(lim * 48000 * 8 / 1e6)} MB of memory at 48 kHz).`;
}
function recUi(state) {
  $('recStart').disabled = state === 'recording' || state === 'paused' || state === 'encoding';
  $('recPause').disabled = !(state === 'recording' || state === 'paused');
  $('recStop').disabled = !(state === 'recording' || state === 'paused');
  $('recPause').textContent = state === 'paused' ? 'Resume' : 'Pause';
  $('recStart').classList.toggle('active', state === 'recording');
  $('recBadge').classList.toggle('show', state === 'recording' || state === 'paused');
  $('recBadge').textContent = state === 'paused' ? '❚❚ Recording paused' : '● Recording';
}
async function encodeTake() {
  if (!lastTake) return;
  const format = $('recFormat').value;
  msg('recMsg', 'Encoding WAV…');
  const { buffer, info } = await encodeInWorker(lastTake.channels, { sampleRate: lastTake.sampleRate, format, dither: $('recDither').checked, normalize: $('recNormalize').checked });
  if (recUrl) URL.revokeObjectURL(recUrl);
  recUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  $('recPreview').src = recUrl; $('recDownload').href = recUrl;
  $('recDownload').download = wavFileName(currentName());
  $('recResult').classList.add('show');
  msg('recMsg', `${fmtTime(lastTake.seconds)} · ${(lastTake.sampleRate / 1000).toFixed(1)} kHz stereo · ${FORMATS[format].label} · ${(buffer.byteLength / 1e6).toFixed(1)} MB` + (info.gain !== 1 ? ` · normalized ${(20 * Math.log10(info.gain)).toFixed(1)} dB` : '') + (info.bad ? ` · ${info.bad} invalid samples zeroed` : ''), 'ok');
}
$('recStart').onclick = async () => {
  try {
    await audio();
    if (!LiveRecorder.supported(ac)) return msg('recMsg', 'This browser cannot record (no AudioWorklet). Use offline render instead.', 'err');
    if (!recorder) recorder = new LiveRecorder(ac, out.final, {
      onTick: s => { if (performance.now() - recTick > 200) { recTick = performance.now(); $('recTime').textContent = fmtTime(s); } },
      onLimit: () => msg('recMsg', 'Reached the recording limit for this device; recording stopped.', 'warn'),
    });
    $('recResult').classList.remove('show'); lastTake = null;
    await recorder.start(); recUi('recording'); msg('recMsg', 'Recording…');
    if ($('recEvents').checked && !tl) startTimeline();
    watchStop();
  } catch (e) { msg('recMsg', e.message, 'err'); recUi('idle'); }
};
function watchStop() { // the recorder can stop itself at the limit
  const id = setInterval(async () => {
    if (!recorder || recorder.state === 'recording' || recorder.state === 'paused') return;
    clearInterval(id);
    if (recorder.state === 'stopped' && !lastTake) { lastTake = recorder.take(); stopTimeline(); recUi('idle'); await encodeTake(); }
  }, 300);
}
$('recPause').onclick = () => { if (!recorder) return; if (recorder.state === 'recording') { recorder.pause(); tl?.pause(); recUi('paused'); msg('recMsg', 'Paused.'); } else { recorder.resume(); tl?.resume(getParams(), num('volume')); recUi('recording'); msg('recMsg', 'Recording…'); } };
$('recStop').onclick = async () => {
  if (!recorder) return;
  recUi('encoding');
  lastTake = await recorder.stop();
  stopTimeline();
  recUi('idle'); $('recTime').textContent = fmtTime(lastTake.seconds);
  if (lastTake.seconds < 0.05) { msg('recMsg', 'Nothing was recorded.', 'warn'); lastTake = null; return; }
  try { await encodeTake(); } catch (e) { msg('recMsg', 'Encoding failed: ' + e.message, 'err'); }
};
['recFormat', 'recDither', 'recNormalize'].forEach(id => $(id).addEventListener('change', () => { if (lastTake) encodeTake().catch(e => msg('recMsg', e.message, 'err')); }));
$('recDiscard').onclick = () => {
  if (recUrl) URL.revokeObjectURL(recUrl); recUrl = null; lastTake = null;
  recorder?.discard(); $('recPreview').removeAttribute('src'); $('recResult').classList.remove('show');
  $('recTime').textContent = '0:00'; msg('recMsg', 'Recording discarded.');
};

/* ---------------- offline render ---------------- */
{ const s = $('offNote'); for (let n = 24; n <= 96; n++) { const o = document.createElement('option'); o.value = n; o.textContent = noteName(n) + ' · ' + hz(n).toFixed(1) + ' Hz'; s.appendChild(o); } s.value = 57; }
let offUrl = null;
$('offRender').onclick = async () => {
  const P = getParams(), note = Number($('offNote').value), rate = Number($('offRate').value), format = $('offFormat').value;
  const seconds = num('offSeconds'), channels = Number($('offChannels').value);
  $('offRender').disabled = true; msg('offMsg', `Rendering ${seconds} s at ${rate / 1000} kHz…`);
  const t0 = performance.now();
  try {
    const r = await renderOffline({ params: P, note, seconds, tail: $('offTail').checked, sampleRate: rate, channels });
    const ms = performance.now() - t0;
    msg('offMsg', 'Encoding WAV…');
    const { buffer, info } = await encodeInWorker(r.channels, { sampleRate: rate, format, dither: true, normalize: $('offNormalize').checked });
    showOffline(buffer, wavFileName(currentName(), new Date(), `-${noteName(note).replace('♯', 's')}-${rate / 1000}k`));
    msg('offMsg', `${r.seconds.toFixed(2)} s · ${rate / 1000} kHz ${channels === 2 ? 'stereo' : 'mono'} · ${FORMATS[format].label} · rendered in ${(ms / 1000).toFixed(1)} s (${(r.seconds / (ms / 1000)).toFixed(1)}× real time)` + (info.gain !== 1 ? ` · normalized ${(20 * Math.log10(info.gain)).toFixed(1)} dB` : '') + (info.bad ? ` · ${info.bad} invalid samples zeroed` : ''), 'ok');
  } catch (e) { msg('offMsg', 'Render failed: ' + e.message, 'err'); }
  $('offRender').disabled = false;
};

/* ---------------- wiring ---------------- */
$('enable').onclick = () => testTone().catch(e => $('status').textContent = e.message);
$('testTone').onclick = () => testTone().catch(e => $('status').textContent = e.message);
for (const id of ['count', 'start', 'mapping', 'weight', 'seed', 'stretch', 'blend', 'attack', 'release', 'volume', 'stride', 'direction', 'spMode', 'spWidth', 'spCenter', 'spRate', 'spDepth', 'spRandom', 'spBass', 'spSeed', 'velSens', 'pbRange', 'a4', 'offSeconds'])
  $(id).addEventListener('input', queue);
$('spMode').addEventListener('change', () => { if ($('spMode').value === 'orbital' && num('spDepth') < 30) { $('spDepth').value = 70; queue(); } });
$('pbRange').addEventListener('input', () => engine && engine.setBend(0));
$('maxVoices').addEventListener('change', () => { update(); if (!engine) return; const max = limits.poly; while (engine.voices.size > max) off(engine.voices.keys().next().value, true, true); });
$('speed').addEventListener('input', () => { queue(); if (timer) startSweep(); });
$('startExact').addEventListener('change', () => setStart(Number($('startExact').value) || 1));
$('prev').onclick = () => setStart(num('start') - num('count'));
$('next').onclick = () => setStart(num('start') + num('count'));
$('sweep').onclick = () => timer ? stopSweep() : startSweep();
$('drone').onclick = async () => {
  if (drone) { off(droneNote); tl?.push('transport', { drone: false }); drone = false; $('drone').textContent = 'Start drone'; $('drone').classList.remove('active'); }
  else {
    droneNote = lastNote; drone = true; $('drone').textContent = 'Stop drone'; $('drone').classList.add('active');
    tl?.push('transport', { drone: true, droneNote });
    try { await on(droneNote, 1, 'drone'); } catch (e) { drone = false; $('drone').textContent = 'Start drone'; $('drone').classList.remove('active'); $('status').textContent = e.message; }
  }
};
$('panic').onclick = $('panicTop').onclick = () => { stopAll(); $('archive').pause(); };
$('hold').onclick = () => {
  hold = !hold; $('hold').classList.toggle('active', hold); $('hold').setAttribute('aria-pressed', hold); tl?.push('transport', { hold });
  if (!hold && engine) for (const n of Array.from(engine.voices.keys())) if (!(drone && n === droneNote)) off(n);
};
$('octDown').onclick = () => { octave = Math.max(1, octave - 1); keyboard(); };
$('octUp').onclick = () => { octave = Math.min(6, octave + 1); keyboard(); };
document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => preset(b.dataset.preset));
$('monoAudition').onclick = async () => {
  try { await audio(); } catch (e) { $('status').textContent = e.message; return; }
  out.setMono(!out.mono); tl?.push('monitor', { mono: out.mono });
  $('monoAudition').classList.toggle('active', out.mono); $('monoAudition').setAttribute('aria-pressed', out.mono);
  $('monoAudition').textContent = out.mono ? 'Mono audition · on' : 'Mono audition';
};
const ARCHIVE = { equal: 'assets/recordings/maximum-spectrum-equal.mp3', prime: 'assets/recordings/maximum-spectrum-prime-weighted.mp3' };
function playClip(k) { stopAll(); const a = $('archive'); a.src = ARCHIVE[k]; a.volume = 0.35; a.play().catch(e => $('status').textContent = e.message); }
$('fullEqual').onclick = () => playClip('equal');
$('fullPrime').onclick = () => playClip('prime');
$('fullStop').onclick = () => $('archive').pause();
window.addEventListener('resize', () => { renderSpectrum(); renderField(true); });

/* ---------------- QR codes ---------------- */
function currentShareUrl(p = makePreset(getParams(), { name: currentName() })) { return shareUrl(p, location.origin + location.pathname); }
let qr = null;
function showQr() {
  const url = currentShareUrl();
  try { qr = { url, m: qrMatrix(url, 'M') }; }
  catch { qr = null; $('qrInfo').textContent = 'This sound’s link is too long for a QR code. Use Share link or Export JSON instead.'; return; }
  const c = $('qrCanvas'), img = qrPixels(qr.m, 4), x = c.getContext('2d');
  c.width = img.width; c.height = img.height; x.putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  $('qrInfo').textContent = `QR version ${qr.m.version}, error correction M, ${qr.m.size}×${qr.m.size} modules, 4-module quiet zone. Encodes exactly the share link (${url.length} characters).`;
}
$('qrOpen').onclick = () => { const open = $('qrBox').classList.toggle('hidden') === false; $('qrOpen').setAttribute('aria-expanded', open); if (open) showQr(); };
$('qrClose').onclick = () => { $('qrBox').classList.add('hidden'); $('qrOpen').setAttribute('aria-expanded', false); };
$('qrPng').onclick = () => {
  if (!qr) return; const s = qrScale(qr.m, 1024), img = qrPixels(qr.m, s), c = document.createElement('canvas');
  c.width = img.width; c.height = img.height; c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  c.toBlob(b => download(b, `RIEMANN-${currentName().replace(/[^\w-]+/g, '-')}-QR.png`), 'image/png');
};
$('qrSvg').onclick = () => { if (qr) download(new Blob([qrSvg(qr.m)], { type: 'image/svg+xml' }), `RIEMANN-${currentName().replace(/[^\w-]+/g, '-')}-QR.svg`); };
$('qrCopy').onclick = async () => { if (!qr) return; try { await navigator.clipboard.writeText(qr.url); $('qrInfo').textContent = 'Link copied.'; } catch { $('qrInfo').textContent = qr.url; } };
$('qrShare').onclick = async () => {
  if (!qr) return;
  if (navigator.share) { try { await navigator.share({ title: 'RIEMANN · ' + currentName(), url: qr.url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(qr.url); $('qrInfo').textContent = 'Sharing isn’t available here, so the link was copied.'; } catch { $('qrInfo').textContent = qr.url; }
};

/* ---------------- Explore / Studio ---------------- */
function setMode(m) {
  document.body.classList.toggle('explore', m === 'explore');
  $('modeExplore').setAttribute('aria-pressed', m === 'explore'); $('modeStudio').setAttribute('aria-pressed', m === 'studio');
  pref.set('riemann.mode', m); renderSpectrum(); renderField(true);
}
$('modeExplore').onclick = () => setMode('explore');
$('modeStudio').onclick = () => setMode('studio');

/* ---------------- indicators ---------------- */
function renderIndicators(P) {
  const altered = [];
  if (P.mapping === 'fold') altered.push('octave folding'); if (P.mapping === 'hybrid') altered.push(`harmonic blend ${P.blend}%`);
  if (P.stretch !== 1) altered.push(`spread ${P.stretch.toFixed(2)}×`);
  $('ratioChip').textContent = altered.length ? 'Ratios: creatively altered (' + altered.join(', ') + ')' : 'Ratios: exact zeta ratios';
  $('ratioChip').className = 'chip ' + (altered.length ? 'warn' : 'ok');
  $('renderChip').textContent = renderBusy ? 'Rendering: offline · ' + renderBusy : 'Rendering: live Web Audio oscillators';
  const prof = profileFor(profileKey, touchDevice);
  $('profileChip').textContent = `${prof.label}: ${limits.perVoice} partials × ${limits.poly} voices live`;
  $('limitInfo').textContent = limits.reasons.length ? 'Live limits: ' + limits.reasons.join(' ') + ' Offline renders and presets keep the full request.' : '';
  $('profileInfo').textContent = `${prof.label}: up to ${prof.perVoice} partials per voice, ${prof.total} in total (including release tails), ${prof.poly} voices, ${prof.fps} fps visuals. Now: ${limits.perVoice} × ${limits.poly}.`;
}
$('profile').value = profileKey;
$('profile').onchange = () => { profileKey = $('profile').value; pref.set('riemann.profile', profileKey); update(); };

/* ---------------- performance timeline ---------------- */
const transportNow = () => ({ drone, droneNote, hold, sweep: !!timer });
function startTimeline() {
  tl = new TimelineRecorder(() => ac.currentTime, ac.sampleRate);
  tl.start({ params: getParams(), volume: num('volume'), presetName: currentName(), transport: transportNow(), maxVoices: num('maxVoices'), pauseMode: $('tlPause').value });
  for (const [n, v] of engine.voices) tl.noteOn(n, v.vel, drone && n === droneNote ? 'drone' : 'held'); // notes already sounding
  if (out.mono) tl.push('monitor', { mono: true });
}
function stopTimeline() { if (!tl) return; const s = tl.stop({ name: currentName() }); tl = null; if (s) setSession(s, 'Recorded'); }
function setSession(s, how, warnings = []) {
  perfSession = s;
  const has = !!s;
  ['tlReplay', 'tlRender', 'tlSave', 'tlClear', 'smfExport'].forEach(id => $(id).disabled = !has);
  if (!has) { msg('tlInfo', 'No session yet.'); renderStemEstimate(); return; }
  const d = describeSession(s);
  msg('tlInfo', `${how} “${s.name}”: ${fmtTime(d.seconds)} · ${d.notes} notes · ${d.events} events · ${s.sampleRate / 1000} kHz clock.` + (warnings.length ? ' ' + warnings.join(' ') : ''), warnings.length ? 'warn' : 'ok');
  renderStemEstimate();
}
$('tlRecord').onclick = async () => {
  try { await audio(); } catch (e) { return msg('tlInfo', e.message, 'err'); }
  if (replay) return msg('tlInfo', 'Stop the replay first.', 'warn');
  startTimeline(); $('tlRecord').disabled = true; $('tlStop').disabled = false; $('recStart').disabled = true;
  $('recBadge').classList.add('show'); $('recBadge').textContent = '● Recording events'; msg('tlInfo', 'Recording events… play away.');
};
$('tlStop').onclick = () => { stopTimeline(); $('tlRecord').disabled = false; $('tlStop').disabled = true; $('recStart').disabled = false; $('recBadge').classList.remove('show'); };
$('tlSave').onclick = () => {
  if (!perfSession) return;
  download(new Blob([JSON.stringify(perfSession)], { type: 'application/json' }), wavFileName(perfSession.name).replace(/^RIEMANN-/, 'RIEMANN-session-').replace(/\.wav$/, '.json'));
};
$('tlLoad').onclick = () => $('tlFile').click();
$('tlFile').onchange = async () => {
  const f = $('tlFile').files[0]; $('tlFile').value = ''; if (!f) return;
  if (f.size > 40e6) return msg('tlInfo', 'That file is too large for a RIEMANN session.', 'err');
  let doc; try { doc = JSON.parse(await f.text()); } catch { return msg('tlInfo', 'That file is not valid JSON.', 'err'); }
  const v = validateSession(doc); if (!v.ok) return msg('tlInfo', v.error, 'err');
  setSession(v.session, 'Loaded', v.warnings.concat(v.session.notes.length ? [] : []));
};
$('tlClear').onclick = () => { if (replay) stopReplay(); setSession(null); };
function applyLive(e) {
  switch (e.type) {
    case 'noteOn': on(e.note, e.vel, 'replay').catch(() => { }); break;
    case 'noteOff': off(e.note, !!e.forced && e.src !== 'end', !!e.forced); break;
    case 'sustain': engine.setSustain(e.on); break;
    case 'bend': engine.setBend(e.value); break;
    case 'expression': out.expr.gain.setTargetAtTime(e.value, ac.currentTime, 0.02); break;
    case 'monitor': if (out.mono !== e.mono) $('monoAudition').click(); break;
    case 'panic': engine.stopAll(); mark(); break;
    case 'params': case 'preset': applyParams(e.type === 'params' ? e.set : e.params); update(); break;
  }
}
function stopReplay(ended = false) {
  if (!replay) return; clearInterval(replay.timer); replay = null;
  if (engine) { engine.setSustain(false); engine.setBend(0); }
  if (!ended) stopAll();
  $('tlReplay').textContent = '▶ Replay'; $('recStart').disabled = false; $('tlRecord').disabled = false;
  msg('tlInfo', ended ? 'Replay finished.' : 'Replay stopped.');
}
$('tlReplay').onclick = async () => {
  if (replay) return stopReplay();
  try { await audio(); } catch (e) { return msg('tlInfo', e.message, 'err'); }
  const s = perfSession; stopAll();
  loadPresetDoc(s.initial.preset, `Replaying “${s.name}”.`, 'session'); $('volume').value = s.initial.volume; update();
  const t0 = ac.currentTime + 0.15, ev = s.events; let i = 0;
  $('tlReplay').textContent = '■ Stop replay'; $('recStart').disabled = true; $('tlRecord').disabled = true;
  msg('tlInfo', `Replaying live (timing within about 10–20 ms; Render session WAV is sample-accurate).`);
  replay = { timer: setInterval(() => {
    const now = ac.currentTime;
    while (i < ev.length && t0 + ev[i].frame / s.sampleRate <= now) applyLive(ev[i++]);
    if (i >= ev.length) stopReplay(true);
  }, 8) };
};
$('tlRender').onclick = async () => {
  if (!perfSession) return;
  const rate = Number($('offRate').value), format = $('offFormat').value, channels = Number($('offChannels').value);
  $('tlRender').disabled = true; renderBusy = 'session'; sync(); msg('offMsg', `Rendering session at ${rate / 1000} kHz…`);
  const t0 = performance.now();
  try {
    const r = await renderTimeline(perfSession, { sampleRate: rate, channels, tail: $('offTail').checked });
    const { buffer } = await encodeInWorker(r.channels, { sampleRate: rate, format, dither: true, normalize: $('offNormalize').checked });
    showOffline(buffer, wavFileName(perfSession.name, new Date(), `-session-${rate / 1000}k`));
    msg('offMsg', `Session rendered: ${r.seconds.toFixed(2)} s · ${rate / 1000} kHz · ${FORMATS[format].label} · ${r.applied} events applied on ${r.quantumMs.toFixed(2)} ms render quanta · ${((performance.now() - t0) / 1000).toFixed(1)} s. Uses the full requested settings (no live profile limits).`, 'ok');
  } catch (e) { msg('offMsg', 'Render failed: ' + e.message, 'err'); logError('session render', e); }
  renderBusy = ''; sync(); $('tlRender').disabled = false;
};
function showOffline(buffer, name) {
  if (offUrl) URL.revokeObjectURL(offUrl);
  offUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  $('offPreview').src = offUrl; $('offDownload').href = offUrl; $('offDownload').download = name; $('offResult').classList.add('show');
}

/* ---------------- Standard MIDI file ---------------- */
$('smfExport').onclick = () => {
  if (!perfSession) return;
  const { bytes, warnings, stats } = sessionToSmf(perfSession, { bpm: Number($('smfTempo').value) || 120, format: Number($('smfFormat').value) });
  download(new Blob([bytes], { type: 'audio/midi' }), wavFileName(perfSession.name).replace(/\.wav$/, '.mid'));
  $('smfInfo').textContent = `Exported ${stats.notes} notes · type ${stats.format} · ${stats.ppq} PPQ · ${stats.bpm} BPM. ` + warnings.join(' ');
};

/* ---------------- stems ---------------- */
let stemAbort = null, stemUrl = null;
function stemSource() {
  if (perfSession) return perfSession;
  return heldNoteSession({ params: getParams(), volume: num('volume'), note: Number($('offNote').value), seconds: num('offSeconds'), sampleRate: Number($('offRate').value), name: currentName() });
}
function renderStemEstimate() {
  if (!$('stemEstimate')) return;
  const s = stemSource(), rel = num('release') / 1000;
  const seconds = s.duration / s.sampleRate + ($('offTail').checked ? rel + 0.3 : 0);
  const e = estimateStemBytes({ seconds, sampleRate: Number($('offRate').value), channels: Number($('offChannels').value), format: $('offFormat').value, groups: Number($('stemGroups').value) });
  const lim = STEM_MEMORY_LIMIT(touchDevice), mb = v => (v / 1e6).toFixed(0) + ' MB';
  $('stemEstimate').textContent = `Source: ${perfSession ? 'session “' + perfSession.name + '”' : 'held note (offline settings)'} · ${seconds.toFixed(1)} s · ZIP about ${mb(e.files)}, plus ${mb(e.working)} working memory. Limit on this device: ${mb(lim)}. Uses the offline sample rate, format and channels.`;
  $('stemRender').disabled = e.files + e.working > lim || !!stemAbort;
}
['stemGroups', 'offRate', 'offFormat', 'offChannels', 'offTail', 'offNote'].forEach(id => $(id).addEventListener('change', renderStemEstimate));
$('stemRender').onclick = async () => {
  const s = stemSource(), G = Number($('stemGroups').value), strategy = $('stemStrategy').value;
  stemAbort = new AbortController(); $('stemRender').disabled = true; $('stemCancel').disabled = false; $('stemResult').classList.remove('show');
  renderBusy = 'stems'; sync();
  try {
    const res = await renderStems(s, { groups: G, strategy, sampleRate: Number($('offRate').value), channels: Number($('offChannels').value), tail: $('offTail').checked, format: $('offFormat').value, signal: stemAbort.signal,
      onProgress: (t, f) => msg('stemMsg', `${t} ${Math.round(f * 100)}%`) }, { renderTimeline, encode: encodeInWorker });
    const zip = makeZip(res.files);
    if (stemUrl) URL.revokeObjectURL(stemUrl);
    stemUrl = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    $('stemDownload').href = stemUrl; $('stemDownload').download = wavFileName(s.name, new Date(), `-stems-${G}-${strategy}`).replace(/\.wav$/, '.zip');
    $('stemResult').classList.add('show');
    const rel = res.manifest.reconstruction.relativeDb;
    msg('stemMsg', `${G} stems + dry mix + master mix + manifest · ${(zip.length / 1e6).toFixed(1)} MB. Stems sum to the dry mix within ${res.reconstructionError.toExponential(1)}${rel !== null ? ` (${rel} dB below peak)` : ''}. The master mix includes the compressor, so it differs from the stem sum by design.`, 'ok');
  } catch (e) { msg('stemMsg', e.name === 'AbortError' ? 'Stem export cancelled.' : 'Stem export failed: ' + e.message, e.name === 'AbortError' ? 'warn' : 'err'); if (e.name !== 'AbortError') logError('stems', e); }
  stemAbort = null; $('stemCancel').disabled = true; renderBusy = ''; sync(); renderStemEstimate();
};
$('stemCancel').onclick = () => { stemAbort?.abort(); msg('stemMsg', 'Cancelling after the current group…', 'warn'); };

/* ---------------- diagnostics + benchmark ---------------- */
const yes = v => v ? 'available' : 'unavailable';
function diagData() {
  const P = getParams(), d = bankNow().d, aud = d.filter(x => x.active).length, recMem = recorder ? recorder.bytesInMemory : 0, takeMem = lastTake ? lastTake.channels.reduce((s, c) => s + c.length * 4, 0) : 0;
  return {
    'Web Audio': yes(window.AudioContext || window.webkitAudioContext), AudioWorklet: yes(ac ? ac.audioWorklet : window.AudioWorkletNode), OfflineAudioContext: yes(window.OfflineAudioContext),
    'Web MIDI': midiSupported() ? (midi.connected ? 'connected' : 'available, not connected') : 'unavailable', 'Web Share': yes(navigator.share), Clipboard: yes(navigator.clipboard), 'Module workers': yes(window.Worker),
    'AudioContext state': ac ? ac.state : 'not started', 'Sample rate': ac ? ac.sampleRate + ' Hz' : '—',
    'Base / output latency': ac && ac.baseLatency !== undefined ? `${(ac.baseLatency * 1000).toFixed(1)} ms / ${ac.outputLatency !== undefined ? (ac.outputLatency * 1000).toFixed(1) + ' ms' : 'unavailable'}` : 'unavailable',
    'Audio interruptions': String(interruptions), 'Buffer underruns': 'unavailable (not exposed by this browser)',
    'App / engine / dataset': `${APP_VERSION} / ${ENGINE_VERSION} / ${DATASET_ID}`, 'Dataset SHA-256': DATASET_SHA256,
    'Selected / audible / contributing': `${P.count} / ${aud} / ${engine ? engine.contributing() : 0}`,
    'Active / releasing voices': engine ? `${engine.voices.size} / ${engine.releasing}` : '0 / 0', 'Live partials in use': engine ? String(engine.partialsInUse()) : '0',
    'Profile (effective)': (pr => `${pr.label}: playing ${limits.perVoice} of max ${pr.perVoice} per voice, ${limits.poly} of max ${pr.poly} voices, ${pr.total} partials total`)(profileFor(profileKey, touchDevice)),
    'Rendering mode': renderBusy ? 'offline (' + renderBusy + ')' : 'live', Recording: `${LiveRecorder.supported(ac) || (!ac && window.AudioWorkletNode) ? 'available' : 'unavailable'} · ${$('recFormat').value}`,
    'Known audio memory': `${((recMem + takeMem) / 1e6).toFixed(1)} MB recording buffers`,
    'JS heap': performance.memory ? `${(performance.memory.usedJSHeapSize / 1e6).toFixed(0)} MB used (Chrome only)` : 'unavailable',
    'Recent errors': errors.length ? errors.join(' | ') : 'none',
  };
}
function renderDiag() {
  if (!$('diag').open) return;
  const kv = $('diagKv'); kv.innerHTML = '';
  for (const [k, v] of Object.entries(diagData())) { const a = document.createElement('span'), b = document.createElement('b'); a.textContent = k; b.textContent = v; kv.append(a, b); }
}
setInterval(renderDiag, 1000); $('diag').addEventListener('toggle', renderDiag);
$('diagResume').onclick = () => audio().then(() => msg('diagMsg', 'Audio running.', 'ok')).catch(e => msg('diagMsg', e.message, 'err'));
$('diagTone').onclick = () => testTone().catch(e => msg('diagMsg', e.message, 'err'));
$('diagPanic').onclick = () => { stopAll(); msg('diagMsg', 'All voices stopped.', 'ok'); };
$('diagCopy').onclick = async () => {
  const report = 'RIEMANN diagnostic report (no personal data, device IDs or browser identity)\n' + Object.entries(diagData()).map(([k, v]) => `${k}: ${v}`).join('\n') + (benchResults.length ? '\nBenchmark:\n' + benchResults.map(benchLine).join('\n') : '');
  try { await navigator.clipboard.writeText(report); msg('diagMsg', 'Report copied.', 'ok'); } catch { msg('diagMsg', 'Copy failed; select the values above instead.', 'warn'); }
};
let benchResults = [], benchAbort = null;
const benchLine = r => r.skipped ? `${r.partials} partials: ${r.skipped}` : `${r.partials} partials${r.voices > 1 ? ` in ${r.voices} voices` : ''}: built in ${r.buildMs.toFixed(0)} ms, rendered 0.5 s in ${r.renderMs.toFixed(0)} ms → ${r.realtime.toFixed(1)}× real time`;
$('benchRun').onclick = async () => {
  benchResults = []; benchAbort = new AbortController(); $('benchRun').disabled = true; $('benchStop').disabled = false;
  $('benchOut').innerHTML = '<p>Measuring offline render speed on this device…</p>';
  const list = document.createElement('div'); list.className = 'bench'; $('benchOut').appendChild(list);
  try {
    await runBenchmark({ sizes: BENCH_SIZES, signal: benchAbort.signal, sampleRate: ac ? ac.sampleRate : 48000, onResult: r => { benchResults.push(r); const p = document.createElement('div'); p.textContent = benchLine(r); list.appendChild(p); } });
    const p = document.createElement('p'); p.textContent = 'Offline speed is an upper bound for live use: live playback also needs headroom for the UI and the audio device. As a rule of thumb, sizes above about 3× are comfortable live. No CPU percentage is shown because browsers do not expose it.'; $('benchOut').appendChild(p);
  } catch (e) { logError('benchmark', e); $('benchOut').append('Benchmark failed: ' + e.message); }
  benchAbort = null; $('benchRun').disabled = false; $('benchStop').disabled = true;
};
$('benchStop').onclick = () => benchAbort?.abort();

/* ---------------- start ---------------- */
$('engineVersion').textContent = ENGINE_VERSION; $('appVersion').textContent = APP_VERSION; $('dsId').textContent = DATASET_ID; $('dsCount').textContent = Z.length.toLocaleString();
setMode(pref.get('riemann.mode') === 'studio' ? 'studio' : 'explore');
keyboard(); refreshLibrary(); renderMap();
if (!loadFromHash()) {
  const last = session.load();
  if (last) { loadPresetDoc(last, 'Restored your last settings. Pick a preset or Reset to factory to start fresh.', 'session'); activeFactory = null; }
  else preset('pure');
}
$('status').textContent = 'Ready · tap Enable audio to hear a test tone';
requestAnimationFrame(frame);
export const __debug = { getParams, applyParams, get engine() { return engine; }, get out() { return out; } };
