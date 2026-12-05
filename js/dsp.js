/**
 * dsp.js — voice cleanup DSP core.
 *
 * Reconstructed from the observable behaviour of the original author "Clean"
 * (see README.md / RESEARCH.md). No code from the original site is copied.
 *
 * All functions are pure enough to run in a Web Worker or in Node (selftest).
 */

/** Exact 10-band frequencies recovered from the observed bundle. */
export const EQ_BANDS = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
/** Peaking-band Q (endpoints use 0.7071). */
export const EQ_PEAK_Q = 1.41;

/** Exact presets recovered from the observed bundle. */
export const EQ_PRESETS = {
  flat: { name: 'Flat', g: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], lowcut: false },
  natural: { name: 'Natural', g: [0, 0, 0, -1.5, -0.5, 0, 0, 0, 0, 0], lowcut: true },
  warm: { name: 'Warm', g: [0, 2, 4, 1, -2, 0, 0, -1, -2, -3], lowcut: true },
  clear: { name: 'Clear', g: [0, 0, -1, -3, -1.5, 0, 2, 4, 3, 3], lowcut: true },
  radio: { name: 'Radio', g: [-6, -2, 3, 0, -3, 0, 4, 6, 2, 0], lowcut: true },
  podcast: { name: 'Podcast', g: [0, 1, 3, 1, -3, -1, 1, 3, 2, 1], lowcut: true },
  deep: { name: 'Deep Voice', g: [0, 3, 5, 2, -2, -1, 0, 0, 0, -1], lowcut: false },
  bright: { name: 'Bright/YouTube', g: [0, 0, -1, -3, -1, 0, 2, 4, 6, 6], lowcut: true },
  phone: { name: 'Phone Call', g: [-15, -15, -15, -9, 2, 8, 10, 4, -12, -15], lowcut: true },
  boom: { name: 'Remove Boom', g: [0, -4, -6, -4, 0, 0, 0, 0, 0, 0], lowcut: true },
};

/** Exact auto-EQ target curve and per-band clamp ranges. */
export const AUTO_TARGET = [-25, -12, -2, 2, 3, 0, -4, -8, -12, -22];
export const AUTO_LIMITS = [[-6, 0], [-5, 2], [-5, 5], [-5, 5], [-5, 5],
  [-5, 5], [-5, 5], [-5, 5], [-5, 5], [-5, 3]];
export const SHAPE_CURVES = {
  warmth: [0, 0.5, 1, 0.6, 0, 0, 0, 0, 0, 0],
  clarity: [0, 0, 0, 0, 0, 0.3, 0.8, 1, 0.4, 0],
  air: [0, 0, 0, 0, 0, 0, 0, 0, 0.6, 1],
};

export function cloneGains(name) {
  const p = EQ_PRESETS[name] || EQ_PRESETS.natural;
  return p.g.slice();
}

/* ------------------------------------------------------------------ FFT */

/** In-place radix-2 FFT. re/im must be power-of-two Float64Array. */
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
  return [re, im];
}

/* --------------------------------------------------------------- biquads */

