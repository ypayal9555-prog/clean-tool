/**
 * Cross-check this project's constants against the observed bundle.
 *
 * Usage:
 *   node tools/verify-exact.mjs [path-to-observed-script3.js]
 *
 * The bundle path defaults to the analysis copy in the temp folder. When it is
 * unavailable, the constant-comparison checks are reported as SKIP, while the
 * self-contained checks (WAV layout, limiter, offline-ness, vendor hash) still run.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dsp from '../js/dsp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fallback = 'C:/Users/Payal/AppData/Local/Temp/opencode/clean-re-scripts/script3.js';
const bundlePath = process.argv[2] || process.env.CLEAN_ORIGINAL_BUNDLE || fallback;
const src = fs.existsSync(bundlePath) ? fs.readFileSync(bundlePath, 'utf8') : null;

let pass = 0, fail = 0, skip = 0;
const ok = (name) => { pass++; console.log(`PASS  ${name}`); };
const no = (name, detail) => { fail++; console.log(`FAIL  ${name} — ${detail}`); };
const skipped = (name) => { skip++; console.log(`SKIP  ${name} (bundle unavailable)`); };
const eq = (name, a, b) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  A === B ? ok(name) : no(name, `${A} != ${B}`);
};

function evalLiteral(text) {
  return Function(`"use strict"; return (${text});`)();
}
function grab(re) {
  const m = src.match(re);
  return m ? m[1] : null;
}

console.log(`Observed bundle: ${src ? bundlePath : 'not found'}\n`);

/* ---------------------------------------------- constant comparisons */

if (src) {
  const sText = grab(/const s=(\[[0-9a-fx,]+\])/i);
  const s = sText ? evalLiteral(sText) : null;
  eq('EQ band frequencies', s, dsp.EQ_BANDS);

  const v = src.match(/,V=([\d.]+),K=/);
  v ? eq('Peaking Q', Number(v[1]), dsp.EQ_PEAK_Q) : no('Peaking Q', 'not found');

  const kText = grab(/K=(\{.*?\}),Y=/s);
  const K = kText ? evalLiteral(kText) : null;
  if (K) {
    eq('Preset keys', Object.keys(K), Object.keys(dsp.EQ_PRESETS));
    for (const key of Object.keys(K)) {
      const ours = dsp.EQ_PRESETS[key];
      if (!ours) { no(`Preset ${key}`, 'missing locally'); continue; }
      eq(`Preset ${key} gains`, K[key].g, ours.g);
      eq(`Preset ${key} lowcut`, !!K[key].lowcut, !!ours.lowcut);
      eq(`Preset ${key} name`, K[key].name, ours.name);
    }
  } else no('Presets', 'could not parse K');

  const yText = grab(/Y=(\{.*?\}),e=/s);
  const Y = yText ? evalLiteral(yText) : null;
  if (Y) for (const key of ['warmth', 'clarity', 'air'])
    eq(`Shape ${key}`, Y[key], dsp.SHAPE_CURVES[key]);
  else no('Shape curves', 'could not parse Y');

  const eText = grab(/,e=(\[[^\]]*\]),j=/);
  const e = eText ? evalLiteral(eText) : null;
  eq('Auto-EQ target', e, dsp.AUTO_TARGET);

  const jText = grab(/,j=(\[\[.*?\]\]);function/s);
  const j = jText ? evalLiteral(jText) : null;
  eq('Auto-EQ clamps', j, dsp.AUTO_LIMITS);

  const rn = src.match(/@shiguredo\/rnnoise-wasm@([\d.]+)\/dist\/rnnoise\.js/);
  rn ? ok(`RNNoise version ${rn[1]} referenced`) : no('RNNoise version', 'not found');

  for (const [label, needle] of [
    ['LPC order / windows', '0x18,FF=0x800,FZ=0x400'],
    ['LUFS high-shelf 1681 Hz', '0x691'],
    ['LUFS high-pass 38 Hz', '0x26'],
    ['LUFS absolute gate -70', '-0x46'],
    ['De-esser 5 kHz', '0x1388'],
    ['48 kHz recording', '0xbb80'],
    ['24-bit WAV', '0x22,0x18'],
    ['24-bit sample scale', '0x7fffff'],
    ['localStorage settings key', 'harkatClean.settings.v2'],
    ['localStorage EQ key', 'harkatClean.eqPresets.v1'],
    ['localStorage theme key', 'harkatClean.theme'],
  ]) {
    src.includes(needle) ? ok(`Observed: ${label}`) : no(`Observed: ${label}`, 'literal absent');
  }
} else {
  for (const n of ['EQ bands', 'Peaking Q', 'Presets', 'Shapes', 'Auto-EQ target',
    'Auto-EQ clamps', 'RNNoise version', 'Observed literals']) skipped(n);
}

