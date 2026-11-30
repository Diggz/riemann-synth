// Web MIDI input. Requested only after a user gesture, without SysEx. Failure never affects the rest of the app.

export const midiSupported = () => typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';

/** Default CC → control mappings (spec §3), limited to controls that exist in this release. */
export const DEFAULT_CC_MAP = {
  1: 'spDepth',   // mod wheel → spatial motion depth (the spec's "spectral motion" arrives with Bloom)
  7: 'volume',
  10: 'spCenter',
  11: '@expression',
  16: 'count',
  17: 'start',
  18: 'stretch',
  21: 'spWidth',
  72: 'release',
  73: 'attack',
};

/**
 * createMidi(handlers) where handlers = { noteOn(note, vel01), noteOff(note), sustain(on), bend(norm),
 *   cc(cc, value0to127), allNotesOff(reason), allSoundOff(), status(text, kind), activity(), devices(list) }
 */
export function createMidi(h) {
  let access = null, inputId = 'all', channel = 0; // 0 = omni, 1–16
  const held = new Set();

  const inputs = () => access ? Array.from(access.inputs.values()) : [];
  const describe = () => inputs().map(i => ({ id: i.id, name: i.name || 'MIDI input', manufacturer: i.manufacturer || '', state: i.state }));

  function onMessage(e) {
    const d = e.data; if (!d || d.length < 1) return;
    const st = d[0], type = st & 0xF0, ch = (st & 0x0F) + 1;
    if (type < 0x80 || type > 0xE0) return; // ignore system messages (clock, sysex, active sensing)
    if (channel && ch !== channel) return;
    h.activity?.();
    const a = d[1] ?? 0, b = d[2] ?? 0;
    switch (type) {
      case 0x90:
        if (b > 0) { held.add(a); h.noteOn?.(a, b / 127, ch); }
        else { held.delete(a); h.noteOff?.(a, ch); } // Note On, velocity 0 = Note Off
        break;
      case 0x80: held.delete(a); h.noteOff?.(a, ch); break;
      case 0xB0:
        if (a === 64) h.sustain?.(b >= 64, ch);
        else if (a === 120) h.allSoundOff?.();
        else if (a === 123) { held.clear(); h.allNotesOff?.('CC123'); }
        else h.cc?.(a, b, ch);
        break;
      case 0xE0: h.bend?.((((b << 7) | a) - 8192) / 8192, ch); break;
    }
  }

  function attach() {
    for (const i of inputs()) i.onmidimessage = (inputId === 'all' || i.id === inputId) ? onMessage : null;
  }

  function releaseAll(reason) {
    held.clear(); h.sustain?.(false); h.bend?.(0); h.allNotesOff?.(reason);
  }

  async function connect() {
    if (!midiSupported()) {
      h.status?.('Web MIDI is not available in this browser. Chrome, Edge, Opera and Firefox support it; Safari and iOS browsers do not. The on-screen and computer keyboards still work.', 'warn');
      return false;
    }
    try {
      h.status?.('Waiting for MIDI permission…', 'info');
      access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (err) {
      h.status?.('MIDI permission was refused or blocked (' + (err && err.name || 'error') + '). The rest of RIEMANN keeps working.', 'warn');
      return false;
    }
    access.onstatechange = e => {
      const p = e.port;
      if (p && p.type === 'input' && p.state === 'disconnected' && (inputId === 'all' || p.id === inputId)) {
        releaseAll('disconnect');
        h.status?.(`${p.name || 'MIDI device'} disconnected. Notes released.`, 'warn');
      } else if (p && p.type === 'input' && p.state === 'connected') {
        h.status?.(`${p.name || 'MIDI device'} connected.`, 'ok');
      }
      attach(); h.devices?.(describe());
    };
    attach(); h.devices?.(describe());
    const n = inputs().length;
    h.status?.(n ? `MIDI connected · ${n} input${n === 1 ? '' : 's'}` : 'MIDI enabled · no devices found yet. Plug one in.', n ? 'ok' : 'info');
    return true;
  }

  return {
    connect,
    get connected() { return !!access; },
    get heldNotes() { return held; },
    selectInput(id) { inputId = id || 'all'; releaseAll('device change'); attach(); },
    selectChannel(c) { channel = Math.max(0, Math.min(16, c | 0)); releaseAll('channel change'); },
    releaseAll,
  };
}

/* ---------- MIDI Learn mappings, stored locally ---------- */
const MAP_KEY = 'riemann.midimap.v1';
export function loadCcMap() {
  try {
    const m = JSON.parse(localStorage.getItem(MAP_KEY));
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      const out = {};
      for (const [cc, id] of Object.entries(m)) { const n = Number(cc); if (Number.isInteger(n) && n >= 0 && n < 128 && typeof id === 'string') out[n] = id; }
      return out;
    }
  } catch { }
  return { ...DEFAULT_CC_MAP };
}
export function saveCcMap(map) { try { localStorage.setItem(MAP_KEY, JSON.stringify(map)); } catch { } }
export function resetCcMap() { try { localStorage.removeItem(MAP_KEY); } catch { } return { ...DEFAULT_CC_MAP }; }
