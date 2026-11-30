# Changelog

## 2.0.0-beta.2

- **Slide across the keyboard:** hold the mouse button or a finger down and move across the on-screen keys. Each key you pass plays and the previous one releases, so you can run up and down the keyboard in one gesture. With Hold on, every key you slide over stays latched. Moving off the keys keeps the last note sounding until you let go. Each finger slides on its own, and a note another finger is holding isn't released.

## 2.0.0-beta.1 (site and open source)

- **New site structure:** landing page at `/`, the original instrument frozen at `/v1/`, RIEMANN 2 at `/v2/`, and `/play/` forwarding to the newest version. Each path has its own security headers.
- **Landing page:** the project story, with accurate wording about the August 2026 zeta-zero result. It has version cards with feature lists, a "how it works" section, data provenance and a social preview image.
- **Open source:** the code is MIT, the dataset CC0 and the recordings CC BY 4.0, all © Johnny Diggz LLC. The name and branding are reserved.
- **Navigation:** both versions link back to the landing page and to each other.
- **Naming and credits:** version 2 is titled **RIEMANN.2 (beta)** and shows its exact version (`2.0.0-beta.1`, from `v2/src/version.js`) in the footer and diagnostics. Credits link to Johnny Diggz's About page instead of showing an email address, and the beta note links to the contact page.


## 2.0.0-rc.1 (restored requirements)

### Added
- **Performance timeline:** audio-clock event capture (integer frames), alongside a live recording or on its own. It logs notes with voice IDs, source and channel; velocity; sustain; bend; CC; expression; parameter changes with their ramp constants; presets; drone, hold and sweep; mono audition; panic; and forced note-offs (voice stealing, end of take). Paused time can be removed or kept as silence. You can save, load, clear and replay a session live, or render it offline sample-accurately through the same engine (`OfflineAudioContext.suspend` at render-quantum boundaries). Imports are validated and never autoplay.
- **Standard MIDI file export:** type 0 or type 1, 480 PPQ, tempo selectable (default 120 BPM). Includes notes, velocity, channel, CC64, pitch bend with an RPN bend-range declaration, CC11 and other received CCs. Hanging notes are closed at the end. The export warns about everything MIDI can't represent. Tested with mido, an independent parser.
- **Per-group stems:** 4, 8, 16 or 32 groups, by index band, log-frequency band or spatial cluster. Stems are dry and pre-master with a common gain, and come with a dry mix, a separately labelled master mix and a JSON manifest, all in a ZIP. Memory is estimated before rendering, there are device limits, and you can cancel. The reconstruction error is measured before quantisation and reported.
- **QR codes:** generated locally with qrcode-generator 1.5.2 (MIT; license in `src/vendor/`) at ECC M with a 4-module quiet zone. Download as PNG (≥1024 px, integer scale) or SVG, plus copy and share. Verified with jsQR, an independent decoder, including the image the app itself draws.
- **Library groups:** Favourites, My presets, Imported (imports are saved automatically), Recently used and Factory.
- **Performance profiles:** Automatic, Mobile, Studio and Experimental, with per-voice and global partial caps (release tails count toward the cap) and polyphony up to 16. The effective limits are always shown. Presets and offline renders keep the requested values. The oscillator count range is now up to 512.
- **Diagnostics panel and on-device benchmark:** reports only measured values; anything unavailable is labelled as such. Includes a copyable report with no personal data.
- **Explore and Studio modes** on the same state, plus exact/creative ratio and live/offline indicators, focus outlines and reduced-motion support. The archive is labelled as not recorded.
- **Dataset provenance:** the original CSV and the generator source are added and documented. The generator, recompiled here, reproduces the dataset bit-for-bit.

### Fixed
- **Note release (present since 1.x).** In Chrome, releasing a note after its attack ramp started the release from the end of the attack instead of the current level. A note held for 1 s dropped to about 45% at note-off; longer notes dropped further, close to a click. Confirmed in live and offline contexts, and now fixed by anchoring the release level. A test checks that the release starts at the held level and reaches half level mid-release.


## 2.0.0-alpha.1 (Phase 1: Playability)

### Added
- **Stereo field:** seven spatial modes with equal-power per-partial panning, width, center, randomness, motion rate and depth, bass centering and a seed. Includes L/R peak meters, a correlation meter, mono audition and a stereo-field view.
- **MIDI:** Web MIDI input, device and channel selection (including Omni), hot-plug, activity light, velocity with adjustable sensitivity, sustain (CC64), pitch bend with adjustable range, All Notes Off (CC123), All Sound Off (CC120), MIDI Learn with saved mappings and reset, A4 tuning from 400 to 480 Hz, and an optional 8-voice polyphony mode. Notes are released when a device disconnects, the input or channel changes, or the tab is hidden.
- **Recording:** live AudioWorklet capture of the master output with record, pause, resume, stop, preview, download and discard, plus per-device length limits. Offline render at 44.1, 48 or 96 kHz, in mono or stereo, with an optional release tail. WAV encoding (16-bit, 24-bit or 32-bit float) runs in a worker, with TPDF dither, common-gain peak normalization and NaN/Inf protection. File names follow `RIEMANN-<preset>-YYYY-MM-DD-HHMMSS.wav`.
- **Presets:** versioned schema, share links in the URL fragment (Web Share on touch devices, otherwise clipboard), local library (save, save as new, rename, delete), JSON export and import, reset to factory, and automatic restore of the last session. Opening a shared link never starts audio by itself.
- **Other:** a "Contributing now" partial count, a phase-seed control, a Panic button beside the keyboard, dataset details in the page, security headers, and a test suite (32 unit tests, 22 offline-audio browser tests, 21 end-to-end UI checks).

### Changed
- The app is now split into modules, and the maximum-spectrum recordings are separate MP3 files instead of being embedded, so the first page load is about 2.4 MB lighter.
- Seeded phases use a documented integer PRNG (`hash32`). Seeded-phase presets have new (still reproducible) phases.
- The live playback limit also reserves room for a full pitch bend. This changes the limit only below about 44.1 kHz, and only for partials above roughly 19.25 kHz.

### Fixed
- A note-off scheduled in the future (offline renders) no longer fades the whole note.

### Preserved
- All six factory presets, the dataset (byte-identical, with a checksum), all mapping and weighting modes, the keyboard and touch behaviour (including the long-press fix), the visualizations, the archive recordings, Safari-safe audio start, the math text and the attribution. In Mono mode the factory presets match the 1.x engine to within 1×10⁻⁷.

## 1.x
- Single-file proof of concept: 15,115 zeros, six presets, a two-octave keyboard, sweep and drone, spectrum and waveform views, and two 20-second maximum-spectrum recordings.
