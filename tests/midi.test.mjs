import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMidi, DEFAULT_CC_MAP } from '../v2/src/midi/midi.js';

const setNavigator = v => Object.defineProperty(globalThis, 'navigator', { value: v, configurable: true, writable: true });

function fakeMidi() {
  const input = { id: 'in1', name: 'Test Keys', state: 'connected', type: 'input', onmidimessage: null };
  const access = { inputs: new Map([['in1', input]]), onstatechange: null };
  setNavigator({ requestMIDIAccess: async opts => { assert.equal(opts.sysex, false); return access; } });
  return { input, access, send: bytes => input.onmidimessage && input.onmidimessage({ data: Uint8Array.from(bytes) }) };
}
function recorder() {
  const log = [];
  const h = new Proxy({}, { get: (_, k) => (...a) => log.push([k, ...a]) });
  return { h, log, of: k => log.filter(e => e[0] === k) };
}

test('note on/off, velocity, and Note On velocity 0 as Note Off', async () => {
  const m = fakeMidi(), r = recorder(), midi = createMidi(r.h);
  assert.equal(await midi.connect(), true);
  m.send([0x90, 60, 127]); m.send([0x90, 64, 32]); m.send([0x90, 60, 0]); m.send([0x80, 64, 10]);
  assert.deepEqual(r.of('noteOn').map(e => [e[1], +e[2].toFixed(3)]), [[60, 1], [64, 0.252]]);
  assert.deepEqual(r.of('noteOff').map(e => e[1]), [60, 64]);
  assert.equal(midi.heldNotes.size, 0);
});
test('sustain, pitch bend, CC routing, All Notes Off, All Sound Off', async () => {
  const m = fakeMidi(), r = recorder(), midi = createMidi(r.h); await midi.connect();
  m.send([0xB0, 64, 127]); m.send([0xB0, 64, 0]);
  assert.deepEqual(r.of('sustain').map(e => e[1]), [true, false]);
  m.send([0xE0, 0, 64]); m.send([0xE0, 127, 127]); m.send([0xE0, 0, 0]);
  const b = r.of('bend').map(e => e[1]);
  assert.equal(b[0], 0); assert.ok(Math.abs(b[1] - 8191 / 8192) < 1e-9); assert.equal(b[2], -1);
  m.send([0xB0, 7, 100]); assert.deepEqual(r.of('cc').at(-1).slice(1), [7, 100, 1]); // controller, value, channel
  m.send([0xB0, 123, 0]); assert.equal(r.of('allNotesOff').length, 1);
  m.send([0xB0, 120, 0]); assert.equal(r.of('allSoundOff').length, 1);
});
test('channel filter and system messages ignored', async () => {
  const m = fakeMidi(), r = recorder(), midi = createMidi(r.h); await midi.connect();
  midi.selectChannel(2);
  m.send([0x90, 60, 100]); m.send([0x91, 62, 100]); m.send([0xF8]); m.send([0xFE]);
  assert.deepEqual(r.of('noteOn').map(e => e[1]), [62]);
  midi.selectChannel(0); m.send([0x9F, 65, 100]);
  assert.deepEqual(r.of('noteOn').map(e => e[1]), [62, 65]);
});
test('device disconnect releases notes, sustain and bend (no hanging notes)', async () => {
  const m = fakeMidi(), r = recorder(), midi = createMidi(r.h); await midi.connect();
  m.send([0x90, 60, 100]); m.send([0xB0, 64, 127]);
  m.input.state = 'disconnected';
  m.access.onstatechange({ port: m.input });
  assert.ok(r.of('allNotesOff').some(e => e[1] === 'disconnect'));
  assert.equal(r.of('sustain').at(-1)[1], false);
  assert.equal(r.of('bend').at(-1)[1], 0);
  assert.equal(midi.heldNotes.size, 0);
});
test('unsupported browser and refused permission fail softly', async () => {
  setNavigator({});
  const r = recorder(); assert.equal(await createMidi(r.h).connect(), false); assert.match(r.of('status')[0][1], /not available/);
  setNavigator({ requestMIDIAccess: async () => { const e = new Error('no'); e.name = 'SecurityError'; throw e; } });
  const r2 = recorder(); assert.equal(await createMidi(r2.h).connect(), false); assert.match(r2.of('status').at(-1)[1], /refused|blocked/);
});
test('default CC map matches the spec where controls exist', () => {
  assert.equal(DEFAULT_CC_MAP[7], 'volume'); assert.equal(DEFAULT_CC_MAP[11], '@expression'); assert.equal(DEFAULT_CC_MAP[73], 'attack'); assert.equal(DEFAULT_CC_MAP[72], 'release');
});