function biquadCoeffs(type, sr, freq, Q, gainDb) {
  const f = Math.max(1, Math.min(freq, sr * 0.499));
  const w0 = 2 * Math.PI * f / sr;
  const cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = sw / (2 * Math.max(0.0001, Q));
  const A = Math.pow(10, gainDb / 40);
  const sq = 2 * Math.sqrt(A);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'lowpass':
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'highpass':
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'notch':
      b0 = 1; b1 = -2 * cw; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'peaking':
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
    case 'lowshelf':
      b0 = A * ((A + 1) - (A - 1) * cw + sq * alpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cw);
      b2 = A * ((A + 1) - (A - 1) * cw - sq * alpha);
      a0 = (A + 1) + (A - 1) * cw + sq * alpha;
      a1 = -2 * ((A - 1) + (A + 1) * cw);
      a2 = (A + 1) + (A - 1) * cw - sq * alpha; break;
    case 'highshelf':
      b0 = A * ((A + 1) + (A - 1) * cw + sq * alpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cw);
      b2 = A * ((A + 1) + (A - 1) * cw - sq * alpha);
      a0 = (A + 1) - (A - 1) * cw + sq * alpha;
      a1 = 2 * ((A - 1) - (A + 1) * cw);
      a2 = (A + 1) - (A - 1) * cw - sq * alpha; break;
    default:
      b0 = 1; b1 = 0; b2 = 0; a0 = 1; a1 = 0; a2 = 0;
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** Apply one biquad to a single channel, returning a new Float32Array. */
export function biquad(x, sr, type, freq, Q = 0.7071, gainDb = 0) {
  const [b0, b1, b2, a1, a2] = biquadCoeffs(type, sr, freq, Q, gainDb);
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

/** 10-band EQ + optional 50 Hz high-pass (low cut). */
export function applyEQ(chans, sr, gains, lowcut) {
  if (!gains || !gains.some(g => Math.abs(g) > 0.01) && !lowcut) return chans;
  let out = chans;
  for (let b = 0; b < 10; b++) {
    const g = gains[b] || 0;
    if (Math.abs(g) <= 0.01) continue;
    const type = b === 0 ? 'lowshelf' : b === 9 ? 'highshelf' : 'peaking';
    const Q = b === 0 || b === 9 ? 0.7071 : EQ_PEAK_Q;
    out = out.map(ch => biquad(ch, sr, type, EQ_BANDS[b], Q, g));
  }
  if (lowcut) out = out.map(ch => biquad(ch, sr, 'highpass', 50, 0.7071));
  return out;
}

/* ------------------------------------------------------------BS.1770 LUFS */

function kWeight(ch, sr) {
  let y = biquad(ch, sr, 'highshelf', 1681, 0.7071, 4);
  return biquad(y, sr, 'highpass', 38, 0.5);
}

function toLUFS(mean) {
  return -0.691 + 10 * Math.log10(mean + 1e-15);
}

/** Integrated loudness: 100 ms blocks, -70 LU absolute gate, -10 LU relative gate. */
export function measureLUFS(chans, sr) {
  const block = Math.max(1, Math.round(0.1 * sr));
  const weighted = chans.map(ch => kWeight(ch, sr));
  const len = weighted[0] ? weighted[0].length : 0;
  const nBlocks = Math.floor(len / block);
  if (!nBlocks) return -70;
  const energies = new Float64Array(nBlocks);
  for (let b = 0; b < nBlocks; b++) {
    let e = 0;
    for (let ch = 0; ch < weighted.length; ch++) {
      const a = weighted[ch];
      for (let i = b * block; i < (b + 1) * block; i++) e += a[i] * a[i];
    }
    energies[b] = e / (block * weighted.length);
  }
  const absGate = -70;
  let above = Array.from(energies).filter(e => toLUFS(e) > absGate);
  if (!above.length) return -70;
  const relGate = toLUFS(above.reduce((s, v) => s + v, 0) / above.length) - 10;
  above = above.filter(e => toLUFS(e) > relGate);
  if (!above.length) return -70;
  return toLUFS(above.reduce((s, v) => s + v, 0) / above.length);
}

export function peak(chans) {
  let p = 0;
  for (const ch of chans) for (let i = 0; i < ch.length; i++) p = Math.max(p, Math.abs(ch[i]));
  return p;
}

/* --------------------------------------------------------- click removal */

function levinson(r, order) {
  const a = new Float64Array(order + 1);
  const tmp = new Float64Array(order + 1);
  a[0] = 1;
  let err = r[0];
  if (err <= 0) return null;
  for (let i = 1; i <= order; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    tmp.set(a);
    for (let j = 1; j < i; j++) a[j] = tmp[j] + k * tmp[i - j];
    a[i] = k;
    err *= 1 - k * k;
    if (err <= 1e-12) break;
  }
  return a;
}

/** LPC-residual based impulse/click removal. Returns {out, clicks}. */
export function removeClicks(chans, sr, sens = 50, size = 'large', progress) {
  const win = 2048, hop = 1024, order = 24;
  const sensF = sens / 100;
  const preMs = size === 'large' ? 1.5 : 0.5;
  const postMs = size === 'large' ? 10 : 2.5;
  const pre = Math.max(3, Math.round(sr * preMs / 1000));
  const post = Math.round(sr * postMs / 1000);
  const mult = 24 - 12 * sensF;
  const clicks = [];
  const out = chans.map(ch => Float32Array.from(ch));
  for (let c = 0; c < chans.length; c++) {
    const x = chans[c], y = out[c];
    const winFn = new Float64Array(win);
    for (let i = 0; i < win; i++) winFn[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / win);
    for (let start = 0; start + win <= x.length; start += hop) {
      const wx = new Float64Array(win);
      for (let i = 0; i < win; i++) wx[i] = x[start + i] * winFn[i];
      const r = new Float64Array(order + 1);
      for (let lag = 0; lag <= order; lag++) {
        let s = 0;
        for (let i = lag; i < win; i++) s += wx[i] * wx[i - lag];
        r[lag] = s;
      }
      const a = levinson(r, order);
      if (!a) continue;
      const idx = [], med = [];
      for (let i = order; i < win; i++) {
        // a[0] = 1, so the LPC residual is x[i] + sum(a[j] * x[i-j]).
        let residual = x[start + i];
        for (let j = 1; j <= order; j++) residual += a[j] * x[start + i - j];
        med.push(Math.abs(residual));
        idx.push(start + i);
      }
      const sorted = Float64Array.from(med).sort();
      const mad = 1.4826 * sorted[Math.floor(sorted.length / 2)] + 1e-12;
      const thr = mult * mad;
      for (let k = 0; k < med.length; k++) {
        if (med[k] <= thr) continue;
        const at = idx[k];
        clicks.push({ ch: c, start: (at - pre) / sr, end: (at + post) / sr, amp: med[k] });
        const from = Math.max(0, at - pre), to = Math.min(x.length, at + post);
        const left = x[Math.max(0, from - 1)], right = x[Math.min(x.length - 1, to)];
        for (let i = from; i < to; i++) {
          const t = (i - from) / Math.max(1, to - from - 1);
          y[i] = left * (1 - t) + right * t;
        }
      }
      if (progress && (start / hop) % 1500 === 0) progress();
    }
  }
  clicks.sort((a, b) => a.start - b.start);
  return { out, clicks };
}

/* ------------------------------------------------------------ hum removal */

/** Cascaded notch filters at hum harmonics (50/60 Hz), Q 30 then 25+3n. */
export function removeHum(chans, sr, hz = 50) {
  let out = chans;
  for (let n = 1; n <= 8; n++) {
    const f = hz * n;
    if (f >= sr / 2) break;
    const Q = n === 1 ? 30 : 25 + 3 * n;
    out = out.map(ch => biquad(ch, sr, 'notch', f, Q));
  }
  return out;
}

/* -------------------------------------------------------------- denoisers */

const nextTick = () => new Promise(r => setTimeout(r, 0));

/** RNNoise WASM denoise. `rnnoise` is a loaded Rnnoise instance. */
export async function aiDenoise(rnnoise, chans, strength = 85, progress) {
  const frame = rnnoise.frameSize;
  const F = frame * 2;
  const out = [];
  for (let c = 0; c < chans.length; c++) {
    const x = chans[c];
    const st = rnnoise.createDenoiseState();
    const padded = new Float32Array(x.length + F);
    padded.set(x, 0);
    const buf = new Float32Array(frame);
    const clean = new Float32Array(padded.length);
    const frames = Math.ceil(padded.length / frame);
    for (let n = 0; n < frames; n++) {
      for (let i = 0; i < frame; i++) {
        const at = n * frame + i;
        buf[i] = at < x.length ? x[at] * 32768 : 0;
      }
      st.processFrame(buf);
      for (let i = 0; i < frame; i++) clean[n * frame + i] = buf[i] / 32768;
      if (n % 1500 === 0) { if (progress) progress(); await nextTick(); }
    }
    st.destroy();
    const den = new Float32Array(x.length);
    const k = 1 - Math.pow(1 - Math.min(1, Math.max(0, strength / 100)), 2);
    for (let i = 0; i < x.length; i++) den[i] = x[i] + (clean[i + F] - x[i]) * k;
    out.push(den);
  }
  return out;
}

/** Number of frames of noise profile (lowest-energy 20%) for spectral gating. */
export function buildNoiseProfile(chans, sr) {
  const N = 2048, H = 512, bins = N / 2 + 1;
  const frames = [];
  for (let c = 0; c < chans.length; c++) {
    const x = chans[c];
    const win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    for (let start = 0; start + N <= x.length; start += H) {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) re[i] = x[start + i] * win[i];
      fft(re, im);
      const p = new Float64Array(bins);
      for (let i = 0; i < bins; i++) p[i] = re[i] * re[i] + im[i] * im[i];
      frames.push(p);
    }
  }
  if (!frames.length) return new Float64Array(bins);
  frames.sort((a, b) => {
    let ea = 0, eb = 0;
    for (let i = 0; i < bins; i++) { ea += a[i]; eb += b[i]; }
    return ea - eb;
  });
  const take = Math.max(1, Math.floor(frames.length * 0.2));
  const prof = new Float64Array(bins);
  for (let k = 0; k < take; k++) for (let i = 0; i < bins; i++) prof[i] += frames[k][i] / take;
  return prof;
}

/** Profile-based spectral gate (offline fallback when RNNoise is unavailable). */
export async function profileDenoise(chans, sr, strength = 85, profile, progress) {
  const N = 2048, H = 512, bins = N / 2 + 1;
  const str = Math.min(1, Math.max(0, strength / 100));
  const gain = 1 + 2.5 * str;
  const floor = Math.pow(10, -(6 + 24 * str) / 20);
  const prof = profile && profile.length === bins ? profile : buildNoiseProfile(chans, sr);
  const out = [];
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  for (let c = 0; c < chans.length; c++) {
    const x = chans[c];
    const y = new Float32Array(x.length);
    const norm = new Float64Array(N);
    for (let i = 0; i < N; i++) norm[i] = win[i];
    const frames = Math.ceil((x.length + N) / H);
    let n = 0;
    for (let start = -N + H; start < x.length; start += H, n++) {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const at = start + i;
        re[i] = (at >= 0 && at < x.length ? x[at] : 0) * win[i];
      }
      fft(re, im);
      const g = new Float64Array(bins);
      for (let i = 0; i < bins; i++) {
        const p = re[i] * re[i] + im[i] * im[i];
        const ratio = p / (prof[i] + 1e-12);
        const a = ratio > 1 ? Math.pow(ratio, gain / 2) : Math.pow(ratio, gain);
        g[i] = Math.max(floor, Math.min(1, a));
      }
      g[0] = 0; g[bins - 1] = 0;
      // reconstruct with the original complex spectrum scaled by the gains
      const ire = new Float64Array(N), iim = new Float64Array(N);
      for (let i = 0; i < bins; i++) {
        ire[i] = re[i] * g[i];
        iim[i] = im[i] * g[i];
        if (i > 0 && i < N / 2) {
          ire[N - i] = ire[i];
          iim[N - i] = -iim[i];
        }
      }
      fft(ire, iim, true);
      for (let i = 0; i < N; i++) {
        const at = start + i;
        if (at >= 0 && at < x.length) y[at] += ire[i] / Math.max(1e-6, norm[i]);
      }
      if (progress && n % 500 === 0) { progress(); await nextTick(); }
    }
    out.push(y);
  }
  return out;
}

