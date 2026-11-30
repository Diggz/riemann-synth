// Performance-event timeline: capture, validation and session documents. DOM-free.
import { PARAMS, coerce, validatePreset, makePreset } from '../presets/presets.js';
import { DATASET_ID } from '../math/zeta-zeros.js';
import { ENGINE_VERSION } from '../audio/engine.js';

export const SESSION_FORMAT = 'riemann-session';
export const SESSION_SCHEMA = 1;
export const DATASET_SHA256 = '03300217eb6510826a7a701c6b8ea596852fba9a54e9fda1f3b075ac379cde63';
export const MAX_EVENTS = 200000;
export const MAX_SESSION_SECONDS = 3600;

/** Parameters a session may change: every preset parameter plus master level. */
export const SESSION_PARAM_KEYS = [...Object.keys(PARAMS), 'volume'];
const coerceSessionParam = (k, v) => k === 'volume' ? (Number.isFinite(Number(v)) ? Math.min(100, Math.max(0, Math.round(Number(v)))) : undefined) : coerce(k, v);

/**
 * Event types and payloads (all events also carry frame, seq, type):
 *  noteOn  { id, note, vel (0–1), src: touch|key|midi|drone|replay, ch? }
 *  noteOff { id, note, src, forced? }       forced = voice stealing, panic or end of recording
 *  sustain { on }        bend { value (−1..1) }       expression { value (0–1) }
 *  cc      { cc, value, ch }                MIDI controller as received (its effect is logged as params)
 *  params  { set: { key: value }, ramp: { type: 'setTargetAtTime', tau } }
 *  preset  { name, ref, params }            full parameter snapshot
 *  monitor { mono }      transport { drone?, droneNote?, hold?, sweep? }      panic {}
 *  pause   { mode }      resume {}           end {}
 */
export const EVENT_TYPES = ['noteOn', 'noteOff', 'sustain', 'bend', 'expression', 'cc', 'params', 'preset', 'monitor', 'transport', 'panic', 'pause', 'resume', 'end'];

/** Engine glide time constants (seconds) that apply when parameters change; recorded for faithful replay. */
export const PARAM_RAMP = { type: 'setTargetAtTime', tau: { frequency: 0.035, gain: 0.025, pan: 0.06, motion: 0.05 } };

export class TimelineRecorder {
  /** clock(): audio-clock seconds (AudioContext.currentTime). */
  constructor(clock, sampleRate) { this.clock = clock; this.sampleRate = sampleRate; this.state = 'idle'; }
  start({ params, volume, presetName, transport, maxVoices, pauseMode = 'remove' }) {
    this.t0 = this.clock(); this.paused = 0; this.pausedAt = null; this.pauseMode = pauseMode;
    this.events = []; this.seq = 0; this.voiceSeq = 0; this.noteIds = new Map(); this.overflow = false;
    this.last = { ...params, volume };
    this.initial = { preset: makePreset(params, { name: presetName }), volume, maxVoices, transport: { ...transport } };
    this.state = 'recording';
  }
  get recording() { return this.state === 'recording' || this.state === 'paused'; }
  frame() {
    const t = (this.pausedAt ?? this.clock()) - this.t0 - (this.pauseMode === 'remove' ? this.paused : 0);
    return Math.max(0, Math.round(t * this.sampleRate));
  }
  push(type, payload = {}) {
    if (!this.recording) return null;
    if (this.events.length >= MAX_EVENTS) { this.overflow = true; return null; }
    const e = { frame: this.frame(), seq: this.seq++, type, ...payload };
    this.events.push(e);
    return e;
  }
  noteOn(note, vel, src, ch) {
    if (this.state !== 'recording') return;
    const id = ++this.voiceSeq; this.noteIds.set(note, id);
    this.push('noteOn', { id, note, vel: Math.round(vel * 1e4) / 1e4, src, ...(ch ? { ch } : {}) });
  }
  noteOff(note, src, forced = false) {
    const id = this.noteIds.get(note); if (id === undefined) return;
    this.noteIds.delete(note);
    this.push('noteOff', { id, note, src, ...(forced ? { forced: true } : {}) });
  }
  /** Log only the parameters that changed since the last snapshot. */
  params(p, volume) {
    if (this.state !== 'recording') return;
    const set = {};
    for (const k of SESSION_PARAM_KEYS) { const v = k === 'volume' ? volume : p[k]; if (v !== this.last[k]) { set[k] = v; this.last[k] = v; } }
    if (Object.keys(set).length) this.push('params', { set, ramp: PARAM_RAMP });
  }
  preset(name, ref, p) { if (this.state !== 'recording') return; for (const k of Object.keys(PARAMS)) this.last[k] = p[k]; this.push('preset', { name, ref, params: { ...p } }); }
  pause() { if (this.state !== 'recording') return; this.push('pause', { mode: this.pauseMode }); this.pausedAt = this.clock(); this.state = 'paused'; }
  resume(p, volume) {
    if (this.state !== 'paused') return;
    this.paused += this.clock() - this.pausedAt; this.pausedAt = null; this.state = 'recording';
    this.push('resume'); this.params(p, volume); // catch up on anything changed while paused
  }
  /** Stop: forced note-offs for anything still held, then an end marker. Returns the session document. */
  stop({ tempo = null, name = '' } = {}) {
    if (!this.recording) return null;
    if (this.state === 'paused') { this.paused += this.clock() - this.pausedAt; this.pausedAt = null; this.state = 'recording'; }
    for (const note of Array.from(this.noteIds.keys())) this.noteOff(note, 'end', true);
    this.push('end');
    this.state = 'stopped';
    const duration = this.events.length ? this.events[this.events.length - 1].frame : 0;
    const notes = [];
    if (this.overflow) notes.push(`Event limit of ${MAX_EVENTS} reached; later events were not captured.`);
    notes.push('Notes started while recording was paused are not captured.');
    return {
      format: SESSION_FORMAT, schema: SESSION_SCHEMA, engine: ENGINE_VERSION,
      dataset: { id: DATASET_ID, sha256: DATASET_SHA256 },
      name: String(name || this.initial.preset.name).slice(0, 60), created: new Date().toISOString(),
      sampleRate: this.sampleRate, tempo, pause: this.pauseMode === 'remove' ? 'removed' : 'kept', duration,
      initial: this.initial, events: this.events, notes,
    };
  }
}

