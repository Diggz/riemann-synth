import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { TimelineRecorder, validateSession, heldNoteSession, MAX_EVENTS } from '../v2/src/perf/timeline.js';
import { sessionToSmf } from '../v2/src/perf/smf.js';
import { defaults } from '../v2/src/presets/presets.js';

function performance(pauseMode = 'remove') {
  let now = 10; const clock = () => now, at = t => { now = 10 + t; };
  const r = new TimelineRecorder(clock, 48000), p = { ...defaults() };
  r.start({ params: p, volume: 30, presetName: 'Test', transport: { drone: false, hold: false, sweep: false }, maxVoices: 4, pauseMode });
  at(0.5); r.noteOn(60, 1, 'midi', 1);
  at(0.7); r.push('sustain', { on: true });
  at(1.0); r.noteOff(60, 'midi');
  at(1.2); r.push('bend', { value: 0.5 });
  at(1.3); r.push('cc', { cc: 7, value: 100, ch: 1 }); r.params({ ...p, count: 16 }, 70);
  at(1.5); r.pause();
  at(2.5); r.resume({ ...p, count: 16, spWidth: 80 }, 70);
  at(3.0); r.noteOn(64, 0.5, 'touch');
  at(3.5); const s = r.stop({ name: 'Test take' });
  return s;
}

test('timeline captures audio-clock frames, ordering, pause removal and forced note-offs', () => {
  const s = performance();
  const f = t => Math.round(t * 48000);
  const on64 = s.events.find(e => e.type === 'noteOn' && e.note === 64);
  assert.equal(s.events.find(e => e.type === 'noteOn' && e.note === 60).frame, f(0.5));
  assert.equal(on64.frame, f(2.0), 'paused second removed');
  assert.deepEqual(s.events.find(e => e.type === 'params').set, { count: 16, volume: 70 });
  const resumed = s.events.filter(e => e.type === 'params')[1];
  assert.deepEqual(resumed.set, { spWidth: 80 }, 'changes made while paused are applied at resume');
  const end64 = s.events.find(e => e.type === 'noteOff' && e.note === 64);
  assert.equal(end64.forced, true); assert.equal(end64.id, on64.id);
  for (let i = 1; i < s.events.length; i++) assert.ok(s.events[i].frame >= s.events[i - 1].frame && s.events[i].seq > s.events[i - 1].seq);
  assert.equal(s.events.at(-1).type, 'end'); assert.equal(s.duration, f(2.5));
  const kept = performance('keep');
  assert.equal(kept.events.find(e => e.type === 'noteOn' && e.note === 64).frame, f(3.0), 'paused time kept as silence');
});

test('sessions round-trip through JSON and validation', () => {
  const s = performance();
  const v = validateSession(JSON.parse(JSON.stringify(s)));
  assert.ok(v.ok, v.error); assert.equal(v.warnings.length, 0);
  assert.deepEqual(v.session.events.map(e => [e.frame, e.type]), s.events.map(e => [e.frame, e.type]));
  assert.deepEqual(v.session.initial.preset.params, s.initial.preset.params);
});

test('malformed sessions fail safely', () => {
  const s = performance();
  for (const bad of [null, [], {}, { ...s, format: 'x' }, { ...s, schema: 99 }, { ...s, sampleRate: 'fast' }, { ...s, events: 'no' }])
    assert.equal(validateSession(bad).ok, false);
  const swapped = JSON.parse(JSON.stringify(s)); [swapped.events[1], swapped.events[2]] = [swapped.events[2], swapped.events[1]];
  assert.match(validateSession(swapped).error, /order/);
  const junk = JSON.parse(JSON.stringify(s)); junk.events.splice(2, 0, { type: 'eval', frame: 1, seq: 0.5 }, { type: 'noteOn', frame: 'x', seq: 1 });
  junk.events.forEach((e, i) => { e.seq = i; });
  const v = validateSession(junk); assert.ok(v.ok); assert.match(v.warnings.join(' '), /malformed/);
  const evil = JSON.parse(JSON.stringify(s)); evil.events[0] = { ...evil.events[0], __proto__: { polluted: 1 } }; evil.name = '<script>x</script>';
  const ve = validateSession(evil); assert.ok(ve.ok); assert.equal({}.polluted, undefined); assert.ok(!/[<>]/.test(ve.session.name));
  assert.equal(validateSession({ ...s, events: new Array(MAX_EVENTS + 1).fill(s.events[0]) }).ok, false);
});

test('held-note session is a valid timeline', () => {
  const s = heldNoteSession({ params: defaults(), volume: 30, note: 57, seconds: 2 });
  assert.ok(validateSession(s).ok);
});

test('Standard MIDI File: structure, tempo, notes, sustain, bend, hanging notes (independent parser)', () => {
  const s = performance();
  for (const format of [0, 1]) {
    const { bytes, warnings, stats } = sessionToSmf(s, { bpm: 120, format });
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'MThd');
    assert.equal((bytes[8] << 8) | bytes[9], format); assert.equal((bytes[12] << 8) | bytes[13], 480);
    assert.ok(warnings.some(w => /inharmonic/.test(w)));
    const dir = mkdtempSync(join(tmpdir(), 'smf-')), file = join(dir, `t${format}.mid`); writeFileSync(file, bytes);
    const py = spawnSync('python3', ['-c', `
import mido, json, sys
m = mido.MidiFile(sys.argv[1]); out = {'type': m.type, 'tpb': m.ticks_per_beat, 'tracks': len(m.tracks), 'events': []}
for i, tr in enumerate(m.tracks):
  t = 0
  for msg in tr:
    t += msg.time
    d = msg.dict(); d['abs'] = t; d['track'] = i; out['events'].append(d)
print(json.dumps(out))`, file], { encoding: 'utf8' });
    if (py.status !== 0) { if (/No module named/.test(py.stderr)) continue; assert.fail(py.stderr); }
    const m = JSON.parse(py.stdout), E = m.events;
    assert.equal(m.type, format); assert.equal(m.tpb, 480); assert.equal(m.tracks, format === 1 ? 2 : 1);
    assert.equal(E.find(e => e.type === 'set_tempo').tempo, 500000);
    const on60 = E.find(e => e.type === 'note_on' && e.note === 60);
    assert.equal(on60.abs, 480); assert.equal(on60.velocity, 127); assert.equal(on60.channel, 0); // 0.5 s at 120 BPM = 1 beat
    assert.equal(E.find(e => e.type === 'note_off' && e.note === 60).abs, 960);
    assert.equal(E.find(e => e.type === 'note_on' && e.note === 64).abs, 1920);
    assert.ok(E.some(e => e.type === 'control_change' && e.control === 64 && e.value === 127));
    assert.ok(E.some(e => e.type === 'control_change' && e.control === 6 && e.value === 2), 'RPN pitch-bend range');
    assert.equal(E.find(e => e.type === 'pitchwheel').pitch, 4096);
    assert.ok(E.some(e => e.type === 'control_change' && e.control === 7 && e.value === 100));
    const ons = E.filter(e => e.type === 'note_on' && e.velocity > 0).length, offs = E.filter(e => e.type === 'note_off' || (e.type === 'note_on' && e.velocity === 0)).length;
    assert.equal(ons, offs, 'every note is closed'); assert.equal(stats.notes, 2);
    assert.equal(E.filter(e => e.type === 'end_of_track').length, m.tracks);
  }
});