/** Stage 1: clicks, hum, noise. */
export async function cleanStage1(chans, sr, hv, rnnoise, profile, progress) {
  let x = chans;
  const clicks = [];
  if (hv.click && hv.click.on) {
    const r = removeClicks(x, sr, hv.click.sens, hv.click.size, progress);
    x = r.out;
    clicks.push(...r.clicks);
  }
  if (hv.hum && hv.hum.on) x = removeHum(x, sr, hv.hum.hz || 50);
  if (hv.nr === 'ai' && rnnoise) {
    x = await aiDenoise(rnnoise, x, hv.str ?? 85, progress);
  } else if (hv.nr === 'profile') {
    x = await profileDenoise(x, sr, hv.str ?? 85, profile, progress);
  }
  return { den: x, clicks };
}

/* ------------------------------------------------------------- stage two */

function envelope(x, sr, attackMs, releaseMs) {
  const a = Math.exp(-1 / (attackMs / 1000 * sr));
  const r = Math.exp(-1 / (releaseMs / 1000 * sr));
  const env = new Float32Array(x.length);
  let v = 0;
  for (let i = 0; i < x.length; i++) {
    const m = Math.abs(x[i]);
    v = m > v ? a * v + (1 - a) * m : r * v + (1 - r) * m;
    env[i] = v;
  }
  return env;
}

