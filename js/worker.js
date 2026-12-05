/**
 * worker.js — offline audio processing worker.
 * Loads the vendored RNNoise WASM module lazily and runs the DSP pipeline.
 */

import { Rnnoise } from '../vendor/rnnoise.js';
import * as dsp from './dsp.js';

let rnnoise = null;
let rnnoisePromise = null;
let currentJob = 0;

async function getRnnoise() {
  if (rnnoise) return rnnoise;
  if (!rnnoisePromise) rnnoisePromise = Rnnoise.load().then(m => { rnnoise = m; return m; });
  return rnnoisePromise;
}

function toChannels(buffers) {
  return buffers.map(b => new Float32Array(b));
}

function buffersOf(chans) {
  return chans.map(c => c.buffer);
}

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    if (msg.op === 'init') {
      const rnn = await getRnnoise().catch(() => null);
      self.postMessage({ op: 'ready', rnn: !!rnn, frameSize: rnn ? rnn.frameSize : 480 });
      return;
    }

    if (msg.op === 'job') {
      currentJob = msg.job;
      return;
    }

    if (msg.op === 'stats') {
      const chans = toChannels(msg.buffers);
      const st = dsp.analyzeStats(chans, msg.sr, msg.settings);
      self.postMessage({ op: 'stats-done', id: msg.id, st });
      return;
    }

    if (msg.op === 'process') {
      if (msg.job < currentJob) {
        self.postMessage({ op: 'aborted', id: msg.id });
        return;
      }
      const chans = toChannels(msg.buffers);
      const progress = (p) => self.postMessage({ op: 'progress', id: msg.id, p });
      const rnn = msg.settings.hv.nr === 'ai' ? await getRnnoise() : null;
      const stage1 = await dsp.cleanStage1(
        chans, msg.sr, msg.settings.hv, rnn, msg.profile, progress
      );
      const st = { ...msg.st, eq: msg.settings.eq, deess: msg.settings.deess,
        lev: msg.settings.lev, sat: msg.settings.sat };
      let stage2 = dsp.applyStage2(stage1.den, msg.sr, st);
      let lufs = dsp.measureLUFS(stage2, msg.sr);
      if (msg.target != null) {
        const matched = dsp.normalizeLoudness(stage2, msg.sr, msg.target);
        stage2 = matched.out;
        lufs = matched.after;
      }

      const payload = {
        op: 'done', id: msg.id, job: msg.job,
        clicks: stage1.clicks,
        lufs,
        peak: dsp.peak(stage2),
        buffers: buffersOf(stage2),
      };
      self.postMessage(payload, buffersOf(stage2));
      return;
    }
  } catch (err) {
    self.postMessage({
      op: 'error', id: msg.id, message: String(err && err.stack || err),
    });
  }
};
