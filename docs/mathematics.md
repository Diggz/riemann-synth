# Mathematics and dataset

## Dataset `zeta-zeros-15115-v1`

| Item | Value |
|---|---|
| Content | Imaginary ordinates γ₁ … γ₁₅₁₁₅ of the nontrivial zeros ρ = ½ + iγ of ζ(s) |
| Entries | 15,115 |
| Range | γ₁ = 14.134725141735 … γ₁₅₁₁₅ = 14134.535372089033 |
| Precision | Stored as JavaScript doubles (12 printed decimals in the CSV); numerical checks agree to ≈10⁻¹¹ |
| File | `src/math/zeta-zeros.js` (frozen; identical to the 1.x table and to `data/riemann_15115_frequencies.csv`) |
| SHA-256 | `03300217eb6510826a7a701c6b8ea596852fba9a54e9fda1f3b075ac379cde63`, over `ZEROS.map(String).join(',')`, which reproduces the stored literals exactly |

**Source.** The ordinates were calculated for RIEMANN on 26 November 2026 (UTC), with a custom C++ program written for the experiment in ChatGPT. An attempt to download Andrew Odlyzko's zero table failed, so no downloaded table was used. The program scans a Riemann–Siegel approximation for sign changes in steps of 0.01, localizes each one with 24 bisection steps, then refines it in double precision with a 12-term Euler–Maclaurin evaluation and up to four Newton steps, parallelized with OpenMP. This is numerical approximation, not interval-certified root isolation. The recovered program is kept unchanged at `tools/riemann_original_zero_generator.cpp` (SHA-256 `a971cb883e3c3e8dd3fbf0ae6e674c7ef71cbd335a53e7322fdbf6aac3bd668b`).

**Original artifact.** `data/riemann_15115_frequencies.csv` has columns `zero_index`, `zeta_zero_ordinate` and `frequency_hz` = 20·γ/γ₁. Its full SHA-256 is `a235eca36f1cb4fcc8b533c8eb557445ce94bcc8c3138cdbe2c58deb33d8e134`. The copy of this hash in the reconciliation notes was truncated to 58 characters, with the middle `…cdbe2c58deb…` lost; the full value above was computed from the file. The app's table is an exact float-for-float match to the CSV (tested on every row), and every listed frequency equals 20·γ/γ₁ within 1×10⁻¹² Hz. The smallest adjacent gap is 0.03769849774926115, and the last frequency is 19999.731484490763 Hz.

**Reproduction (28 November 2026).** I compiled the recovered generator with g++ 13.3.0 (`-O3 -fopenmp`) on Linux x86-64 and ran it with 2 threads. In 2.4 s it reproduced all 15,115 ordinates *bit-for-bit*: the maximum difference from the dataset was 0, and the scan reported "rough count 15115". Other compilers, flags or CPUs may differ in the last digits, because the program uses double-precision transcendental functions.

**Verification.**
- *Original cross-check (26 Nov 2026):* mpmath `zetazero(n).imag` at 20 digits for n = 1, 2, 3, 10, 32, 100, 1000, 5000, 10000 and 15115 gave discrepancies from about 8.5×10⁻¹⁴ to 9.1×10⁻¹², and `nzeros(1000·γ₁)` returned 15,115. The mpmath version was not recorded.
- *Independent recheck (28 Nov 2026):* mpmath 1.4.1 at 25 digits on 46 zeros (1–10, 100, 500, 1000, 2500, 5000, 7500, 10000, 12500, 15000, 15114, 15115 and 25 seeded random indices) gave a maximum error of 1.5×10⁻¹¹. Reference values are in `tests/reference-zeros.json`.

This is numerical evidence, not certified verification of every zero. The CSV prints 12 decimals, but that alone doesn't establish 12 correct decimals; the checks above support agreement to roughly 10⁻¹¹.

**Licensing.** No third-party dataset license was inherited, because the values were computed independently, and US copyright generally does not protect mathematical facts. mpmath (BSD-3-Clause) was used only for verification. On November 29, 2026, the owner, Johnny Diggz LLC, dedicated the CSV to the public domain under CC0 1.0 (see `data/LICENSE.md`). The dedication covers the dataset only, not the app, the code or the audio recordings.

**Credit.** Zeta-zero ordinates independently calculated for RIEMANN by Johnny Diggz in collaboration with ChatGPT, November 26, 2026 (UTC). Numerical cross-checks performed with mpmath (Fredrik Johansson and contributors).

