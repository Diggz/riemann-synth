// Standard MIDI File export of a session timeline. Notes, velocity, channel, sustain, pitch bend and
// standard controllers only: RIEMANN's synthesis parameters stay in the session JSON.

export const PPQ = 480;

const vlq = n => { const b = [n & 0x7f]; while ((n >>= 7)) b.unshift((n & 0x7f) | 0x80); return b; };
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = n => [(n >>> 8) & 255, n & 255];
const text = s => Array.from(new TextEncoder().encode(s));
const meta = (type, data) => [0xff, type, ...vlq(data.length), ...data];

/**
 * sessionToSmf(session, { bpm = session.tempo || 120, format = 0|1, ch = 1 })
 * Returns { bytes: Uint8Array, warnings: string[], stats }.
 * Times convert as ticks = round(seconds × bpm / 60 × PPQ) with a single tempo (RIEMANN has no tempo map yet).
 */
export function sessionToSmf(session, { bpm, format = 0, defaultChannel = 1 } = {}) {
  bpm = Math.min(300, Math.max(20, Number(bpm) || session.tempo || 120));
  const warnings = [];
  const sr = session.sampleRate, tick = frame => Math.round(frame / sr * bpm / 60 * PPQ);
  const P = session.initial.preset.params;
  const ev = []; // { t, order, bytes }
  let order = 0;
  const add = (t, bytes) => ev.push({ t, order: order++, bytes });
  const chOf = e => (e.ch || defaultChannel) - 1;
  const usedCh = new Set([defaultChannel - 1]);
  for (const e of session.events) if (e.ch) usedCh.add(e.ch - 1);

  // Pitch-bend sensitivity (RPN 0) on every channel used, so DAWs bend by the same range RIEMANN used.
  let bendRange = P.pbRange;
  for (const c of usedCh) for (const [cc, v] of [[101, 0], [100, 0], [6, Math.min(24, bendRange)], [38, 0], [101, 127], [100, 127]]) add(0, [0xb0 | c, cc, v]);

  const on = new Map(); // note → channel, for hanging-note cleanup
  let sustainUsed = false, paramsChanged = 0, drone = 0;
  for (const e of session.events) {
    const t = tick(e.frame), c = chOf(e);
    switch (e.type) {
      case 'noteOn': {
        const v = Math.max(1, Math.min(127, Math.round(e.vel * 127)));
        if (on.has(e.note)) add(t, [0x80 | on.get(e.note), e.note, 64]); // retrigger: close the previous one
        add(t, [0x90 | c, e.note, v]); on.set(e.note, c); if (e.src === 'drone') drone++;
        break;
      }
      case 'noteOff': if (on.has(e.note)) { add(t, [0x80 | on.get(e.note), e.note, 64]); on.delete(e.note); } break;
      case 'sustain': add(t, [0xb0 | c, 64, e.on ? 127 : 0]); sustainUsed = true; break;
      case 'bend': { const v = Math.max(0, Math.min(16383, Math.round(8192 + e.value * 8192))); add(t, [0xe0 | c, v & 127, v >> 7]); break; }
      case 'expression': add(t, [0xb0 | c, 11, Math.round(e.value * 127)]); break;
      case 'cc': if (![64, 11].includes(e.cc)) add(t, [0xb0 | c, e.cc, e.value]); break; // 64/11 already written from their own events
      case 'panic': for (const [n, ch] of on) add(t, [0x80 | ch, n, 64]); on.clear(); for (const ch of usedCh) add(t, [0xb0 | ch, 123, 0]); break;
      case 'params': case 'preset': paramsChanged++; if ((e.set || e.params || {}).pbRange !== undefined) bendRange = (e.set || e.params).pbRange; break;
    }
  }
  const endT = tick(session.duration);
  for (const [n, ch] of on) add(endT, [0x80 | ch, n, 64]); // release any hanging notes
  if (sustainUsed) for (const ch of usedCh) add(endT, [0xb0 | ch, 64, 0]);

  warnings.push('MIDI carries notes and controllers only. The zeta-derived inharmonic spectrum, stereo field and other RIEMANN settings are not representable in MIDI; they are kept in the session JSON.');
  if (P.a4 !== 440) warnings.push(`A4 was tuned to ${P.a4} Hz; MIDI notes assume your instrument's own tuning.`);
  if (paramsChanged) warnings.push(`${paramsChanged} parameter change${paramsChanged === 1 ? '' : 's'} (sweeps, knobs, presets) are not written as MIDI events.`);
  if (bendRange !== P.pbRange) warnings.push('Pitch-bend range changed during the performance; the file declares the starting range.');
  if (drone) warnings.push('Drone notes are written as ordinary held notes.');

  ev.sort((a, b) => a.t - b.t || a.order - b.order);
  const tempo = Math.round(60000000 / bpm);
  const tempoEv = meta(0x51, [(tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255]), timeSig = meta(0x58, [4, 2, 24, 8]);
  const nameEv = meta(0x03, text('RIEMANN · ' + session.name));
  const noteEv = meta(0x01, text('Exported from RIEMANN (riemann-synth.netlify.app). Synthesis settings are in the matching session JSON.'));
  /** A track: leading meta events at tick 0, then timed events, then end-of-track at the performance end. */
  const track = (lead, events) => {
    const out = []; for (const m of lead) out.push(0, ...m);
    let last = 0;
    for (const e of events) { out.push(...vlq(e.t - last), ...e.bytes); last = e.t; }
    out.push(...vlq(Math.max(0, endT - last)), 0xff, 0x2f, 0x00);
    return out;
  };
  const chunk = (id, data) => [...text(id), ...u32(data.length), ...data];
  const bytes = format === 1
    ? [...chunk('MThd', [...u16(1), ...u16(2), ...u16(PPQ)]), ...chunk('MTrk', track([meta(0x03, text('RIEMANN tempo')), tempoEv, timeSig], [])), ...chunk('MTrk', track([nameEv, noteEv], ev))]
    : [...chunk('MThd', [...u16(0), ...u16(1), ...u16(PPQ)]), ...chunk('MTrk', track([nameEv, noteEv, tempoEv, timeSig], ev))];
  return { bytes: Uint8Array.from(bytes), warnings, stats: { notes: session.events.filter(e => e.type === 'noteOn').length, bpm, ppq: PPQ, format, endTick: endT } };
}