function rmsEnvelope(x, sr, attackMs, releaseMs) {
  const a = Math.exp(-1 / (attackMs / 1000 * sr));
  const r = Math.exp(-1 / (releaseMs / 1000 * sr));
  const env = new Float32Array(x.length);
  let v = 0;
  for (let i = 0; i < x.length; i++) {
    const m = x[i] * x[i];
    v = m > v ? a * v + (1 - a) * m : r * v + (1 - r) * m;
    env[i] = Math.sqrt(Math.max(0, v));
  }
  return env;
}

function meanChannel(chans) {
  const m = new Float32Array(chans[0] ? chans[0].length : 0);
  for (const ch of chans) for (let i = 0; i < m.length; i++) m[i] += ch[i] / chans.length;
  return m;
}

function deess(chans, sr) {
  const mean = meanChannel(chans);
  let hp = biquad(mean, sr, 'highpass', 5000, 0.7071);
  hp = biquad(hp, sr, 'highpass', 5000, 0.7071);
  const fast = envelope(hp, sr, 1, 60);
  const slow = envelope(mean, sr, 5, 120);
  const g = new Float32Array(mean.length);
  let smooth = 1;
  const rel = Math.exp(-1 / (0.04 * sr));
  for (let i = 0; i < g.length; i++) {
    let v = 1;
    const limit = 0.3 * slow[i];
    if (fast[i] > limit && fast[i] > 1e-4) v = Math.pow(limit / fast[i], 0.75);
    smooth = v < smooth ? v : rel * smooth + (1 - rel) * v;
    g[i] = Math.max(0.2, smooth);
  }
  return chans.map(ch => {
    const h = biquad(ch, sr, 'highpass', 5000, 0.7071);
    const h2 = biquad(h, sr, 'highpass', 5000, 0.7071);
    const y = new Float32Array(ch.length);
    for (let i = 0; i < y.length; i++) y[i] = ch[i] - h2[i] + h2[i] * g[i];
    return y;
  });
}