References: mpmath zeta functions (https://mpmath.org/doc/current/functions/zeta.html); mpmath license (https://github.com/mpmath/mpmath/blob/master/LICENSE); NIST DLMF chapter 25 (https://dlmf.nist.gov/25); US Copyright Office FAQ (https://www.copyright.gov/help/faq/faq-protect.html); CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/).

## Frequency mapping

f(k) = f_note × (γₖ / γ_ref)^s

- **Exact modes** (window anchored or zero 1 anchored, with s = 1): the frequency ratios equal the zero ratios exactly. Tested to 10⁻¹² at 44.1, 48 and 96 kHz.
- **Octave folding, spread ≠ 1 and harmonic blend** deliberately alter the ratios. These are labelled as creative modes in the UI.
- **A4 tuning and pitch bend** multiply every partial by the same factor, so the ratios stay exact.
- **Playback limit.** A partial plays only if 20 Hz ≤ f ≤ min(20 kHz, 0.45·sr, 0.49·sr / 2^(bend/12)). The last term keeps a fully bent partial below 0.49·sr, so bending can't alias. At 48 and 96 kHz the limit is 20 kHz, the same as 1.x. Partials outside the limit are muted and counted in the UI. They are never retuned.

## Amplitude and phase

- **Equal:** every partial at amplitude 1, as sine waves aligned at onset.
- **Prime-counting (explicit-formula) weighting:** A(k) ∝ 1/|ρₖ| = 1/√(¼ + γₖ²), with phase φₖ = arg(−1/ρₖ) = π − atan2(γₖ, ½). Each partial is cos(2πfₖt + φₖ). This matches the oscillatory terms −x^ρ/ρ of the explicit formula after removing the common √x growth envelope. It is a sonification, not a complete prime-counting formula.
- **Seeded phases** (a creative mode): φₖ = 2π·u(seed, k), where u comes from the documented PRNG below.
- **Normalization:** one common gain per bank, min(0.23/‖A‖₂, 0.85/ΣA), unchanged from 1.x. Partials are never normalized individually.
- **Phase continuity:** phases are exact at note-on. When a sweep or control change retunes held notes, the oscillators glide and keep running, so their relative phases drift. Nothing is reset.

## Stereo (equal-power)

For pan position p ∈ [−1, 1]: L = cos((p+1)π/4), R = sin((p+1)π/4), so L² + R² = 1 at every position. The engine bus applies √2, so a centered partial is exactly as loud in each channel as in the 1.x mono engine. Changing width doesn't change total energy (tested: ratio 1.000). Mono audition is (L + R)/2.

Position of partial i in a bank:

final = clamp(center + width × base_i, −1, 1). In Mono mode, and for partials below the bass-centering frequency, final = center.

- **Alternating:** odd zero numbers −1 (left), even +1 (right).
- **Spectral gradient:** −1 + 2i/(n−1), from lowest to highest.
- **Seeded constellation:** 2u(seed, k) − 1.
- **Orbital:** 0.35 × the constellation position, plus motion (see below).
- **Zero gaps (creative mapping):** tanh((gₖ − 1)/0.42), where gₖ = (γₖ₊₁ − γₖ) / (2π / log(γₖ/2π)) is the gap normalized by the local mean spacing. Its dataset mean is 1.00 (tested). This is a creative use of gap statistics, not a mathematical result.
- **Spectral clusters:** runs of four adjacent zeros share 2u(seed, ⌊k/4⌋) − 1.
- **Randomness r:** base ← (1−r)·base + r·(2u − 1).

**Motion.** There are eight shared sine LFOs at 0.6×–1.4× the motion rate, with phases 2πg/8. Partial slot i joins group hash(seed, i) mod 8. Its amplitude in pan units is depth × width. Motion changes only position, never frequency (tested).

## Deterministic PRNG

`hash32(seed, i, stream)` is the MurmurHash3 fmix32 finalizer applied to `seed ⊕ (stream+1)·0x632BE5AB ⊕ (i+1)·0x9E3779B9`, using integer arithmetic only (`Math.imul`). That makes it bit-identical in every JavaScript engine. u = hash32 / 2³². Reference values: hash32(1, 0) = 3531914258 and hash32(42, 7, 1) = 3283880276. Changing it would break shared presets, and a test locks these values. `Math.random()` is never used for synthesis.

1.x used a `sin()`-based hash for seeded phases. 2.0 replaces it with this PRNG, so "Equal / seeded phases" has different (but still reproducible) phases than 1.x did.

## What RIEMANN is not

Prime numbers don't emit sound, and the zeta ordinates are dimensionless numbers, not hertz. RIEMANN picks an audible reference frequency and scales the rest proportionally, and that scale is a design choice. The link between the zeros and prime-counting oscillations goes back to Riemann (1859) and the explicit formulas of von Mangoldt and others. It predates any recent AI-assisted research. RIEMANN is a sonification and creative instrument, not a tool for proving or testing the Riemann hypothesis, and it doesn't need the hypothesis to be true in order to work.
