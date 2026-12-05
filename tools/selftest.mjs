import assert from 'node:assert/strict';
import * as dsp from '../js/dsp.js';

let ok = 0;
const t = (name, fn) => { fn(); ok++; console.log(`ok ${ok} - ${name}`); };

t('EQ bands match the observed frequencies', () => {
  assert.deepEqual(dsp.EQ_BANDS, [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
  assert.equal(dsp.EQ_PEAK_Q, 1.41);
  assert.deepEqual(dsp.EQ_PRESETS.natural.g, [0, 0, 0, -1.5, -0.5, 0, 0, 0, 0, 0]);
  assert.deepEqual(dsp.AUTO_TARGET, [-25, -12, -2, 2, 3, 0, -4, -8, -12, -22]);
});

t('FFT of an impulse is flat', () => {
  const n = 256;
  const re = new Float64Array(n), im = new Float64Array(n);
  re[0] = 1;
  dsp.fft(re, im);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(Math.hypot(re[i], im[i]) - 1) < 1e-9);
});

t('FFT round-trip restores the signal', () => {
  const n = 512;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin(i * 0.13);
  const orig = Array.from(re);
  dsp.fft(re, im); dsp.fft(re, im, true);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(re[i] - orig[i]) < 1e-9);
});

t('hum removal attenuates 50 Hz far more than 1 kHz', () => {
  const sr = 48000, n = sr;
  const at = (f) => {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * f * i / sr);
    const y = dsp.removeHum([x], sr, 50)[0];
    let e = 0;
    for (let i = n / 2; i < n; i++) e += y[i] * y[i];
    return Math.sqrt(e / (n / 2));
  };
  assert.ok(at(50) < at(1000) * 0.05, `50Hz=${at(50)} 1kHz=${at(1000)}`);
});

t('LUFS of a 0.1 RMS sine is within a sane range', () => {
  const sr = 48000, n = sr * 3;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.1414 * Math.sin(2 * Math.PI * 1000 * i / sr);
  const l = dsp.measureLUFS([x], sr);
  assert.ok(Number.isFinite(l) && l > -30 && l < -10, `LUFS=${l}`);
});

t('WAV encoder writes a valid 24-bit PCM header', () => {
  const x = new Float32Array(1000).fill(0.5);
  const buf = dsp.encodeWav([x], 48000);
  const dv = new DataView(buf);
  const s = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n));
  assert.equal(s(0, 4), 'RIFF');
  assert.equal(s(8, 4), 'WAVE');
  assert.equal(dv.getUint16(22, true), 1);
  assert.equal(dv.getUint32(24, true), 48000);
  assert.equal(dv.getUint16(34, true), 24);
  assert.equal(dv.getUint32(40, true), 3000);
});

t('iterative loudness matching reaches the target within 0.3 LU', () => {
  const sr = 48000, n = sr * 4;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.03 * Math.sin(2 * Math.PI * 800 * i / sr);
  const r = dsp.normalizeLoudness([x], sr, -14);
  assert.ok(Math.abs(r.after - (-14)) <= 0.3 + 1e-6, `after=${r.after}`);
  assert.ok(dsp.peak(r.out) <= Math.pow(10, -1 / 20) + 1e-4);
});

t('demo generator produces mono 48 kHz audio', () => {
  const [x] = dsp.makeDemo(48000);
  assert.equal(x.length, 48000 * 8);
  assert.ok(dsp.peak([x]) > 0.1);
});

t('click removal finds injected impulses', () => {
  const sr = 48000, n = sr;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.05 * Math.sin(2 * Math.PI * 200 * i / sr);
  for (const at of [8000, 24000, 40000]) for (let j = 0; j < 5; j++) x[at + j] += (j % 2 ? -1 : 1) * 0.5;
  const r = dsp.removeClicks([x], sr, 50, 'large');
  assert.ok(r.clicks.length > 0, 'no clicks detected');
  assert.ok(dsp.peak(r.out) < dsp.peak([x]));
});

console.log(`\n${ok} checks passed.`);
