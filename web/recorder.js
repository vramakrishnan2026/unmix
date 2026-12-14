// Recording from the microphone, all on this device.
//
// The mic is captured with a tiny AudioWorklet inside the player's own
// AudioContext, so every recorded sample carries a time on the same clock the
// song is scheduled on. That is what lets a take be placed on the song exactly.

const WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.port.onmessage = (e) => { this.on = e.data; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      let peak = 0;
      for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
      this.port.postMessage(this.on ? { frame: currentFrame, peak, data: ch.slice() } : { frame: currentFrame, peak });
    }
    return true;
  }
}
registerProcessor('unmix-capture', Capture);`;

export const micSupported = () => !!(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode);

export class Mic {
  constructor(ctx) {
    this.ctx = ctx;
    this.stream = null;
    this.node = null;
    this.source = null;
    this.deviceId = '';
    this.level = 0;          // recent peak, 0..1
    this.chunks = null;      // while recording: [{ frame, data }]
    this.onLevel = null;
  }

  get open() { return !!this.stream; }

  /** Ask for the mic (shows the browser's permission prompt the first time). */
  async start(deviceId = this.deviceId) {
    this.stop();
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
    if (deviceId) audio.deviceId = { exact: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    const track = this.stream.getAudioTracks()[0];
    this.deviceId = track.getSettings().deviceId || deviceId || '';
    if (!this.workletReady) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      try { await this.ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      this.workletReady = true;
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'unmix-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const silent = this.ctx.createGain();
    silent.gain.value = 0; // keeps the worklet running without playing the mic out loud
    this.source.connect(this.node).connect(silent).connect(this.ctx.destination);
    this.node.port.onmessage = (e) => {
      const m = e.data;
      this.level = Math.max(m.peak, this.level * 0.92);
      if (m.data && this.chunks) this.chunks.push({ frame: m.frame, data: m.data });
      this.onLevel?.(this.level);
    };
    return track.label;
  }

  stop() {
    this.node?.port.postMessage(false);
    try { this.source?.disconnect(); this.node?.disconnect(); } catch { /* already gone */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = this.node = this.source = null;
    this.level = 0;
  }

  /** Input delay the browser reports for this mic, in seconds (0 if it doesn't say). */
  inputLatency() {
    const s = this.stream?.getAudioTracks()[0]?.getSettings?.() || {};
    return typeof s.latency === 'number' ? s.latency : 0;
  }

  beginCapture() { this.chunks = []; this.node?.port.postMessage(true); }

  /** Stop capturing; returns { frame (context frame of sample 0), data: Float32Array }. */
  endCapture() {
    this.node?.port.postMessage(false);
    const chunks = this.chunks || [];
    this.chunks = null;
    if (!chunks.length) return null;
    const first = chunks[0].frame;
    const last = chunks[chunks.length - 1];
    const out = new Float32Array(last.frame - first + last.data.length);
    for (const c of chunks) out.set(c.data, c.frame - first); // gaps (if any) stay silent
    return { frame: first, data: out };
  }
}

/** Microphones the browser can use. Names show up only once the mic is allowed. */
export async function listMics() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications')
    .map((d, i) => ({ id: d.deviceId === 'default' ? '' : d.deviceId, label: d.label || `Microphone ${i + 1}` }));
}

/** Short click at a context time (for count-ins and delay measuring). */
export function click(ctx, when, accent = false) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = accent ? 1760 : 1320;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(0.5, when + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
  o.connect(g).connect(ctx.destination);
  o.start(when);
  o.stop(when + 0.08);
}

/**
 * Measure the round trip from speaker to mic: plays clicks out loud and finds
 * them in the recording. Needs speakers (not headphones). Returns seconds or
 * null if the clicks weren't heard clearly.
 */
export async function measureDelay(mic) {
  const ctx = mic.ctx;
  const sr = ctx.sampleRate;
  const t0 = ctx.currentTime + 0.3;
  const times = [0, 0.6, 1.2, 1.8, 2.4].map((d) => t0 + d);
  mic.beginCapture();
  times.forEach((t) => click(ctx, t, true));
  await new Promise((r) => setTimeout(r, (t0 - ctx.currentTime + 3.1) * 1000));
  const rec = mic.endCapture();
  if (!rec) return null;
  const { frame, data } = rec;
  let noise = 0;
  const pre = Math.min(data.length, Math.round((t0 * sr) - frame));
  for (let i = 0; i < pre; i++) noise = Math.max(noise, Math.abs(data[i]));
  const found = [];
  for (const t of times) {
    const from = Math.round(t * sr) - frame;
    const to = Math.min(data.length, from + Math.round(0.5 * sr));
    if (from < 0 || from >= data.length) continue;
    let peak = 0;
    for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(data[i]));
    if (peak < Math.max(0.02, noise * 4)) continue;
    const limit = peak * 0.5;
    for (let i = from; i < to; i++) if (Math.abs(data[i]) >= limit) { found.push((i - from) / sr); break; }
  }
  if (found.length < 3) return null;
  found.sort((a, b) => a - b);
  const mid = found[Math.floor(found.length / 2)];
  if (found.filter((d) => Math.abs(d - mid) < 0.015).length < 3) return null; // clicks disagree: unreliable
  return mid;
}
