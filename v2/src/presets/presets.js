// Preset schema, factory presets, validation, share-link encoding and the local library.
// Pure apart from the optional localStorage helpers at the bottom.
import { SPATIAL_MODES } from '../math/mapping.js';
import { DATASET_ID, ZEROS } from '../math/zeta-zeros.js';
import { ENGINE_VERSION } from '../audio/engine.js';

export const PRESET_FORMAT = 'riemann-preset';
export const SCHEMA_VERSION = 1;
export const MAX_LINK_CHARS = 6000;

/** Every parameter a preset may carry. Anything not listed here is ignored on import. */
export const PARAMS = {
  count: { type: 'int', min: 1, max: 512, def: 8 }, // live playback may be limited by the performance profile
  start: { type: 'int', min: 1, max: ZEROS.length, def: 1 },
  mapping: { type: 'enum', values: ['local', 'global', 'fold', 'hybrid'], def: 'local' },
  weight: { type: 'enum', values: ['equal', 'random', 'prime'], def: 'equal' },
  seed: { type: 'int', min: 0, max: 4294967295, def: 1 },
  stretch: { type: 'num', min: 0.05, max: 2, def: 1 },
  blend: { type: 'int', min: 0, max: 100, def: 35 },
  attack: { type: 'int', min: 5, max: 2000, def: 80 },
  release: { type: 'int', min: 50, max: 3000, def: 500 },
  speed: { type: 'int', min: 50, max: 2000, def: 300 },
  stride: { type: 'int', min: 1, max: 512, def: 32 },
  direction: { type: 'enum', values: ['1', '-1', 'bounce'], def: '1' },
  a4: { type: 'num', min: 400, max: 480, def: 440 },
  pbRange: { type: 'int', min: 0, max: 12, def: 2 },
  velSens: { type: 'int', min: 0, max: 100, def: 70 },
  spMode: { type: 'enum', values: Object.keys(SPATIAL_MODES), def: 'mono' },
  spWidth: { type: 'int', min: 0, max: 100, def: 60 },
  spCenter: { type: 'int', min: -100, max: 100, def: 0 },
  spRate: { type: 'num', min: 0.01, max: 10, def: 0.08 },
  spDepth: { type: 'int', min: 0, max: 100, def: 10 },
  spRandom: { type: 'int', min: 0, max: 100, def: 0 },
  spBass: { type: 'int', min: 0, max: 300, def: 0 },
  spSeed: { type: 'int', min: 0, max: 4294967295, def: 1 },
};

export const defaults = () => Object.fromEntries(Object.entries(PARAMS).map(([k, s]) => [k, s.def]));

/** Coerce one value to its schema; returns undefined if unusable. */
export function coerce(key, value) {
  const s = PARAMS[key];
  if (!s) return undefined;
  if (s.type === 'enum') { const v = String(value); return s.values.includes(v) ? v : undefined; }
  const n = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
  if (!Number.isFinite(n)) return undefined;
  const c = Math.min(s.max, Math.max(s.min, n));
  return s.type === 'int' ? Math.round(c) : Math.round(c * 1e6) / 1e6;
}

/** Keep the zero window inside the dataset. */
export function fixWindow(p) {
  p.start = Math.min(p.start, ZEROS.length - p.count + 1);
  return p;
}

const SYNTH_KEYS = ['count', 'start', 'mapping', 'weight', 'stretch', 'blend', 'attack', 'release', 'speed', 'stride'];
const FACTORY_SPATIAL = { spMode: 'mono', spWidth: 60, spCenter: 0, spRate: 0.08, spDepth: 10, spRandom: 0, spBass: 0, spSeed: 1 };
const f = (name, info, v) => ({ name, info, params: { ...Object.fromEntries(SYNTH_KEYS.map((k, i) => [k, v[i]])), seed: 1, ...FACTORY_SPATIAL } });

/** The six 1.x presets, unchanged. Factory presets stay mono: the mathematical reference. */
export const FACTORY = {
  pure: f('First resonance', 'First resonance: the first eight zeta zeros, with their exact ratios.', [8, 1, 'local', 'equal', 1, 35, 80, 500, 300, 32]),
  sweep: f('Spectral journey', 'Spectral journey: sixteen partials, moving through the entire zero table. Start the drone and sweep.', [16, 1, 'local', 'random', 1, 35, 150, 650, 200, 64]),
  beat: f('Slow interference', 'Slow interference: neighboring higher zeros create closely spaced frequencies and audible beating.', [16, 1200, 'local', 'equal', 1, 35, 150, 900, 500, 16]),
  fold: f('Octave prism', 'Octave prism: fold a broad bank into a single octave. Ratios are intentionally octave-shifted.', [32, 1, 'fold', 'random', 1, 35, 200, 850, 300, 32]),
  weighted: f('Prime-weighted', 'Prime-weighted: relative amplitudes and phases follow the explicit-formula oscillatory terms.', [48, 1, 'local', 'prime', 1, 35, 120, 800, 300, 48]),
  dense: f('Dense spectrum', 'Dense spectrum: maximum live oscillator bank per note.', [128, 1, 'local', 'random', 1, 35, 120, 500, 300, 128]),
};