/** Single-band downward leveler with 90th-percentile threshold and 3:1 soft knee. */
export function levelerThreshold(chans, sr) {
  const m = meanChannel(chans);
  const env = rmsEnvelope(m, sr, 10, 200);
  const idx = [];
  for (let i = 0; i < env.length; i += 64) idx.push(10 * Math.log10(env[i] * env[i] + 1e-12));
  idx.sort((a, b) => a - b);
  const p90 = idx[Math.floor(idx.length * 0.9)] ?? -10;
  return p90 - 10;
}

function applyLeveler(chans, sr, thr) {
  const m = meanChannel(chans);
  const env = rmsEnvelope(m, sr, 10, 200);
  const g = new Float32Array(m.length);
  const ratio = 3, knee = 6;
  for (let i = 0; i < m.length; i++) {
    const db = 10 * Math.log10(env[i] * env[i] + 1e-12);
    const d = db - thr;
    let red = 0;
    if (d > knee / 2) red = d * (1 - 1 / ratio);
    else if (d > -knee / 2) red = (1 - 1 / ratio) * Math.pow(d + knee / 2, 2) / (2 * knee);
    g[i] = Math.pow(10, -red / 20);
  }
  return chans.map(ch => {
    const y = new Float32Array(ch.length);
    for (let i = 0; i < y.length; i++) y[i] = ch[i] * g[i];
    return y;
  });
}