/* ------------------------------------------------- self-contained checks */

const sr = 48000;
const wav = Buffer.from(dsp.encodeWav([new Float32Array(10).fill(1)], sr));
const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
dv.getUint16(34, true) === 24 ? ok('WAV bit depth = 24') : no('WAV bit depth', String(dv.getUint16(34, true)));
dv.getUint32(40, true) === 30 ? ok('WAV data chunk = 30 bytes') : no('WAV data chunk', String(dv.getUint32(40, true)));
wav.length === 74 ? ok('WAV total size = 74 bytes') : no('WAV total size', String(wav.length));
(dv.getUint8(44) === 0xff && dv.getUint8(45) === 0xff && dv.getUint8(46) === 0x7f)
  ? ok('WAV sample = 0x7fffff') : no('WAV sample bytes', `${dv.getUint8(44)},${dv.getUint8(45)},${dv.getUint8(46)}`);

const ceiling = Math.pow(10, -1 / 20);
const lim = dsp.lookaheadLimiter([new Float32Array(sr).fill(1)], sr);
dsp.peak(lim) <= ceiling + 1e-6 ? ok('Limiter ceiling = 10^(-1/20)') : no('Limiter ceiling', String(dsp.peak(lim)));

const n = sr * 3;
const sine = new Float32Array(n);
for (let i = 0; i < n; i++) sine[i] = 0.03 * Math.sin(2 * Math.PI * 800 * i / sr);
const matched = dsp.normalizeLoudness([sine], sr, -14);
Math.abs(matched.after + 14) <= 0.3 ? ok(`Iterative LUFS match (-14 → ${matched.after.toFixed(2)})`)
  : no('Iterative LUFS match', String(matched.after));

const dspSrc = fs.readFileSync(path.join(root, 'js/dsp.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const workerSrc = fs.readFileSync(path.join(root, 'js/worker.js'), 'utf8');
// The root /index.html is the exact copy and intentionally keeps the original
// jsDelivr, Cloudflare and Google Fonts URLs. Only the study JS files are checked.
const all = dspSrc + appSrc + workerSrc;
!/https?:\/\//.test(all) ? ok('No external URLs in study JS sources') : no('External URL found', 'http(s) literal');
!/fetch\s*\(|XMLHttpRequest|cdn\.jsdelivr|analytics|beacon/.test(all)
  ? ok('No fetch / CDN / analytics in app sources') : no('Network code found', 'fetch/CDN/analytics literal');
for (const k of ['harkatClean.settings.v2', 'harkatClean.eqPresets.v1'])
  appSrc.includes(k) ? ok(`App uses ${k}`) : no(`App missing ${k}`, 'absent');

const vendor = fs.readFileSync(path.join(root, 'vendor/rnnoise.js'));
const hash = crypto.createHash('sha256').update(vendor).digest('hex');
const expected = 'E6958293A0118BF9860CB2753332F7562531CC987C914552C426CD7D7180A63E'.toLowerCase();
hash === expected ? ok('Vendored RNNoise matches npm 2025.1.5') : no('Vendor hash', hash);

console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped.`);
process.exit(fail ? 1 : 0);
