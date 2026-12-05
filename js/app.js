import * as dsp from './dsp.js';

const $ = (id) => document.getElementById(id);
const KEYS = {
  settings: 'harkatClean.settings.v2',
  presets: 'harkatClean.eqPresets.v1',
  theme: 'harkatClean.theme',
};
const SHAPES = dsp.SHAPE_CURVES;

function defaultSettings() {
  return {
    hv: { nr: 'ai', str: 85, click: { on: true, sens: 50, size: 'large' }, hum: { on: true, hz: 50 } },
    eq: { preset: 'natural', gains: dsp.cloneGains('natural'), lowcut: true, auto: true,
      autoAmt: 50, warmth: 0, clarity: 0, air: 0 },
    deess: { on: true },
    lev: { on: true },
    sat: { on: false, amt: 20 },
    loud: { on: true, target: -14 },
  };
}

const state = {
  name: 'voice', sr: 48000, orig: [], clean: [], stats: null,
  workers: [], readyCount: 0, pending: new Map(), seq: 0,
  job: 0, playing: false, loop: false, fx: true, ab: 'after',
  startedAt: 0, startPos: 0, pos: 0, source: null, audioCtx: null,
  analyser: null, gainNode: null, raf: 0, recorder: null, recStream: null,
  clicks: [], lufsOrig: null, lufsClean: null, history: [],
  settings: defaultSettings(), eqPresets: {}, cleanTimer: 0,
};

/* ------------------------------------------------------------ utilities */

function status(text, err = false) {
  $('status').textContent = text;
  $('status').style.color = err ? '#e05b5b' : '';
}

function loadStore() {
  try {
    const s = JSON.parse(localStorage.getItem(KEYS.settings) || 'null');
    if (s) state.settings = deepMerge(defaultSettings(), s);
  } catch (_) { /* keep defaults */ }
  try {
    state.eqPresets = JSON.parse(localStorage.getItem(KEYS.presets) || '{}') || {};
  } catch (_) { state.eqPresets = {}; }
  const theme = localStorage.getItem(KEYS.theme);
  if (theme === 'dark') setDark(true);
}

function deepMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over || {})) {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]) &&
        out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], over[k]);
    } else out[k] = over[k];
  }
  return out;
}

function saveSettings() {
  try { localStorage.setItem(KEYS.settings, JSON.stringify(state.settings)); } catch (_) {}
}

function pushHistory() {
  state.history.push(JSON.stringify(state.settings));
  if (state.history.length > 40) state.history.shift();
}

function undo() {
  if (!state.history.length) return;
  state.settings = JSON.parse(state.history.pop());
  applySettingsToUI();
  saveSettings();
  status('Undid last setting change.');
  scheduleClean();
}

function setDark(on) {
  document.documentElement.dataset.theme = on ? 'dark' : 'light';
  $('btnDark').classList.toggle('active', on);
  try { localStorage.setItem(KEYS.theme, on ? 'dark' : 'light'); } catch (_) {}
}

/* -------------------------------------------------------------- workers */

function initWorkers() {
  const count = 4;
  for (let i = 0; i < count; i++) {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const m = e.data;
      if (m.op === 'ready') {
        state.readyCount++;
        if (m.rnn) status(`Ready · RNNoise loaded (${m.frameSize}-sample frames)`);
        else status('Ready · AI model unavailable, profile mode still works', true);
        return;
      }
      if (m.op === 'progress') {
        const p = state.pending.get(m.id);
        if (p && p.onProgress) p.onProgress(m.p);
        return;
      }
      const p = state.pending.get(m.id);
      if (!p) return;
      state.pending.delete(m.id);
      if (m.op === 'error') p.reject(new Error(m.message));
      else p.resolve(m);
    };
    w.onerror = (e) => {
      status(`Worker error: ${e.message || e}`, true);
      for (const [id, p] of state.pending) { p.reject(new Error(e.message || 'worker error')); state.pending.delete(id); }
    };
    state.workers.push(w);
    w.postMessage({ op: 'init' });
  }
}