const cleanText = (s, max = 60) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);

/** Build a preset document from flat params. */
export function makePreset(params, { name = 'Untitled', creator = '' } = {}) {
  const out = {};
  for (const k of Object.keys(PARAMS)) { const v = coerce(k, params[k]); out[k] = v === undefined ? PARAMS[k].def : v; }
  fixWindow(out);
  const doc = { format: PRESET_FORMAT, schema: SCHEMA_VERSION, dataset: DATASET_ID, engine: ENGINE_VERSION, name: cleanText(name) || 'Untitled', params: out };
  if (cleanText(creator)) doc.creator = cleanText(creator);
  return doc;
}

/** Migrations from older schema versions go here (none yet: schema 1 is the first). */
const MIGRATIONS = {};

/**
 * Validate untrusted preset data. Never evaluates anything; copies only whitelisted keys.
 * Returns { ok: true, preset, warnings } or { ok: false, error }.
 */
export function validatePreset(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Not a RIEMANN preset.' };
  if (input.format !== PRESET_FORMAT) return { ok: false, error: 'Not a RIEMANN preset.' };
  let schema = Number(input.schema);
  if (!Number.isInteger(schema) || schema < 1) return { ok: false, error: 'Preset has an invalid schema version.' };
  if (schema > SCHEMA_VERSION) return { ok: false, error: `This preset was made with a newer version of RIEMANN (schema ${schema}). Reload the page to update.` };
  let doc = input;
  while (schema < SCHEMA_VERSION) { doc = MIGRATIONS[schema](doc); schema++; }
  const warnings = [];
  if (doc.dataset !== DATASET_ID) warnings.push(`Preset was made with dataset "${cleanText(doc.dataset, 40)}"; using ${DATASET_ID}.`);
  const src = doc.params && typeof doc.params === 'object' && !Array.isArray(doc.params) ? doc.params : {};
  const params = {};
  let fixed = 0;
  for (const k of Object.keys(PARAMS)) {
    const has = Object.prototype.hasOwnProperty.call(src, k);
    const v = has ? coerce(k, src[k]) : undefined;
    if (v === undefined) { params[k] = PARAMS[k].def; if (has) fixed++; } else { params[k] = v; if (typeof src[k] === 'number' && v !== src[k] && PARAMS[k].type !== 'enum') fixed++; }
  }
  fixWindow(params);
  if (fixed) warnings.push(`${fixed} setting${fixed === 1 ? ' was' : 's were'} out of range and adjusted.`);
  const preset = { format: PRESET_FORMAT, schema: SCHEMA_VERSION, dataset: DATASET_ID, engine: cleanText(doc.engine, 20) || ENGINE_VERSION, name: cleanText(doc.name) || 'Shared sound', params };
  if (cleanText(doc.creator)) preset.creator = cleanText(doc.creator);
  return { ok: true, preset, warnings };
}

/* ---------- Share-link encoding: UTF-8 JSON → base64url, in the URL fragment ---------- */
const b64urlEncode = bytes => {
  let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64urlDecode = str => {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad characters');
  const s = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** Compact form for links: the params object is stored as an array in PARAMS order. */
export function encodePreset(preset) {
  const compact = { f: 'rp', s: preset.schema, d: preset.dataset, e: preset.engine, n: preset.name, p: Object.keys(PARAMS).map(k => preset.params[k]) };
  if (preset.creator) compact.c = preset.creator;
  return b64urlEncode(new TextEncoder().encode(JSON.stringify(compact)));
}

export function decodePreset(str) {
  if (typeof str !== 'string' || !str || str.length > MAX_LINK_CHARS) return { ok: false, error: 'This share link is empty or too long.' };
  let obj;
  try { obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b64urlDecode(str))); }
  catch { return { ok: false, error: 'This share link is damaged or incomplete.' }; }
  if (!obj || obj.f !== 'rp' || !Array.isArray(obj.p)) return { ok: false, error: 'This link does not contain a RIEMANN preset.' };
  const keys = Object.keys(PARAMS), params = {};
  keys.forEach((k, i) => { if (i < obj.p.length) params[k] = obj.p[i]; });
  return validatePreset({ format: PRESET_FORMAT, schema: obj.s, dataset: obj.d, engine: obj.e, name: obj.n, creator: obj.c, params });
}