const num = (v, a, b) => { const n = Number(v); return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : undefined; };
const int = (v, a, b) => { const n = num(v, a, b); return n === undefined ? undefined : Math.round(n); };
const str = (v, max = 60) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, max);

/**
 * Validate an untrusted session document. Copies only known fields, checks ranges and ordering.
 * Returns { ok, session, warnings } or { ok: false, error }.
 */
export function validateSession(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.format !== SESSION_FORMAT) return { ok: false, error: 'Not a RIEMANN session file.' };
  const schema = Number(doc.schema);
  if (!Number.isInteger(schema) || schema < 1) return { ok: false, error: 'Session has an invalid schema version.' };
  if (schema > SESSION_SCHEMA) return { ok: false, error: `This session needs a newer RIEMANN (schema ${schema}).` };
  const sampleRate = int(doc.sampleRate, 8000, 384000);
  if (!sampleRate) return { ok: false, error: 'Session has an invalid sample rate.' };
  const pv = validatePreset(doc.initial && doc.initial.preset);
  if (!pv.ok) return { ok: false, error: 'Session has an invalid initial preset: ' + pv.error };
  if (!Array.isArray(doc.events)) return { ok: false, error: 'Session has no event list.' };
  if (doc.events.length > MAX_EVENTS) return { ok: false, error: `Session has more than ${MAX_EVENTS} events.` };
  const warnings = [...pv.warnings];
  if (doc.dataset && doc.dataset.id !== DATASET_ID) warnings.push('Recorded with a different dataset; replay uses ' + DATASET_ID + '.');
  if (doc.engine && doc.engine !== ENGINE_VERSION) warnings.push(`Recorded with engine ${str(doc.engine, 20)}; this is ${ENGINE_VERSION}. Replay may differ slightly.`);
  const maxFrame = MAX_SESSION_SECONDS * sampleRate;
  const events = []; let lastFrame = 0, lastSeq = -1, dropped = 0;
  for (const e of doc.events) {
    if (!e || typeof e !== 'object' || !EVENT_TYPES.includes(e.type)) { dropped++; continue; }
    const frame = int(e.frame, 0, maxFrame), seq = int(e.seq, 0, 1e9);
    if (frame === undefined || seq === undefined) { dropped++; continue; }
    if (frame < lastFrame || seq <= lastSeq) return { ok: false, error: 'Session events are out of order.' };
    lastFrame = frame; lastSeq = seq;
    const o = { frame, seq, type: e.type };
    switch (e.type) {
      case 'noteOn': o.id = int(e.id, 0, 1e9); o.note = int(e.note, 0, 127); o.vel = num(e.vel, 0, 1); o.src = str(e.src, 10); if (e.ch !== undefined) o.ch = int(e.ch, 1, 16); if ([o.id, o.note, o.vel].includes(undefined)) { dropped++; continue; } break;
      case 'noteOff': o.id = int(e.id, 0, 1e9); o.note = int(e.note, 0, 127); o.src = str(e.src, 10); if (e.forced) o.forced = true; if (o.note === undefined) { dropped++; continue; } break;
      case 'sustain': o.on = !!e.on; break;
      case 'bend': o.value = num(e.value, -1, 1) ?? 0; break;
      case 'expression': o.value = num(e.value, 0, 1) ?? 1; break;
      case 'cc': o.cc = int(e.cc, 0, 127); o.value = int(e.value, 0, 127); o.ch = int(e.ch, 1, 16) ?? 1; if (o.cc === undefined || o.value === undefined) { dropped++; continue; } break;
      case 'params': case 'preset': {
        const src = e.type === 'params' ? e.set : e.params, set = {};
        if (src && typeof src === 'object' && !Array.isArray(src)) for (const k of SESSION_PARAM_KEYS) if (Object.prototype.hasOwnProperty.call(src, k)) { const v = coerceSessionParam(k, src[k]); if (v !== undefined) set[k] = v; }
        if (e.type === 'params') { o.set = set; o.ramp = PARAM_RAMP; } else { o.params = set; o.name = str(e.name); o.ref = str(e.ref, 50); }
        break;
      }
      case 'monitor': o.mono = !!e.mono; break;
      case 'transport': for (const k of ['drone', 'hold', 'sweep']) if (k in e) o[k] = !!e[k]; if ('droneNote' in e) o.droneNote = int(e.droneNote, 0, 127); break;
      case 'pause': o.mode = e.mode === 'keep' ? 'keep' : 'remove'; break;
    }
    events.push(o);
  }
  if (dropped) warnings.push(`${dropped} malformed event${dropped === 1 ? ' was' : 's were'} ignored.`);
  const duration = events.length ? events[events.length - 1].frame : 0;
  const init = doc.initial || {};
  const session = {
    format: SESSION_FORMAT, schema: SESSION_SCHEMA, engine: str(doc.engine, 20) || ENGINE_VERSION,
    dataset: { id: DATASET_ID, sha256: DATASET_SHA256 }, name: str(doc.name) || pv.preset.name, created: str(doc.created, 40),
    sampleRate, tempo: num(doc.tempo, 20, 300) ?? null, pause: doc.pause === 'kept' ? 'kept' : 'removed', duration,
    initial: {
      preset: pv.preset, volume: int(init.volume, 0, 100) ?? 30, maxVoices: int(init.maxVoices, 1, 16) ?? 4,
      transport: { drone: !!(init.transport && init.transport.drone), hold: !!(init.transport && init.transport.hold), sweep: !!(init.transport && init.transport.sweep) },
    },
    events, notes: Array.isArray(doc.notes) ? doc.notes.slice(0, 10).map(n => str(n, 200)) : [],
  };
  return { ok: true, session, warnings };
}

/** A synthetic session holding one note: lets the offline renderer and stems share the timeline path. */
export function heldNoteSession({ params, volume, note, seconds, sampleRate = 48000, name = 'Held note', velocity = 1 }) {
  const frames = Math.round(seconds * sampleRate);
  return {
    format: SESSION_FORMAT, schema: SESSION_SCHEMA, engine: ENGINE_VERSION, dataset: { id: DATASET_ID, sha256: DATASET_SHA256 },
    name, created: new Date().toISOString(), sampleRate, tempo: null, pause: 'removed', duration: frames,
    initial: { preset: makePreset(params, { name }), volume, maxVoices: 1, transport: {} },
    events: [
      { frame: 0, seq: 0, type: 'noteOn', id: 1, note, vel: velocity, src: 'replay' },
      { frame: frames, seq: 1, type: 'noteOff', id: 1, note, src: 'replay' },
      { frame: frames, seq: 2, type: 'end' },
    ],
    notes: [],
  };
}

/** Summary for the UI. */
export function describeSession(s) {
  const notes = s.events.filter(e => e.type === 'noteOn').length;
  return { seconds: s.duration / s.sampleRate, events: s.events.length, notes };
}