function callWorker(index, msg, transfer = [], onProgress) {
  const id = `r${++state.seq}`;
  return new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject, onProgress });
    try { state.workers[index].postMessage({ ...msg, id }, transfer); }
    catch (err) { state.pending.delete(id); reject(err); }
  });
}

function broadcastJob() {
  state.job++;
  state.workers.forEach(w => w.postMessage({ op: 'job', job: state.job }));
}

/* ------------------------------------------------------------------- UI */

function buildEqSliders() {
  const host = $('eqSliders');
  host.innerHTML = '';
  dsp.EQ_BANDS.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'eq-item';
    const label = document.createElement('label');
    label.textContent = f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${f}`;
    const input = document.createElement('input');
    input.type = 'range'; input.min = '-15'; input.max = '15'; input.step = '0.5';
    input.className = 'eq-slider'; input.dataset.band = String(i);
    input.value = String(state.settings.eq.gains[i] || 0);
    const out = document.createElement('output');
    out.textContent = `${input.value} dB`;
    input.addEventListener('input', () => {
      out.textContent = `${Number(input.value) > 0 ? '+' : ''}${input.value} dB`;
      pushHistory(); scheduleClean();
    });
    input.addEventListener('dblclick', () => {
      input.value = '0'; out.textContent = '0 dB'; pushHistory(); scheduleClean();
    });
    div.append(label, input, out);
    host.appendChild(div);
  });
}

function readUI() {
  const s = state.settings;
  s.hv.nr = $('selNr').value;
  s.hv.str = +$('sStr').value;
  s.hv.click.on = $('cClickOn').checked;
  s.hv.click.sens = +$('sSens').value;
  s.hv.hum.on = $('cHumOn').checked;
  s.hv.hz = +$('selHum').value;
  s.deess.on = $('cDeessOn').checked;
  s.lev.on = $('cLevOn').checked;
  s.sat.on = $('cSatOn').checked;
  s.sat.amt = +$('sSat').value;
  s.loud.on = $('cLoudOn').checked;
  s.loud.target = +$('selLoud').value;
  s.eq.preset = $('selVoice').value;
  s.eq.lowcut = $('cLowcut').checked;
  s.eq.auto = $('cAutoEq').checked;
  s.eq.autoAmt = +$('sAutoAmt').value;
  s.eq.warmth = +$('sWarmth').value;
  s.eq.clarity = +$('sClarity').value;
  s.eq.air = +$('sAir').value;
  s.eq.gains = Array.from(document.querySelectorAll('.eq-slider')).map(el => Number(el.value));
  updateOutputs();
  return s;
}

function applySettingsToUI() {
  const s = state.settings;
  $('selNr').value = s.hv.nr;
  $('sStr').value = s.hv.str;
  $('cClickOn').checked = s.hv.click.on;
  $('sSens').value = s.hv.click.sens;
  $('cHumOn').checked = s.hv.hum.on;
  $('selHum').value = String(s.hv.hz || 50);
  $('cDeessOn').checked = s.deess.on;
  $('cLevOn').checked = s.lev.on;
  $('cSatOn').checked = s.sat.on;
  $('sSat').value = s.sat.amt;
  $('cLoudOn').checked = s.loud.on;
  $('selLoud').value = String(s.loud.target);
  $('selVoice').value = s.eq.preset;
  $('cLowcut').checked = s.eq.lowcut;
  $('cAutoEq').checked = s.eq.auto;
  $('sAutoAmt').value = s.eq.autoAmt;
  $('sWarmth').value = s.eq.warmth;
  $('sClarity').value = s.eq.clarity;
  $('sAir').value = s.eq.air;
  document.querySelectorAll('.eq-slider').forEach((el, i) => { el.value = String(s.eq.gains[i] || 0); });
  updateOutputs();
}

function updateOutputs() {
  $('vStr').textContent = `${$('sStr').value}%`;
  $('vSens').textContent = `${$('sSens').value}%`;
  $('vSat').textContent = `${$('sSat').value}%`;
  $('vWarmth').textContent = $('sWarmth').value;
  $('vClarity').textContent = $('sClarity').value;
  $('vAir').textContent = $('sAir').value;
}

function effectiveGains() {
  const s = state.settings, eq = s.eq;
  const base = (dsp.EQ_PRESETS[eq.preset] || dsp.EQ_PRESETS.natural).g;
  const auto = state.stats && state.stats.autoGains ? state.stats.autoGains : new Array(10).fill(0);
  const useAuto = eq.auto && eq.preset !== 'phone';
  return base.map((v, i) => {
    let g = v + eq.warmth * SHAPES.warmth[i] + eq.clarity * SHAPES.clarity[i] +
      eq.air * SHAPES.air[i] + (useAuto ? auto[i] * eq.autoAmt / 100 : 0);
    g = Math.max(-15, Math.min(15, Math.round(g * 10) / 10));
    return g;
  });
}

/* ----------------------------------------------------------- canvas draw */

function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: canvas.clientWidth, h: canvas.clientHeight };
}

function drawWaveform() {
  const cv = $('waveform');
  if (!cv.clientWidth) return;
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = getCss('--grid');
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    const x = i * w / 8;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
  if (!state.orig.length) return;
  const chans = state.ab === 'after' && state.clean.length ? state.clean : state.orig;
  const other = state.ab === 'after' && state.clean.length ? state.orig : null;
  const a = chans[0], b = other ? other[0] : null;
  const step = Math.max(1, Math.floor(a.length / w));
  const draw = (x, color, alpha) => {
    ctx.globalAlpha = alpha; ctx.fillStyle = color;
    for (let px = 0; px < w; px++) {
      let mn = 1, mx = -1;
      const start = px * step, end = Math.min(x.length, start + step);
      for (let i = start; i < end; i++) { const v = x[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      if (mx < mn) continue;
      ctx.fillRect(px, h / 2 - mx * h * 0.46, 1, Math.max(1, (mx - mn) * h * 0.46));
    }
    ctx.globalAlpha = 1;
  };
  if (b) draw(b, getCss('--wave'), 0.45);
  draw(a, getCss('--wave2'), 0.95);
  for (const c of state.clicks) {
    if (c.ch !== 0) continue;
    const x = c.start / (a.length / state.sr) * w;
    if (x < 0 || x > w) continue;
    ctx.strokeStyle = '#e05b5b'; ctx.globalAlpha = 0.7;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  const lenSec = a.length / state.sr;
  const pos = state.playing ? (performance.now() - state.startedAt) / 1000 + state.startPos : state.pos;
  if (lenSec > 0) {
    const px = Math.min(w, Math.max(0, pos / lenSec * w));
    ctx.strokeStyle = getCss('--ink'); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  }
}

function drawSpectrum() {
  const cv = $('spectrum');
  if (!cv.clientWidth || !state.orig.length) return;
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const chans = state.clean.length ? state.clean : state.orig;
  const x = chans[0];
  const N = 4096;
  const re = new Float64Array(N), im = new Float64Array(N);
  const off = Math.max(0, Math.min(x.length - N, Math.floor(state.pos * state.sr - N / 2)));
  for (let i = 0; i < N; i++) re[i] = x[off + i] || 0;
  dsp.fft(re, im);
  const bins = N / 2;
  const g = effectiveGains();
  ctx.lineWidth = 1.5;
  for (const [series, color] of [[re, getCss('--wave')], [im, getCss('--wave2')]]) {
    ctx.strokeStyle = color; ctx.globalAlpha = 0.8;
    ctx.beginPath();
    for (let px = 0; px < w; px++) {
      const idx = Math.floor(Math.pow(px / w, 2.2) * bins);
      const mag = Math.abs(series[idx]) / (N / 4);
      const db = 20 * Math.log10(mag + 1e-9);
      const y = h - (Math.max(-90, Math.min(0, db)) + 90) / 90 * h;
      if (px === 0) ctx.moveTo(px, y); else ctx.lineTo(px, y);
    }
    ctx.stroke(); ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = getCss('--accent-2'); ctx.setLineDash([4, 4]);
  ctx.beginPath();
  for (let px = 0; px < w; px++) {
    const band = Math.min(9, Math.floor(Math.pow(px / w, 1.5) * 10));
    const y = h / 2 - g[band] / 20 * h * 0.45;
    if (px === 0) ctx.moveTo(px, y); else ctx.lineTo(px, y);
  }
  ctx.stroke(); ctx.setLineDash([]);
}

function getCss(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  return `${m}:${(sec - m * 60).toFixed(1).padStart(4, '0')}`;
}

/* ----------------------------------------------------------- processing */

function scheduleClean() {
  saveSettings();
  if (!state.orig.length) return;
  clearTimeout(state.cleanTimer);
  state.cleanTimer = setTimeout(() => clean().catch(err => status(String(err), true)), 260);
}

async function analyzeOriginal() {
  const s = readUI();
  const buffers = state.orig.map(ch => ch.slice().buffer);
  const r = await callWorker(0, { op: 'stats', sr: state.sr, settings: s, buffers }, buffers);
  state.stats = r.st;
  state.lufsOrig = r.st.before;
  const eqSliders = document.querySelectorAll('.eq-slider');
  const effective = effectiveGains();
  effective.forEach((g, i) => {
    eqSliders[i].value = String(g);
    eqSliders[i].nextElementSibling.textContent = `${g > 0 ? '+' : ''}${g} dB`;
  });
  state.settings.eq.gains = effective;
}

async function clean() {
  if (!state.orig.length) return;
  if (!state.workers.length) { status('Workers are still starting…'); return; }
  const s = readUI();
  broadcastJob();
  status('Analysing original…');
  await analyzeOriginal();

  const gains = effectiveGains();
  const target = s.loud.on ? s.loud.target : null;
  const st = {
    eqG: gains, pre: state.stats.pre, thr: state.stats.thr, ref: state.stats.ref,
  };
  const n = Math.min(state.workers.length, 4);
  const len = state.orig[0].length;
  const O = Math.min(2048, Math.floor(len / (n * 4)) || 0);
  const bounds = [];
  for (let i = 0; i <= n; i++) bounds.push(Math.round(i * len / n));
  const results = new Array(n);
  let done = 0;

  status(`Cleaning · 0%`);
  const tasks = [];
  for (let i = 0; i < n; i++) {
    const from = bounds[i];
    const to = Math.min(len, bounds[i + 1] + (i < n - 1 ? O : 0));
    const buffers = state.orig.map(ch => ch.slice(from, to).buffer);
    tasks.push(callWorker(i, {
      op: 'process', sr: state.sr, job: state.job, settings: s, st, target,
      profile: state.profile, buffers,
    }, buffers, (p) => {
      done += p;
      status(`Cleaning · ${Math.min(99, Math.round(done / n))}%`);
    }).then(r => { results[i] = { ...r, from, to, data: r.buffers.map(b => new Float32Array(b)) }; }));
  }
  await Promise.all(tasks);

  let out = state.orig.map(() => new Float32Array(len));
  const wt = state.orig.map(() => new Float32Array(len));
  for (const r of results) {
    if (!r || !r.data) continue;
    const chunkLen = r.data[0].length;
    for (let c = 0; c < out.length; c++) {
      const y = r.data[c];
      for (let j = 0; j < chunkLen; j++) {
        const at = r.from + j;
        if (at >= len) break;
        let w = 1;
        if (r.to < len && j >= chunkLen - O) w = Math.max(0, (chunkLen - j) / O);
        if (r.from > 0 && j < O) w = Math.min(w, j / O);
        out[c][at] += y[j] * w;
        wt[c][at] += w;
      }
    }
  }
  for (let c = 0; c < out.length; c++) {
    for (let i = 0; i < len; i++) out[c][i] /= Math.max(1e-6, wt[c][i]);
  }

  // Final target-LUFS pass on the assembled file (same iterative match as the
  // observed tool, with its -1 dB look-ahead limiter).
  if (target != null) out = dsp.normalizeLoudness(out, state.sr, target).out;

  state.clean = out;
  state.clicks = results.flatMap(r => (r.clicks || []).map(k => ({ ...k, start: k.start + r.from / state.sr })));
  state.lufsClean = dsp.measureLUFS(out, state.sr);
  $('outLufs').textContent = `Output ${state.lufsClean.toFixed(1)} LUFS`;
  $('btnDownload').disabled = false;
  status(`Done · ${fmtTime(len / state.sr)} · ${state.clicks.length} clicks`);
  renderClickList();
  drawWaveform(); drawSpectrum();
}

function renderClickList() {
  const host = $('clickList');
  if (!state.clicks.length) { host.textContent = state.orig.length ? 'No clicks detected.' : 'No file loaded.'; return; }
  host.innerHTML = state.clicks.slice(0, 200).map(c =>
    `<div>ch${c.ch + 1} · ${c.start.toFixed(3)}s–${c.end.toFixed(3)}s · ${c.amp.toFixed(3)}</div>`
  ).join('');
}

/* --------------------------------------------------------------- loading */

async function setAudio(chans, sr, name) {
  stop();
  state.orig = chans.map(c => Float32Array.from(c));
  state.sr = sr;
  state.name = name.replace(/\.[^.]+$/, '') || 'voice';
  state.clean = [];
  state.profile = null;
  state.clicks = [];
  state.lufsClean = null;
  $('btnDownload').disabled = true;
  $('outLufs').textContent = 'Output -- LUFS';
  status(`Loaded ${name} · ${fmtTime(chans[0].length / sr)} · ${chans.length}ch · ${sr} Hz`);
  drawWaveform(); drawSpectrum();
  await clean().catch(err => status(String(err), true));
}

async function openFile(file) {
  if (!file) return;
  status(`Reading ${file.name}…`);
  try {
    const buf = await file.arrayBuffer();
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    let audio;
    try {
      audio = await ctx.decodeAudioData(buf.slice(0));
    } catch (_) {
      audio = await decodeVideo(file);
    }
    const chans = [];
    for (let c = 0; c < audio.numberOfChannels; c++) chans.push(audio.getChannelData(c).slice());
    await setAudio(chans, audio.sampleRate, file.name);
    await ctx.close().catch(() => {});
  } catch (err) {
    status(`Could not decode: ${err.message || err}`, true);
  }
}

function decodeVideo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.src = url; video.muted = true; video.playsInline = true;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const node = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let peak = 0;
    node.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      chunks.push(Float32Array.from(d));
      for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    };
    video.addEventListener('ended', () => {
      node.disconnect();
      const n = chunks.reduce((s, c) => s + c.length, 0);
      const out = new Float32Array(n);
      let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
      URL.revokeObjectURL(url);
      ctx.close().catch(() => {});
      if (!n) reject(new Error('no audio track'));
      else resolve({ numberOfChannels: 1, sampleRate: ctx.sampleRate,
        getChannelData: () => out });
    }, { once: true });
    const src = ctx.createMediaElementSource(video);
    src.connect(node); node.connect(ctx.destination);
    video.play().catch(err => { URL.revokeObjectURL(url); reject(err); });
  });
}

/* -------------------------------------------------------------- playback */

function currentBuffer() {
  return state.ab === 'before' || !state.clean.length ? state.orig : state.clean;
}

function play() {
  if (!state.orig.length) return;
  if (state.playing) { stop(); return; }
  const ctx = state.audioCtx || (state.audioCtx = new (window.AudioContext || window.webkitAudioContext)());
  ctx.resume();
  const chans = currentBuffer();
  const buf = ctx.createBuffer(chans.length, chans[0].length, state.sr);
  chans.forEach((ch, i) => buf.copyToChannel(ch, i));
  const src = ctx.createBufferSource();
  src.buffer = buf; src.loop = state.loop;
  const gain = ctx.createGain();
  let g = 1;
  if (state.ab === 'before' && state.lufsOrig != null && state.lufsClean != null) {
    g = Math.pow(10, (state.lufsClean - state.lufsOrig) / 20);
    const p = dsp.peak(state.orig);
    if (p > 0) g = Math.min(g, 0.99 / p);
  }
  gain.gain.value = g;
  const an = ctx.createAnalyser(); an.fftSize = 2048;
  src.connect(gain).connect(an).connect(ctx.destination);
  state.source = src; state.analyser = an; state.gainNode = gain;
  state.startPos = state.pos; state.startedAt = performance.now();
  state.playing = true;
  $('btnPlay').textContent = 'Pause';
  src.onended = () => { if (state.playing && !state.loop) { stop(); state.pos = 0; } };
  tick();
}

function stop() {
  if (state.source) { try { state.source.stop(); } catch (_) {} state.source.disconnect(); }
  if (state.playing) state.pos = Math.min(currentDuration(), state.pos + (performance.now() - state.startedAt) / 1000);
  state.playing = false;
  state.source = null;
  $('btnPlay').textContent = 'Play';
  cancelAnimationFrame(state.raf);
  drawWaveform();
}

function currentDuration() {
  return state.orig.length ? state.orig[0].length / state.sr : 0;
}

function tick() {
  if (!state.playing) return;
  const dur = currentDuration();
  state.pos = state.loop ? (state.pos + 0) : (performance.now() - state.startedAt) / 1000 + state.startPos;
  if (dur > 0 && state.pos > dur) state.pos = dur;
  $('time').textContent = fmtTime(state.pos);
  drawWaveform(); drawSpectrum();
  state.raf = requestAnimationFrame(tick);
}

/* --------------------------------------------------------------- recording */

async function toggleRecord() {
  if (state.recorder) {
    state.recorder.onaudioprocess = null;
    state.recorder.disconnect();
    state.recStream.getTracks().forEach(t => t.stop());
    const chunks = state.recChunks;
    state.recorder = null;
    $('btnRec').textContent = 'Rec';
    const n = chunks.reduce((s, c) => s + c.length, 0);
    const x = new Float32Array(n);
    let o = 0;
    for (const c of chunks) { x.set(c, o); o += c.length; }
    await setAudio([x], 48000, 'recording');
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
  const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
  await ctx.resume();
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  state.recChunks = [];
  node.onaudioprocess = (e) => state.recChunks.push(Float32Array.from(e.inputBuffer.getChannelData(0)));
  src.connect(node); node.connect(ctx.destination);
  state.recorder = node; state.recStream = stream; state.recCtx = ctx;
  $('btnRec').textContent = 'Stop';
  status('Recording… press Stop when done.');
}

/* ---------------------------------------------------------------- actions */

function download() {
  if (!state.clean.length) return;
  const buf = dsp.encodeWav(state.clean, state.sr);
  const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  const a = document.createElement('a');
  a.href = url; a.download = `${state.name}-Cleaned.wav`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function loadDemo() {
  const x = dsp.makeDemo(state.sr);
  setAudio(x, state.sr, 'demo-voice');
}

function bindControls() {
  const inputs = ['sStr', 'sSens', 'sSat', 'sWarmth', 'sClarity', 'sAir',
    'sAutoAmt', 'selNr', 'selHum', 'selLoud', 'selVoice',
    'cClickOn', 'cHumOn', 'cDeessOn', 'cLevOn', 'cSatOn', 'cLoudOn', 'cLowcut', 'cAutoEq'];
  for (const id of inputs) {
    $(id).addEventListener('change', () => { pushHistory(); scheduleClean(); });
    $(id).addEventListener('input', () => { updateOutputs(); });
  }
  $('btnOpen').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', e => openFile(e.target.files[0]));
  $('btnDemo').addEventListener('click', loadDemo);
  $('btnRec').addEventListener('click', () => toggleRecord().catch(err => status(err.message, true)));
  $('btnPlay').addEventListener('click', play);
  $('btnLoop').addEventListener('click', () => {
    state.loop = !state.loop; $('btnLoop').classList.toggle('active', state.loop);
  });
  $('btnFx').addEventListener('click', toggleFx);
  $('btnSave').addEventListener('click', () => {
    readUI(); saveSettings();
    $('saveNote').textContent = 'Saved. Settings load next time.';
  });
  $('btnDownload').addEventListener('click', download);
  $('btnDark').addEventListener('click', () => setDark(document.documentElement.dataset.theme !== 'dark'));
  $('tabBasic').addEventListener('click', () => setAdvanced(false));
  $('tabAdvanced').addEventListener('click', () => setAdvanced(true));

  $('selVoice').addEventListener('change', () => {
    const p = dsp.EQ_PRESETS[$('selVoice').value] || dsp.EQ_PRESETS.natural;
    $('cLowcut').checked = !!p.lowcut;
    document.querySelectorAll('.eq-slider').forEach((el, i) => {
      el.value = String(p.g[i]);
      el.nextElementSibling.textContent = `${p.g[i] > 0 ? '+' : ''}${p.g[i]} dB`;
    });
    pushHistory(); scheduleClean();
  });
  $('eqSaveBtn').addEventListener('click', () => {
    const name = $('eqName').value.trim();
    if (!name) { $('eqName').focus(); return; }
    state.eqPresets[name] = {
      g: Array.from(document.querySelectorAll('.eq-slider')).map(el => Number(el.value)),
      lowcut: $('cLowcut').checked,
    };
    try { localStorage.setItem(KEYS.presets, JSON.stringify(state.eqPresets)); } catch (_) {}
    populateCustomPresets();
    $('eqName').value = '';
    status(`Saved EQ preset “${name}”.`);
  });
  $('eqDelBtn').addEventListener('click', () => {
    const name = $('selVoice').value;
    if (!name.startsWith('c:')) return;
    delete state.eqPresets[name.slice(2)];
    try { localStorage.setItem(KEYS.presets, JSON.stringify(state.eqPresets)); } catch (_) {}
    populateCustomPresets();
  });
  $('eqResetBtn').addEventListener('click', () => {
    document.querySelectorAll('.eq-slider').forEach(el => { el.value = '0'; el.nextElementSibling.textContent = '0 dB'; });
    pushHistory(); scheduleClean();
  });

  $('waveform').addEventListener('click', (e) => {
    if (!state.orig.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    state.pos = Math.max(0, Math.min(currentDuration(), (e.clientX - rect.left) / rect.width * currentDuration()));
    if (state.playing) { state.startPos = state.pos; state.startedAt = performance.now(); }
    $('time').textContent = fmtTime(state.pos);
    drawWaveform(); drawSpectrum();
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'select' || tag === 'textarea';
    if (e.code === 'Space' && !typing) { e.preventDefault(); play(); }
    else if ((e.key === 'b' || e.key === 'B') && !typing) toggleFx();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  });

  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]);
  });
  window.addEventListener('resize', () => { drawWaveform(); drawSpectrum(); });
}

function populateCustomPresets() {
  const sel = $('selVoice');
  sel.querySelectorAll('option[data-custom]').forEach(o => o.remove());
  for (const name of Object.keys(state.eqPresets)) {
    const o = document.createElement('option');
    o.value = `c:${name}`; o.textContent = name; o.dataset.custom = '1';
    sel.appendChild(o);
  }
}

function toggleFx() {
  state.fx = !state.fx;
  state.ab = state.fx ? 'after' : 'before';
  $('btnFx').classList.toggle('active', state.fx);
  $('scopeMode').textContent = state.fx ? 'after · cleaned' : 'before · original';
  if (state.playing) {
    const g = state.ab === 'before' && state.lufsOrig != null && state.lufsClean != null
      ? Math.min(Math.pow(10, (state.lufsClean - state.lufsOrig) / 20),
        dsp.peak(state.orig) > 0 ? 0.99 / dsp.peak(state.orig) : 1) : 1;
    if (state.gainNode) state.gainNode.gain.value = g;
  }
  drawWaveform(); drawSpectrum();
}

function setAdvanced(on) {
  document.body.classList.toggle('advanced', on);
  $('tabBasic').classList.toggle('active', !on);
  $('tabAdvanced').classList.toggle('active', on);
  drawWaveform(); drawSpectrum();
}

/* ------------------------------------------------------------------ boot */

loadStore();
buildEqSliders();
populateCustomPresets();
applySettingsToUI();
bindControls();
initWorkers();
requestAnimationFrame(() => { drawWaveform(); drawSpectrum(); });

// Small debug handle for development / tests. Harmless in production.
window.__cleanDebug = state;
