# Provenance — exact copy of the observed Clean page

This directory contains an exact copy of the public page `https://the original site/clean/`
as downloaded on 2026-12-05, provided here on the explicit statement of the user
that they are the owner/author (the original author, [name removed]).

## What is exact

- `index.html` is the downloaded page with **one** modification: the obfuscated
  2,844-byte domain-lock `<script>` was removed so the page can run from localhost.
- The 1,028,501-byte main application script is **byte-for-byte identical** to the
  downloaded bundle:
  `sha256 b4593ec20e2d315f25a4981c5bc2ad77b2e8ed9caa243fe72a909fdd1fe936f9`.
- All CSS, markup, and inline scripts are unchanged.

## What is not included

- Nothing was re-written, minified differently, or reimplemented here.
- The RNNoise module is still loaded from the original jsDelivr URL, as in the
  source page. This copy therefore needs internet access for AI denoise.
- Cloudflare's beacon script and Google Fonts references are kept exactly as in
  the source page.

## Verification

A 3-second noisy test WAV processed by the live site and by this local copy gave
byte-identical output:

- `sha256 c4e2983040ce0b8335dbefa3d3bd5288d0c27ca9181d7477d07d1ee258c9ff10` — both files
- both 432,044 bytes, "2 clicks removed", −25.0 → −14.7 LUFS

## Rebuild

```bash
node tools/make-original.mjs
```

The build script refuses to run if the expected domain-lock script is not found,
so a partial/incorrect copy cannot be produced silently.

## Rights

Copyright in the original work remains with its author. This copy is included
with the owner's authorization as stated by the person requesting it.
