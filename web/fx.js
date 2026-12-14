// Effects on "Your part": polish, EQ, compression, doubler, echo and reverb.
// One chain, built the same way for live playback (the player's AudioContext)
// and for downloads (an OfflineAudioContext), so what you hear is what you get.
//
// The doubler, the echo and the "Polish" chain are adapted from NyxMix
// (https://github.com/Open-Cosmic-Software/nyxmix, public/js/engine/morefx.js
// and graph.js), used under the MIT License:
//
//   Copyright (c) 2026 Open Cosmic Software (Nyx & Fabian Budde)
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the "Software"),
//   to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense,
//   and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in
//   all copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
//   FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.

// Reverb: an impulse response made from decaying noise, different on the left
// and right so the voice sounds like it's in a space. Made on the device.
export const REVERBS = {
  room: { label: 'Room', seconds: 0.7, predelay: 0.005, damp: 0.35 },
  studio: { label: 'Studio', seconds: 1.3, predelay: 0.012, damp: 0.25 },
  hall: { label: 'Hall', seconds: 2.8, predelay: 0.025, damp: 0.18 },
};

export function makeReverb(preset, rate) {
  const p = REVERBS[preset];
  const len = Math.round((p.predelay + p.seconds) * rate);
  const pre = Math.round(p.predelay * rate);
  const ir = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: rate });
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2147483648 - 1; };
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / rate;
      // Higher sounds die away sooner: smooth the noise more as the tail goes on.
      const k = Math.min(0.95, p.damp + (t / p.seconds) * 0.6);
      lp = lp * k + rand() * (1 - k);
      d[i] = lp * Math.pow(0.001, t / p.seconds) * 3;
    }
  }
  // Same overall loudness whatever the preset.
  let e = 0;
  for (let c = 0; c < 2; c++) for (const v of ir.getChannelData(c)) e += v * v;
  const g = 1 / Math.sqrt(e / 2 || 1);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= g; }
  return ir;
}

/** Settings, all plain numbers so they can be saved: amounts 0..100, EQ in dB (−12..12). */
export const FX_DEFAULTS = { polish: 0, bass: 0, mid: 0, treble: 0, doubler: 0, echo: 0, reverb: '', reverbAmount: 35 };

export const fxIsFlat = (s) => !s || (!s.polish && !s.bass && !s.mid && !s.treble && !s.doubler && !s.echo && !s.reverb);

const BUTTER = 20 * Math.log10(Math.SQRT1_2); // Butterworth Q for Web Audio's high/low-pass (in dB)

/** A sine LFO starting at a known phase (so offline renders match). */
function lfo(ctx, rate, offset = 0) {
  const osc = ctx.createOscillator();
  const wave = ctx.createPeriodicWave(new Float32Array([0, Math.sin(offset)]), new Float32Array([0, Math.cos(offset)]), { disableNormalization: true });
  osc.setPeriodicWave(wave);
  osc.frequency.value = rate;
  osc.start(0);
  return osc;
}

/**
 * Build the chain in `ctx`. Returns { input, output, update(settings), stop() }.
 * input → polish EQ → tone EQ → compressor → (dry + doubler + echo + reverb) → output
 */
export function buildFx(ctx, settings = FX_DEFAULTS) {
  const g = () => ctx.createGain();
  const bq = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q !== undefined) b.Q.value = q; return b; };
  const input = g(), output = g();

  // Polish (NyxMix "vocal enhancer"): low cut, less mud, presence and air.
  const hp = bq('highpass', 20, BUTTER), mud = bq('peaking', 300, 1), presence = bq('peaking', 3500, 0.8), air = bq('highshelf', 10000);
  // Tone: bass, middle, treble.
  const low = bq('lowshelf', 200), mid = bq('peaking', 1000, 0.7), high = bq('highshelf', 4000);
  // Gentle compression, stronger with more polish.
  const comp = ctx.createDynamicsCompressor();
  comp.knee.value = 12; comp.attack.value = 0.008; comp.release.value = 0.15;
  const makeup = g();
  input.connect(hp).connect(mud).connect(presence).connect(air).connect(low).connect(mid).connect(high).connect(comp).connect(makeup);
  const bus = makeup;
  bus.connect(output); // dry

  // Doubler (NyxMix): two slowly drifting delayed copies, panned left and right.
  const mono = g(); mono.channelCount = 1; mono.channelCountMode = 'explicit';
  const dMerge = ctx.createChannelMerger(2), dWet = g();
  bus.connect(mono);
  const oscs = [];
  [{ rate: 0.23, off: 0, scale: 1, pan: -1 }, { rate: 0.31, off: Math.PI / 2, scale: 1.37, pan: 1 }].map((v) => {
    const d = ctx.createDelay(0.2), depth = g(), osc = lfo(ctx, v.rate, v.off);
    oscs.push(osc);
    osc.connect(depth).connect(d.delayTime);
    const baseDelay = (22 * v.scale) / 1000, detune = 8; // ms, cents
    d.delayTime.value = baseDelay;
    depth.gain.value = Math.min((Math.pow(2, detune / 1200) - 1) / (2 * Math.PI * v.rate), baseDelay - 0.001);
    const toL = g(), toR = g();
    toL.gain.value = Math.cos(((v.pan + 1) * Math.PI) / 4); toR.gain.value = Math.sin(((v.pan + 1) * Math.PI) / 4);
    mono.connect(d); d.connect(toL); d.connect(toR);
    toL.connect(dMerge, 0, 0); toR.connect(dMerge, 0, 1);
    return d;
  });
  dMerge.connect(dWet).connect(output);

  // Echo (NyxMix feedback delay, with darker repeats).
  const eDelay = ctx.createDelay(2), eFb = g(), eDamp = bq('lowpass', 4500, BUTTER), eWet = g();
  eDelay.delayTime.value = 0.32; eFb.gain.value = 0.32;
  bus.connect(eDelay); eDelay.connect(eDamp).connect(eFb).connect(eDelay); eDelay.connect(eWet).connect(output);

  // Reverb (Unmix's own impulse responses).
  const conv = ctx.createConvolver(); conv.normalize = false;
  const rWet = g();
  bus.connect(conv).connect(rWet).connect(output);
  let irPreset = null;

  const set = (param, v, live) => { if (live) param.setTargetAtTime(v, ctx.currentTime, 0.02); else param.value = v; };
  function update(s, live = true) {
    const p = { ...FX_DEFAULTS, ...s };
    const a = p.polish / 100;
    set(hp.frequency, 20 + 80 * a, live);
    set(mud.gain, -4 * a, live);
    set(presence.gain, 5 * a, live);
    set(air.gain, 3 * a, live);
    set(low.gain, p.bass, live);
    set(mid.gain, p.mid, live);
    set(high.gain, p.treble, live);
    set(comp.threshold, a ? -12 - 12 * a : 0, live);
    set(comp.ratio, 1 + 2 * a, live);
    set(makeup.gain, Math.pow(10, (6 * a) / 20), live); // make up for the compression
    set(dWet.gain, (p.doubler / 100) * 0.7, live);
    set(eWet.gain, (p.echo / 100) * 0.6, live);
    if (p.reverb && p.reverb !== irPreset) { conv.buffer = makeReverb(p.reverb, ctx.sampleRate); irPreset = p.reverb; }
    set(rWet.gain, p.reverb ? (p.reverbAmount / 100) * 0.9 : 0, live);
  }
  update(settings, false);

  return {
    input, output, update,
    stop() { for (const o of oscs) { try { o.stop(); } catch { /* done */ } } try { output.disconnect(); } catch { /* done */ } },
  };
}
