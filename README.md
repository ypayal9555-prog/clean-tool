# clean — exact local copy of the observed Clean page

Owner-authorized exact copy of `https://the original site/clean/`. No alternate
implementation is exposed as a tool anymore.

```bash
node serve.js
# http://127.0.0.1:8080/
```

## Pages

- `/` → exact copy (default)
- `/original/` → the source copy used to build `/`
- `/clean-room.html` → alias of the exact copy (same file, same hash)

All three pages are byte-identical: `sha256 f9399ca2340a0c9183489ccabdac9c033b1a6147771f06e3df7f7368584b0d69`.

## Exactly same as the live site

- Main application script (1,028,501 bytes): `sha256 b4593ec20e2d315f25a4981c5bc2ad77b2e8ed9caa243fe72a909fdd1fe936f9`
- CSS, markup, inline scripts, icons, shortcuts, theme
- Full DSP pipeline: LPC click removal, 50/60 Hz hum notch, RNNoise WASM AI denoise,
  profile spectral gate, 10-band EQ, auto-EQ, de-esser, leveler, limiter, saturation
- All voice presets, EQ bands, LUFS constants, −14/−16 targets
- 24-bit PCM WAV export
- Effects tab (echo / robot / phone / tape) and ZIP metadata export
- Embedded demo MP3, Cloudflare analytics beacon, Google Fonts
- localStorage keys and defaults
- **Audio output is byte-identical** to the live site:
  `sha256 c4e2983040ce0b8335dbefa3d3bd5288d0c27ca9181d7477d07d1ee258c9ff10`
  (432,044 bytes, "2 clicks removed", −25.0 → −14.7 LUFS)

## The only change

The obfuscated 2,844-byte domain-lock `<script>` was removed so the page runs on
localhost. That is why the full `index.html` hash differs from the raw download by
2,861 bytes, while the main application script is unchanged. This copy still needs
internet access for RNNoise (jsDelivr), the beacon and fonts — exactly like the live
site; those URLs were not changed.

Rebuild: `node tools/make-original.mjs`. Provenance: `original/LICENSE-ORIGINAL.md`.

## Verification

```bash
node tools/selftest.mjs       # 9 DSP checks
node tools/verify-exact.mjs   # 61 checks, 0 failures
```

## Repository extras (not part of the tool)

`README.md`, `RESEARCH.md`, `LICENSE`, `package.json`, `serve.js`, `tools/*.mjs`,
`vendor/` (RNNoise copy identical to npm 2025.1.5), plus `js/`, `styles.css` and
`guide.html`, which are an earlier independent study implementation kept only for
study/tests. They are not used by any page and are not bit-identical; ignore them
for production use.

## License

MIT for this repository wrapper. The vendored RNNoise build is Apache-2.0
(`vendor/LICENSE-rnnoise.txt`). Rights in the original Clean tool remain with
the original author; this copy is included with the owner's authorization.
