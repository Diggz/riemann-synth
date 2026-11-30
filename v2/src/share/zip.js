// Minimal ZIP writer (stored, no compression: WAV data barely compresses). DOM-free.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

/** files: [{ name, data: Uint8Array|ArrayBuffer|string }] → Uint8Array of a .zip */
export function makeZip(files, date = new Date()) {
  const enc = new TextEncoder();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const entries = files.map(f => {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
    return { name: enc.encode(f.name), data, crc: crc32(data) };
  });
  let size = 22; for (const e of entries) size += 30 + e.name.length + e.data.length + 46 + e.name.length;
  if (size > 0xFFFFFFFF) throw new Error('ZIP would exceed 4 GB.');
  const out = new Uint8Array(size), v = new DataView(out.buffer);
  let o = 0; const offsets = [];
  for (const e of entries) {
    offsets.push(o);
    v.setUint32(o, 0x04034b50, true); v.setUint16(o + 4, 20, true); v.setUint16(o + 6, 0x0800, true); v.setUint16(o + 8, 0, true);
    v.setUint16(o + 10, dosTime, true); v.setUint16(o + 12, dosDate, true); v.setUint32(o + 14, e.crc, true);
    v.setUint32(o + 18, e.data.length, true); v.setUint32(o + 22, e.data.length, true); v.setUint16(o + 26, e.name.length, true); v.setUint16(o + 28, 0, true);
    out.set(e.name, o + 30); out.set(e.data, o + 30 + e.name.length); o += 30 + e.name.length + e.data.length;
  }
  const cd = o;
  entries.forEach((e, i) => {
    v.setUint32(o, 0x02014b50, true); v.setUint16(o + 4, 20, true); v.setUint16(o + 6, 20, true); v.setUint16(o + 8, 0x0800, true); v.setUint16(o + 10, 0, true);
    v.setUint16(o + 12, dosTime, true); v.setUint16(o + 14, dosDate, true); v.setUint32(o + 16, e.crc, true);
    v.setUint32(o + 20, e.data.length, true); v.setUint32(o + 24, e.data.length, true); v.setUint16(o + 28, e.name.length, true);
    v.setUint32(o + 42, offsets[i], true); out.set(e.name, o + 46); o += 46 + e.name.length;
  });
  v.setUint32(o, 0x06054b50, true); v.setUint16(o + 8, entries.length, true); v.setUint16(o + 10, entries.length, true);
  v.setUint32(o + 12, o - cd, true); v.setUint32(o + 16, cd, true);
  return out;
}
