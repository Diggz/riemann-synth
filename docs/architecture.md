# Architecture

Plain ES modules with no framework, no build step and no dependencies. Every piece of math is a pure function that is shared by the live engine, the offline renderer and the tests.

```
UI (src/app.js) ──getParams()──▶ engine (src/audio/engine.js) ──▶ output bus ──▶ speakers
       │                                │                              ├──▶ analysers (wave, L/R meters, correlation)
       │                                │                              └──▶ recorder worklet ──▶ main thread ──▶ WAV worker
       ├──▶ MIDI (src/midi)             └── math (src/math/mapping.js, zeta-zeros.js)
       └──▶ presets (src/presets) ── URL fragment / localStorage / JSON files
```

## Signal path

The per-partial path is `Oscillator → Gain (amplitude) → StereoPanner → voice envelope → engine bus (×√2)`.

Shared by all voices in an engine:

- one `ConstantSourceNode` carrying pitch bend in cents into every oscillator's `detune`;
- eight motion LFOs, each feeding a gain that is connected to the `pan` parameters of its group.

The output bus is `master level → expression (CC11) → compressor (1.x settings) → [stereo | mono-sum audition] → final → destination`.

The same `createEngine` and `createOutput` run in a live `AudioContext` or an `OfflineAudioContext`. Offline mode skips the timers that live mode uses to clean up nodes.

## Limits in this release

- Live partials and voices are set by the performance profile: at most 512 per voice, 2048 in total and 16 voices (Experimental). The Automatic default matches 1.x: 4 × 128 on touch devices.
- Live recording is capped at 5 minutes on phones and tablets and 20 minutes on desktop. Float32 stereo uses about 384 kB per second of memory.
- Offline render is capped at 300 s per note.
- The Phase 2 Bloom work (thousands of partials) will need the AudioWorklet additive engine and buffered groups described in the spec. The current node-per-partial design is deliberately kept for small banks.

## Timeline, MIDI file and stems

- **Timeline** (`src/perf/timeline.js`). Events are stamped with `AudioContext.currentTime` converted to integer frames at the capture rate, and each carries a sequence number so the order of simultaneous events is preserved.
- **Replay.** Offline replay (`renderTimeline` in `src/audio/offline.js`) groups events by 128-frame render quantum and applies them through `OfflineAudioContext.suspend()`. The same engine functions run as in live play, so two renders agree to about 10⁻⁷. Live replay applies events from an 8 ms polling loop on the audio clock, which is accurate to roughly 10–20 ms.
- **MIDI file** (`src/perf/smf.js`). Uses a single tempo; RIEMANN has no tempo map yet. Synthesis parameters are deliberately not encoded.
- **Stems** (`src/perf/stems.js`). Each stem re-renders the whole timeline with a `partialFilter` that silences partials outside the group. Normalisation is computed on the full bank first, so the common gain is preserved, and output goes through the dry (compressor-free) bus. A stem render costs one full render per group.

## Performance profiles

`src/audio/profiles.js` turns the requested count and polyphony into effective live limits, with a reason string for every reduction. The engine enforces both the per-voice cap and the global cap. Release tails count toward the global cap and are cut quickly before any voice is stolen. Automatic never goes below the 1.x baseline of 4 × 128.

The 512-partial and 16-voice live targets still use node-per-partial Web Audio. A dedicated AudioWorklet additive engine is planned with Bloom (Phase 2); the benchmark is how to judge a given device until then.

## Presets

Schema 1 is `{ format: 'riemann-preset', schema: 1, dataset, engine, name, creator?, params }`. On import, `params` is filtered through a whitelist (`PARAMS` in `presets.js`): each value is coerced to its type and clamped to its range, and unknown keys are dropped. Nothing is ever evaluated.

Share links store a compact array form, base64url-encoded, in `#preset=`. The data never reaches a server. A newer schema is rejected with an explanation, and older schemas go through `MIGRATIONS`. Presets never include MIDI devices, permissions, held notes, master level or polyphony.

## Security

`netlify.toml` sets a strict Content-Security-Policy (`script-src 'self'`, no eval, no inline script), `nosniff`, and a Permissions-Policy that allows only MIDI. The whole app and its tests are verified to run under these headers.