/** Lookahead limiter used after the leveler. */
export function limiterThreshold(chans, sr) {
  const win = Math.max(1, Math.round(0.005 * sr));
  const levels = [];
  for (let c = 0; c < chans.length; c++) {
    const x = chans[c];
    for (let s = 0; s < x.length; s += win) {
      let e = 0;
      for (let i = s; i < Math.min(x.length, s + win); i++) e += x[i] * x[i];
      levels.push(e / Math.max(1, Math.min(x.length, s + win) - s));
    }
  }
  const db = levels.filter(v => v > 1e-7).map(v => 10 * Math.log10(v + 1e-12)).sort((a, b) => a - b);
  if (db.length < 40) return null;
  return db[Math.floor(db.length * 0.9)];
}

function applyLimiter(chans, sr, thrDb) {
  if (thrDb === null || thrDb === undefined) return chans;
  const m = meanChannel(chans);
  const env = new Float32Array(m.length);
  let sum = 0;
  const win = Math.max(1, Math.round(0.06 * sr));
  const queue = [];
  for (let i = 0; i < m.length; i++) {
    const sq = m[i] * m[i];
    sum += sq;
    queue.push(sq);
    if (queue.length > win) sum -= queue.shift();
    env[i] = Math.sqrt(Math.max(0, sum / queue.length));
  }
  const g = new Float32Array(m.length);
  const floor = thrDb - 20, knee = 6;
  for (let i = 0; i < m.length; i++) {
    const db = 10 * Math.log10(env[i] * env[i] + 1e-12);
    let red = 0;
    if (db > thrDb + knee / 2) red = db - thrDb;
    else if (db > floor) {
      const d = db - floor;
      red = d * d / (2 * (thrDb + knee / 2 - floor));
    }
    g[i] = Math.pow(10, -red / 20);
  }
  return chans.map(ch => {
    const y = new Float32Array(ch.length);
    for (let i = 0; i < y.length; i++) y[i] = ch[i] * g[i];
    return y;
  });
}

function saturationPreGain(chans, sr) {
  const win = Math.max(1, Math.round(sr / 100));
  const rms = [];
  for (let c = 0; c < chans.length; c++) {
    const x = chans[c];
    for (let s = 0; s + win <= x.length; s += win) {
      let e = 0;
      for (let i = s; i < s + win; i++) e += x[i] * x[i];
      rms.push(e / win);
    }
  }
  if (!rms.length) return 1;
  rms.sort((a, b) => b - a);
  const top = rms.slice(0, Math.max(1, rms.length >> 1));
  const r = Math.sqrt(top.reduce((s, v) => s + v, 0) / top.length);
  return r > 1e-5 ? 0.2 / r : 1;
}

function saturate(chans, sr, amt, pre) {
  const a = Math.min(1, Math.max(0, amt / 100));
  if (a <= 0) return chans;
  const drive = 1 + 3 * a + 8 * a * a;
  const bias = 0.3 * a;
  const tb = Math.tanh(drive * bias);
  const scale = drive * (1 - tb * tb);
  const preGain = pre ?? saturationPreGain(chans, sr);
  const lp = sr * 0.45;
  return chans.map(ch => {
    const up = new Float32Array(ch.length * 2);
    for (let i = 0; i < ch.length; i++) up[i * 2] = ch[i] * preGain * 2;
    let y = biquad(up, sr * 2, 'lowpass', lp, 0.7071);
    for (let i = 0; i < y.length; i++) y[i] = (Math.tanh(drive * (y[i] + bias)) - tb) / scale;
    y = biquad(y, sr * 2, 'lowpass', lp, 0.7071);
    const out = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) out[i] = y[i * 2];
    return out;
  });
}

