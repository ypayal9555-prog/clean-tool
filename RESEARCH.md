# Reverse-engineering notes

Target: `https://the original site/clean/` — a free in-browser voice cleanup tool by
the original author ([name removed]). Analysis date: 2026-12-05.

Tooling: REA MCP (`list_browser_targets`, `analyze_web_bundle`,
`analyze_javascript_application`, `capture_browser_scenario`) plus local static
inspection of the downloaded page. **No JavaScript from the original was executed
in a way that modified the site**; the controlled replay merely loaded the public
page in a headless, isolated browser profile.

## Evidence

| Evidence ID | Operation | Result |
|---|---|---|
| `ev_9c1487ae64e1cf4dbc8356d30849c315aad588b52a65122ea1ad704fed30dee7` | `analyze_web_bundle` | 3 inline scripts, 1,028,362-byte main bundle, no source maps, no routes/fetch endpoints |
| `ev_d4d32b86c470c576c043af513fff35fc92c3a2ab2f8ba7574b8968af685adfa6` | `analyze_javascript_application` | 46,077 AST nodes, 11 findings, partial semantic graph (~9,937 unknowns) |
| `ev_1b56d74c9e204e911a162fd28afdd264d1bbef105bf8fbf3ef38787f93dd93ae` | `capture_browser_scenario` | 4 blob workers, RNNoise CDN script requested 4×, one `POST /cdn-cgi/rum` (Cloudflare), no audio upload |

## Observed facts

1. **Three inline scripts** on the page:
   - 168 B: reads/writes `localStorage["harkatClean.theme"]`.
   - 2,844 B: RC4/Base64-obfuscated domain lock. Decoded allow-list:
     `[domain removed]`, `www.[domain removed]`, `the original site`, `www.the original site`.
     Off-list hosts get `window.__clean_locked = 1`.
   - 1,028,362 B: main app. Begins with `if(window['__clean_locked'])throw 0x0;`.
     Minified/obfuscated: hex numeric literals, single-letter identifiers, no maps.
2. **AI denoise is RNNoise WASM from a CDN**, not embedded model weights:
   ```
   https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js
   ```
   loaded with `await import(url)` → `Rnnoise.load()` → `createDenoiseState()` →
   `processFrame(frame)` → `destroy()`. Runtime capture shows **one CDN request per
   worker (4 total)**.
3. The two ~442,812-char Base64 blobs decode to **MP3 demo audio** (ID3 tag,
   `Lavf60.16.100`), ~332,109 bytes, together with precomputed click positions and
   auto-EQ target metadata. They are *not* model weights.
4. **Four Web Workers** are created from `blob:` URLs. Message protocol observed:
   `init`, `cur`/job counter, `stats`, `prof`, `done`, `aborted`, `rnnfail`, `error`;
   results transfer ArrayBuffers as transferables.
5. Noise pipeline observed in worker (`F0`):
   - click removal (`g`) using 2048-point Hann windows, 24th-order LPC, MAD gating,
     0.5/1.5 ms pre and 2.5/10 ms post windows, sensitivity-scaled threshold;
   - hum removal (`w`) with cascaded notch filters at 50 Hz and 60 Hz harmonics;
   - AI denoise (`m`) with RNNoise frames, 2-frame offset, strength blend (`n`);
   - fallback profile spectral gate (`A`) with 2048 FFT / 512 hop.
6. Second stage (`F1`/`F2`): 10-band EQ (`I`), saturation (`r`, 2× oversampled tanh),
   de-esser (`E`, 5 kHz HP + dual envelopes), leveler (`H` + `a`), and final gain (`P`).
7. **Loudness**: K-weighting high-shelf +4 dB @ 1681 Hz (`0x691`), high-pass
   38 Hz (`0x26`), 100 ms blocks, absolute gate −70 LUFS (`−0x46`), relative gate
   −10 LU. Output readout shows target −14 or −16 LUFS.
8. **Storage**: settings in `harkatClean.settings.v2`, custom EQ presets in
   `harkatClean.eqPresets.v1`, theme in `harkatClean.theme`.
9. **Network**: page, Google Fonts, Cloudflare `beacon.min.js`, jsdelivr RNNoise,
   and `POST https://the original site/cdn-cgi/rum?` (analytics from the beacon).
   The app code contains **no `fetch` / `XMLHttpRequest` calls**; no audio upload
   endpoint exists.

## Later recovery: exact constants (from the downloaded bundle)

A second pass over the minified source recovered the literals that were initially
only inferred. These are now used verbatim by this project:

- EQ band frequencies: `s = [31,63,125,250,500,1000,2000,4000,8000,16000]`;
  peaking Q `V = 1.41`, endpoint shelves Q `0.7071`. (Live playback special-cases
  the shelf endpoints to 45 Hz / 11 kHz; offline processing uses `s`.)
- Voice presets (name, gains, lowcut) were recovered exactly: `flat`, `natural`,
  `warm`, `clear`, `radio`, `podcast`, `deep`, `bright`, `phone`, `boom`.
- Auto-EQ target `e = [-25,-12,-2,2,3,0,-4,-8,-12,-22]` with clamps
  `j = [[-6,0],[-5,2],[-5,5],...,[-5,3]]`. The earlier assumption that the demo
  metadata array `[-1.9,2,...]` was the target was wrong.
- Warmth / clarity / air curves recovered exactly from `Y`.
- Exporter is **24-bit PCM** (`F6*0x3` bytes/sample, `0x18` bits), not 16-bit.
- Final loudness uses iterative matching (`10^((target-lufs)/20)`, up to 3 passes,
  ±0.3 LU tolerance) with a look-ahead peak limiter: 5 ms window, 80 ms release,
  ceiling `10^(-1/20)` ≈ 0.891.
- Denoise blend strength is `1 - (1 - s)²`, `s = strength / 100`.
- Leveler: 90th-percentile RMS threshold −10 dB, 6 dB soft knee, 3:1 reduction.

## Unknowns / limitations

- REA graph coverage is partial; dynamic `import(F5)` is "unresolved, low
  confidence" statically. The CDN request was confirmed at runtime instead.
- Names of minified functions are reconstructed from behaviour, not original source.
- Click interpolation and spectral-gate details are reimplemented from the recovered
  constants and window sizes; they are equivalent in behaviour but not byte-identical.
- The original's separate `a()` post-leveler compressor is approximated by this
  project's sliding-RMS limiter; the exact coefficient path was not fully recovered.
- Static analysis does not prove execution; runtime claims are explicitly from
  the controlled replay evidence only.
- The original's audio decoders and video handling remain browser-dependent.
- The original also contains an effects tab (echo/robot/phone/tape) and a ZIP
  metadata exporter; those are outside the Clean voice chain implemented here.

## Why the tool is built this way

- Vendoring `rnnoise.js` removes the only external runtime dependency so the
  repository works offline and on a git clone without network access.
- DSP lives in a pure module (`js/dsp.js`) so it can be unit-tested in Node.
- Chunk overlap-add is a deliberate quality improvement over the original's
  independent chunk boundaries; it avoids audible seams at the 4-way joins.
