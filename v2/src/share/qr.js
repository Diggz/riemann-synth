// QR codes drawn locally from the exact share URL. No network services.
import qrcode from '../vendor/qrcode-generator-1.5.2.js';

export const QUIET = 4; // modules of quiet zone on every side (ISO/IEC 18004 minimum)

/** Encode text (byte mode) at the given error-correction level. Throws if it can't fit in version 40. */
export function qrMatrix(text, ecc = 'M') {
  const q = qrcode(0, ecc); // 0 = smallest version that fits
  q.addData(text, 'Byte');
  q.make();
  const size = q.getModuleCount(), dark = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark[r * size + c] = q.isDark(r, c) ? 1 : 0;
  return { size, version: (size - 17) / 4, ecc, dark };
}

/** Integer module scale so the image is at least minPx wide. */
export const qrScale = (m, minPx = 1024, quiet = QUIET) => Math.max(1, Math.ceil(minPx / (m.size + 2 * quiet)));

/** RGBA pixels (black on white), used for PNG export and tests. */
export function qrPixels(m, scale, quiet = QUIET) {
  const n = (m.size + 2 * quiet) * scale, px = new Uint8ClampedArray(n * n * 4).fill(255);
  for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) {
    if (!m.dark[r * m.size + c]) continue;
    for (let y = 0; y < scale; y++) {
      let o = (((r + quiet) * scale + y) * n + (c + quiet) * scale) * 4;
      for (let x = 0; x < scale; x++, o += 4) { px[o] = px[o + 1] = px[o + 2] = 0; }
    }
  }
  return { width: n, height: n, data: px };
}

/** Standalone SVG (one path, crisp edges, white background, quiet zone included). */
export function qrSvg(m, quiet = QUIET) {
  const n = m.size + 2 * quiet; let d = '';
  for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (m.dark[r * m.size + c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * 8}" height="${n * 8}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
