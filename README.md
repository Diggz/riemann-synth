# RIEMANN / The Music of the Primes

What if the mathematical patterns underlying prime numbers could become a musical instrument?

RIEMANN is a free, browser-based additive synthesizer. Its oscillator frequencies come from the imaginary parts of the first 15,115 nontrivial zeros of the Riemann zeta function: every zero that fits between 20 Hz and 20 kHz when the first zero is placed at 20 Hz.

**Play:** https://riemann.diggz.org/play/
Concept by Johnny Diggz · Diggz Studios · johnny@diggz.org

## The site

| Path | What it is |
|---|---|
| `/` | Landing page: the story, the versions and how it works |
| `/v1/` | The original single-file instrument (November 2026), kept as it was |
| `/v2/` | RIEMANN 2 (beta): stereo field, MIDI, recording and WAV export, performance timeline, MIDI files, stems, share links and QR codes, library, performance profiles, Explore and Studio modes |
| `/play/` | Always forwards to the newest version, so this is the link to share |

## Run locally

ES modules need a web server (`file://` won't work):

```bash
python3 -m http.server 8000      # then open http://localhost:8000/
npm test                         # unit tests (Node 20+; MIDI and ZIP checks also use python3)
npm i --no-save jsqr             # optional: enables the independent QR decode test
```

Browser tests: serve the folder, then open `/tests/integration/engine.html`. It renders audio offline and checks it against the 1.x engine, exact zeta ratios, the stereo laws, pitch bend, sustain, recording, timeline replay and stem reconstruction. `tests/integration/smoke.js` drives the whole v2 UI from inside the page.

## Deploy

Netlify serves this repository as-is, with no build step. `netlify.toml` holds the per-path security headers and the `/play/` redirect. Push to a branch and open a pull request to get a deploy preview, and merge to `main` to go live. To roll back, open Netlify → Deploys → any earlier deploy → **Publish deploy**.

## Layout

```
index.html, landing.css, og-image.png   landing page
v1/index.html                           version 1 (self-contained)
v2/                                     version 2: index.html, styles/, src/, assets/
  src/math/      frozen dataset + pure mapping math
  src/audio/     engine, output bus, offline render, recorder worklet, WAV, profiles, benchmark
  src/midi/      Web MIDI input and MIDI Learn
  src/presets/   schema, validation, share links, local library
  src/perf/      performance timeline, MIDI file export, stems
  src/share/     QR codes, ZIP writer
  src/vendor/    qrcode-generator 1.5.2 (MIT) and its license
data/            the original zero CSV (CC0)
tools/           the historical C++ generator that produced it
tests/           unit + browser tests, independent reference zeros
docs/            mathematics and provenance, architecture, changelog
```

## License

- **Code:** MIT. Copyright (c) 2026 Johnny Diggz LLC.
- **Zeta-zero dataset:** CC0, public domain.
- **Recordings:** CC BY 4.0.
- **Name:** the RIEMANN name and Diggz Studios branding aren't licensed. If you publish a modified version, please give it a different name.

See `NOTICE.md` for details and third-party notices. Build on it, remix it, and tell me what you make.