export function shareUrl(preset, base) {
  const u = new URL(base);
  u.hash = 'preset=' + encodePreset(preset);
  return u.toString();
}

/** Read #preset=… from a location hash. Returns null if absent. */
export function presetFromHash(hash) {
  const m = /(?:^#|&)preset=([^&]*)/.exec(hash || '');
  return m ? decodePreset(m[1]) : null;
}

/* ---------- Local library (localStorage). Every call tolerates storage being unavailable. ---------- */
// Device-specific and never synchronised. Items: { id, updated, preset, origin: 'saved'|'imported' }.
const LIB_KEY = 'riemann.library.v1', SESSION_KEY = 'riemann.session.v1', FAV_KEY = 'riemann.favorites.v1', RECENT_KEY = 'riemann.recent.v1';
const MAX_ITEMS = 500, MAX_RECENT = 8;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
const newId = () => 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
const cleanId = s => String(s ?? '').replace(/[^\w-]/g, '').slice(0, 40);

export const library = {
  list() {
    const raw = store.get(LIB_KEY);
    const items = raw && Array.isArray(raw.items) ? raw.items.slice(0, MAX_ITEMS) : [];
    return items.map(it => {
      const v = validatePreset(it && it.preset); const id = cleanId(it && it.id);
      return v.ok && id ? { id, updated: Number(it.updated) || 0, preset: v.preset, origin: it.origin === 'imported' ? 'imported' : 'saved' } : null;
    }).filter(Boolean);
  },
  write(items) { return store.set(LIB_KEY, { items: items.map(({ id, updated, preset, origin }) => ({ id, updated, preset, origin })) }); },
  save(preset, id, { origin } = {}) {
    const items = this.list(), now = Date.now();
    const i = id ? items.findIndex(x => x.id === id) : -1;
    if (i >= 0) items[i] = { ...items[i], updated: now, preset, origin: origin || items[i].origin };
    else { if (items.length >= MAX_ITEMS) return null; items.push({ id: id = newId(), updated: now, preset, origin: origin || 'saved' }); }
    return this.write(items) ? id : null;
  },
  rename(id, name) { const items = this.list(), it = items.find(x => x.id === id); if (!it) return false; it.preset.name = cleanText(name) || it.preset.name; it.updated = Date.now(); return this.write(items); },
  duplicate(id) { const it = this.list().find(x => x.id === id); return it ? this.save({ ...it.preset, name: cleanText(it.preset.name + ' copy') }) : null; },
  remove(id) { favorites.remove('lib:' + id); return this.write(this.list().filter(x => x.id !== id)); },
};

/** Favourites are references: 'factory:<key>' or 'lib:<id>'. */
export const favorites = {
  list() { const v = store.get(FAV_KEY); return Array.isArray(v) ? v.filter(r => typeof r === 'string' && /^(factory|lib):[\w-]{1,40}$/.test(r)).slice(0, MAX_ITEMS) : []; },
  has(ref) { return this.list().includes(ref); },
  toggle(ref) { const l = this.list(), on = !l.includes(ref); store.set(FAV_KEY, on ? [...l, ref] : l.filter(r => r !== ref)); return on; },
  remove(ref) { store.set(FAV_KEY, this.list().filter(r => r !== ref)); },
};

/** Recently used: the last 8 sounds loaded, newest first. Stores the preset itself so shared links stay reachable. */
export const recent = {
  list() {
    const v = store.get(RECENT_KEY);
    return (Array.isArray(v) ? v : []).slice(0, MAX_RECENT).map(e => {
      const p = validatePreset(e && e.preset); return p.ok ? { ref: String(e.ref || '').slice(0, 50), at: Number(e.at) || 0, preset: p.preset } : null;
    }).filter(Boolean);
  },
  push(ref, preset) {
    const key = ref || 'preset:' + encodePreset(preset);
    const l = this.list().filter(e => (e.ref || 'preset:' + encodePreset(e.preset)) !== key);
    l.unshift({ ref: ref || '', at: Date.now(), preset });
    return store.set(RECENT_KEY, l.slice(0, MAX_RECENT));
  },
};

export const session = {
  load() { const v = validatePreset(store.get(SESSION_KEY)); return v.ok ? v.preset : null; },
  save(preset) { return store.set(SESSION_KEY, preset); },
};
