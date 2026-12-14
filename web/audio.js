// Audio helpers: decoding, stem buffers, waveform peaks, WAV export.
import { SAMPLE_RATE } from 'unblend';

export { SAMPLE_RATE };

/** Decode a file at 44.1 kHz (what the model needs), optionally only the first `maxSeconds`. */
export async function decodeFile(file, maxSeconds = 0) {
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  let buf;
  try { buf = await ctx.decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error('This file couldn’t be read as audio. Try an MP3, WAV, M4A or FLAC file.'); }
  finally { await ctx.close(); }
  if (!maxSeconds || buf.duration <= maxSeconds) return buf;
  const len = Math.round(maxSeconds * SAMPLE_RATE);
  const cut = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: len, sampleRate: SAMPLE_RATE });
  for (let c = 0; c < buf.numberOfChannels; c++) cut.copyToChannel(buf.getChannelData(c).subarray(0, len), c);
  return cut;
}

/** Interleaved [L0, R0, L1, R1, …] → stereo AudioBuffer. */
export function toAudioBuffer(interleaved) {
  const frames = interleaved.length / 2;
  const out = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: SAMPLE_RATE });
  const L = out.getChannelData(0), R = out.getChannelData(1);
  for (let i = 0, j = 0; i < frames; i++, j += 2) { L[i] = interleaved[j]; R[i] = interleaved[j + 1]; }
  return out;
}

/** Peak level per bucket (0..1), from both channels. */
export function computePeaks(buffer, buckets = 1600) {
  const L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
  const per = Math.max(1, Math.floor(L.length / buckets));
  const peaks = new Float32Array(buckets);
  for (let b = 0; b < buckets; b++) {
    let m = 0;
    const end = Math.min(L.length, (b + 1) * per);
    for (let i = b * per; i < end; i += 4) {
      const v = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      if (v > m) m = v;
    }
    peaks[b] = m;
  }
  return peaks;
}

/** Mix the given tracks ({ buffer, gain, reverb?: { preset, wet } }) offline and return a 16-bit WAV Blob. */
export async function renderMixToWav(tracks, length, markers = []) {
  const ctx = new OfflineAudioContext(2, length, SAMPLE_RATE);
  for (const t of tracks) {
    const src = ctx.createBufferSource();
    src.buffer = t.buffer;
    const g = ctx.createGain();
    g.gain.value = t.gain;
    src.connect(g).connect(ctx.destination);
    if (t.reverb) {
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = makeReverb(t.reverb.preset, SAMPLE_RATE);
      const wet = ctx.createGain();
      wet.gain.value = t.reverb.wet;
      g.connect(conv).connect(wet).connect(ctx.destination);
    }
    src.start();
  }
  const out = await ctx.startRendering();
  return encodeWav(out, markers);
}

/**
 * 16-bit stereo WAV. `markers` ([{ t, label }]) become cue points with labels
 * (a "cue " chunk plus a LIST/adtl chunk), which Reaper, Audition, Logic and
 * many players show as markers.
 */
function encodeWav(buffer, markers = []) {
  const L = buffer.getChannelData(0), R = buffer.getChannelData(1), n = buffer.length;
  const enc = new TextEncoder();
  const cues = markers
    .filter((m) => m.t >= 0 && m.t * buffer.sampleRate < n)
    .map((m, i) => ({ id: i + 1, pos: Math.round(m.t * buffer.sampleRate), text: enc.encode(String(m.label)) }));
  const cueSize = cues.length ? 8 + 4 + cues.length * 24 : 0;
  const lablSizes = cues.map((c) => { const body = 4 + c.text.length + 1; return 8 + body + (body % 2); });
  const listSize = cues.length ? 8 + 4 + lablSizes.reduce((a, b) => a + b, 0) : 0;
  const dataSize = n * 4;
  const total = 44 + dataSize + cueSize + listSize;
  const view = new DataView(new ArrayBuffer(total));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, total - 8, true); str(8, 'WAVE');
  str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, dataSize, true);
  for (let i = 0, o = 44; i < n; i++, o += 4) {
    view.setInt16(o, Math.max(-1, Math.min(1, L[i])) * 0x7fff, true);
    view.setInt16(o + 2, Math.max(-1, Math.min(1, R[i])) * 0x7fff, true);
  }
  let o = 44 + dataSize;
  if (cues.length) {
    str(o, 'cue '); view.setUint32(o + 4, cueSize - 8, true); view.setUint32(o + 8, cues.length, true); o += 12;
    for (const c of cues) {
      view.setUint32(o, c.id, true); view.setUint32(o + 4, c.pos, true); str(o + 8, 'data');
      view.setUint32(o + 12, 0, true); view.setUint32(o + 16, 0, true); view.setUint32(o + 20, c.pos, true);
      o += 24;
    }
    str(o, 'LIST'); view.setUint32(o + 4, listSize - 8, true); str(o + 8, 'adtl'); o += 12;
    cues.forEach((c, i) => {
      str(o, 'labl'); view.setUint32(o + 4, 4 + c.text.length + 1, true); view.setUint32(o + 8, c.id, true);
      new Uint8Array(view.buffer, o + 12, c.text.length).set(c.text);
      o += lablSizes[i]; // NUL terminator and padding are already zero
    });
  }
  return new Blob([view], { type: 'audio/wav' });
}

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