/** Compute the parameters stage 2 needs from the original audio. */
export function analyzeStats(chans, sr, settings) {
  const eq = settings.eq || {};
  const gains = applyAutoGains(chans, sr, eq);
  const pre = settings.sat && settings.sat.on ? saturationPreGain(chans, sr) : 1;
  const levThr = settings.lev && settings.lev.on ? levelerThreshold(chans, sr) : -10;
  const levRef = settings.lev && settings.lev.on ? limiterThreshold(chans, sr) : null;
  const before = measureLUFS(chans, sr);
  return { autoGains: gains, pre, thr: levThr, ref: levRef, before };
}

/**
 * Exact auto-EQ from the observed bundle: average 4096-point spectra of the
 * loudest windows (>= 1% of peak window energy), then match the fixed target.
 */
export function applyAutoGains(chans, sr) {
  const N = 4096;
  const bins = N / 2 + 1;
  const len = chans[0] ? chans[0].length : 0;
  const nWin = Math.floor(len / N);
  const hop = Math.max(1, Math.floor(nWin / 400));
  const energies = [];
  for (let w = 0; w < nWin; w += hop) {
    const at = w * N;
    let e = 0;
    for (let i = 0; i < N; i++) {
      let m = 0;
      for (const ch of chans) m += ch[at + i];
      m /= chans.length;
      e += m * m;
    }
    energies.push([w, e]);
  }
  if (!energies.length) return new Array(10).fill(0);
  const peakE = Math.max(...energies.map(x => x[1])) * 0.01;
  const P = new Float64Array(bins);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  let used = 0;
  for (const [w, e] of energies) {
    if (e < peakE) continue;
    used++;
    const re = new Float64Array(N), im = new Float64Array(N);
    const at = w * N;
    for (let i = 0; i < N; i++) {
      let m = 0;
      for (const ch of chans) m += ch[at + i];
      re[i] = m / chans.length * win[i];
    }
    fft(re, im);
    for (let k = 0; k < bins; k++) P[k] += re[k] * re[k] + im[k] * im[k];
  }
  if (!used) return new Array(10).fill(0);
  for (let k = 0; k < bins; k++) P[k] /= used;
  const db = EQ_BANDS.map(f => {
    const lo = f / Math.SQRT2, hi = f * Math.SQRT2;
    let sum = 0;
    for (let k = 1; k < bins; k++) {
      const freq = k * sr / N;
      if (freq >= lo && freq < hi) sum += P[k];
    }
    return 10 * Math.log10(sum + 1e-20);
  });
  const ref = (db[3] + db[4] + db[5] + db[6] + db[7]) / 5;
  return db.map((v, i) => {
    let g = AUTO_TARGET[i] - (v - ref);
    const [lo, hi] = AUTO_LIMITS[i];
    g = Math.max(lo, Math.min(hi, g));
    return Math.round(g * 10) / 10;
  });
}

/** Final stage: EQ, saturation, de-esser, leveler, limiter, loudness. */
export function applyStage2(chans, sr, st) {
  let out = chans;
  if (st.eq) out = applyEQ(out, sr, st.eqG, st.eq.lowcut);
  if (st.sat && st.sat.on) out = saturate(out, sr, st.sat.amt ?? 35, st.pre);
  if (st.deess && st.deess.on) out = deess(out, sr);
  if (st.lev && st.lev.on) {
    out = applyLeveler(out, sr, st.thr ?? -10);
    out = applyLimiter(out, sr, st.ref);
  }
  return out;
}

/** Look-ahead peak limiter from the observed bundle (5 ms, 80 ms release, -1 dB ceiling). */
export function lookaheadLimiter(chans, sr, ceiling = Math.pow(10, -1 / 20)) {
  const n = chans[0] ? chans[0].length : 0;
  const win = Math.max(1, Math.round(0.005 * sr));
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (const ch of chans) m = Math.max(m, Math.abs(ch[i]));
    raw[i] = m > ceiling ? ceiling / m : 1;
  }
  const q = new Int32Array(n + win);
  const env = new Float32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n + win; i++) {
    if (i < n) {
      while (tail > head && raw[q[tail - 1]] >= raw[i]) tail--;
      q[tail++] = i;
    }
    const old = i - win;
    if (old < 0) continue;
    while (q[head] < old) head++;
    env[old] = raw[q[head]];
  }
  const rel = Math.exp(-1 / (0.08 * sr));
  let smooth = 1;
  for (let i = 0; i < n; i++) {
    smooth = env[i] < smooth ? env[i] : rel * smooth + (1 - rel) * env[i];
    env[i] = Math.min(smooth, env[i]);
  }
  return chans.map(ch => {
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = Math.max(-ceiling, Math.min(ceiling, ch[i] * env[i]));
    return y;
  });
}

/** Iterative target-LUFS matching with the limiter, as observed in the bundle. */
export function normalizeLoudness(chans, sr, target) {
  const gainOf = (db) => Math.pow(10, db / 20);
  let out = chans;
  const before = measureLUFS(out, sr);
  let g = gainOf(target - before);
  out = lookaheadLimiter(out.map(ch => {
    const y = new Float32Array(ch.length);
    for (let i = 0; i < y.length; i++) y[i] = ch[i] * g;
    return y;
  }), sr);
  let after = measureLUFS(out, sr);
  for (let k = 0; k < 3 && Math.abs(target - after) > 0.3; k++) {
    g = gainOf(target - after);
    out = lookaheadLimiter(out.map(ch => {
      const y = new Float32Array(ch.length);
      for (let i = 0; i < y.length; i++) y[i] = ch[i] * g;
      return y;
    }), sr);
    after = measureLUFS(out, sr);
  }
  return { out, before, after };
}

/* -------------------------------------------------------------- WAV I/O */

export function encodeWav(chans, sr) {
  const nch = chans.length, len = chans[0] ? chans[0].length : 0;
  const bytes = 44 + len * nch * 3;
  const buf = new ArrayBuffer(bytes);
  const dv = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, bytes - 8, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, nch, true); dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * nch * 3, true); dv.setUint16(32, nch * 3, true);
  dv.setUint16(34, 24, true); str(36, 'data'); dv.setUint32(40, len * nch * 3, true);
  let off = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < nch; c++) {
      const v = Math.round(Math.max(-1, Math.min(1, chans[c][i])) * 0x7fffff);
      dv.setUint8(off, v & 0xff);
      dv.setUint8(off + 1, (v >> 8) & 0xff);
      dv.setUint8(off + 2, (v >> 16) & 0xff);
      off += 3;
    }
  }
  return buf;
}

/** Synthetic demo: speech-like harmonics + hum + noise + clicks. */
export function makeDemo(sr = 48000) {
  const dur = 8, n = sr * dur;
  const x = new Float32Array(n);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 2.3 * t);
    const f0 = 140 + 25 * Math.sin(2 * Math.PI * 0.7 * t);
    let s = 0;
    for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * f0 * h * t) / h;
    x[i] = s * 0.12 * syllable + rnd() * 0.012 + Math.sin(2 * Math.PI * 50 * t) * 0.02;
  }
  for (let k = 0; k < 14; k++) {
    const at = Math.floor(sr * (0.5 + k * 0.5));
    if (at < n - 10) for (let j = 0; j < 6; j++) x[at + j] += (j % 2 ? -1 : 1) * 0.35;
  }
  return [x];
}
