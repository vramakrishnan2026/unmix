// The tune from the vocals with FCPE, a model made for voice pitch
// (CNChTu/FCPE, MIT; ONNX export by Scicom). It gives the singer's pitch every
// 10 ms; this file turns that wobbly, sliding line into notes on a keyboard.
// Runs on this device with ONNX Runtime (WebAssembly). The model file (48 MB)
// is downloaded once through Unmix's own server and kept in the browser.

import { fitToHand } from './melody.js';

const ORT_JS = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/ort.min.js';
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';
const MODEL = '/hf/fcpe.onnx';
const CACHE = 'unmix-models-v1';
const SR = 16000, HOP = 160, STEP = 0.01;
const CHUNK_S = 20, MARGIN_S = 1;            // run 20 s at a time, with 1 s of context each side
const VOICED = 0.33;                         // the model's own voicing threshold
// The model's 360 pitch bins are evenly spaced in cents from 32.7 Hz to 1975.5 Hz.
const C0 = 1200 * Math.log2(32.7 / 10), C1 = 1200 * Math.log2(1975.5 / 10);

let ortPromise = null, sessionPromise = null;
function loadOrt() {
  ortPromise ??= new Promise((resolve, reject) => {
    if (window.ort) { resolve(window.ort); return; }
    const s = document.createElement('script');
    s.src = ORT_JS; s.crossOrigin = 'anonymous';
    s.onload = () => (window.ort ? resolve(window.ort) : reject(new Error('ONNX Runtime didn’t start')));
    s.onerror = () => { ortPromise = null; reject(new Error('Couldn’t load ONNX Runtime')); };
    document.head.append(s);
  });
  return ortPromise;
}

async function modelBytes(onDownload, signal) {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* no Cache Storage */ }
  const key = new URL(MODEL, location.href).href;
  const hit = cache && await cache.match(key);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(MODEL, { signal });
  if (!res.ok) throw new Error(`The pitch model didn’t download (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 47.8e6;
  const reader = res.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onDownload?.(Math.min(1, got / total));
  }
  const bytes = new Uint8Array(got);
  let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  try { await cache?.put(key, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })); } catch { /* out of space: fine */ }
  return bytes;
}

async function session(onDownload, signal) {
  sessionPromise ??= (async () => {
    const ort = await loadOrt();
    ort.env.wasm.wasmPaths = ORT_WASM;
    ort.env.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 1);
    const bytes = await modelBytes(onDownload, signal);
    return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  })().catch((err) => { sessionPromise = null; throw err; });
  return sessionPromise;
}

/** Vocals (AudioBuffer) → 16 kHz mono. */
async function to16k(buffer) {
  const len = Math.ceil((buffer.length * SR) / buffer.sampleRate);
  const ctx = new OfflineAudioContext(1, len, SR);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Salience [T, 360] → { f0 (Hz, 0 = silent), conf } per 10 ms frame. */
function decode(sal, T) {
  const f0 = new Float32Array(T), conf = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    const row = sal.subarray(t * 360, t * 360 + 360);
    let top = 0;
    for (let i = 1; i < 360; i++) if (row[i] > row[top]) top = i;
    let sw = 0, sc = 0;
    for (let i = Math.max(0, top - 4); i <= Math.min(359, top + 4); i++) { const w = Math.max(0, row[i]); sw += w; sc += w * (C0 + (i * (C1 - C0)) / 359); }
    conf[t] = row[top];
    f0[t] = row[top] > VOICED && sw > 0 ? 10 * 2 ** (sc / sw / 1200) : 0;
  }
  return { f0, conf };
}

/** Pitch every 10 ms for the whole vocals layer. */
async function trackPitch(buffer, { onProgress, onDownload, signal }) {
  const sess = await session(onDownload, signal);
  const audio = await to16k(buffer);
  const frames = Math.floor(audio.length / HOP) + 1;
  const f0 = new Float32Array(frames), conf = new Float32Array(frames);
  const chunk = CHUNK_S * SR, margin = MARGIN_S * SR;
  const inName = sess.inputNames[0], outName = sess.outputNames[0];
  for (let start = 0; start < audio.length; start += chunk) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    onProgress?.(start / audio.length);
    const from = Math.max(0, start - margin), to = Math.min(audio.length, start + chunk + margin);
    const piece = audio.slice(from, to);
    const out = await sess.run({ [inName]: new window.ort.Tensor('float32', piece, [1, piece.length]) });
    const sal = out[outName];
    const T = sal.dims[sal.dims.length - 2];
    const { f0: pf, conf: pc } = decode(sal.data, T);
    // Keep only the middle (no margins); frame k of this piece is frame from/HOP + k overall.
    const first = Math.round(from / HOP);
    for (let k = 0; k < T; k++) {
      const g = first + k, t = g * HOP;
      if (g >= frames || t < start || t >= start + chunk) continue;
      f0[g] = pf[k]; conf[g] = pc[k];
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  onProgress?.(1);
  // Loudness per frame, to hear new syllables on the same pitch.
  const energy = new Float32Array(frames);
  for (let g = 0; g < frames; g++) {
    let e = 0; const a = g * HOP, b = Math.min(audio.length, a + HOP * 2);
    for (let i = a; i < b; i++) e += audio[i] * audio[i];
    energy[g] = Math.sqrt(e / Math.max(1, b - a));
  }
  return { f0, conf, energy };
}

/**
 * A pitch line (Hz every `step` s, 0 = not singing) → notes [{ t, d, m }].
 * Vibrato and small wobbles stay on one key; a new key counts once the voice
 * has settled there for 60 ms; a breath, or a dip in loudness on the same key
 * (a new syllable), starts a new note.
 */
export function pitchToNotes(f0, energy, step = STEP, offset = 0.005) {
  const n = f0.length;
  const midi = new Float32Array(n);
  for (let i = 0; i < n; i++) midi[i] = f0[i] > 0 ? 69 + 12 * Math.log2(f0[i] / 440) : NaN;
  // Median of 5 frames smooths one-frame jumps.
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const w = [];
    for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < n && !Number.isNaN(midi[j])) w.push(midi[j]);
    sm[i] = Number.isNaN(midi[i]) || w.length < 3 ? NaN : w.sort((a, b) => a - b)[w.length >> 1];
  }
  const SETTLE = Math.round(0.06 / step), GAP = Math.round(0.04 / step), MIN = Math.round(0.08 / step);
  const notes = [];
  let cur = null, quiet = 0, away = 0, awayKey = null, peak = 0, near = 0;
  const close = (end) => {
    if (cur && end - cur.start >= MIN) {
      const mids = cur.vals.slice(Math.floor(cur.vals.length * 0.2), Math.ceil(cur.vals.length * 0.8)).sort((a, b) => a - b);
      notes.push({ t: offset + cur.start * step, d: (end - cur.start) * step, m: Math.round(mids[mids.length >> 1] ?? cur.key) });
    }
    cur = null;
  };
  for (let i = 0; i < n; i++) {
    const v = sm[i];
    if (Number.isNaN(v)) { quiet++; if (quiet >= GAP && cur) close(i - quiet + 1); continue; }
    quiet = 0;
    const key = Math.round(v);
    if (!cur) { cur = { start: i, key, vals: [v] }; away = 0; peak = energy[i]; near = i; continue; }
    // A new syllable on the same note: loudness dips well below the note's peak, then comes back.
    if (Math.abs(v - cur.key) < 0.7 && energy[i] < 0.45 * peak && i + 3 < n && energy[i + 3] > 0.8 * peak && i - cur.start >= MIN) {
      close(i); cur = { start: i, key, vals: [v] }; peak = energy[i + 3]; away = 0; near = i; continue;
    }
    peak = Math.max(peak, energy[i]);
    if (Math.abs(v - cur.key) < 0.35) near = i; // last moment the voice was squarely on the note
    if (Math.abs(v - cur.key) < 0.7) { cur.vals.push(v); away = 0; continue; }
    // Moving off the note: switch once the voice has settled on the new key.
    if (awayKey !== key) { awayKey = key; away = 0; }
    away++;
    if (away >= SETTLE) {
      // The new note starts where the voice left the old one (the start of the slide).
      const startNew = Math.max(cur.start + 1, Math.min(i - away + 1, near + 1));
      close(startNew);
      cur = { start: startNew, key, vals: [] };
      for (let j = startNew; j <= i; j++) if (!Number.isNaN(sm[j])) cur.vals.push(sm[j]);
      peak = energy[i]; away = 0; near = i;
    }
  }
  close(n);
  return notes;
}

/** Find the tune in the vocals layer with FCPE. Returns [{ t, d, m, ai }]. */
export async function suggestMelodyFcpe(vocals, opts = {}) {
  const { f0, energy } = await trackPitch(vocals, opts);
  return fitToHand(pitchToNotes(f0, energy)).map((x) => ({ t: +x.t.toFixed(2), d: +x.d.toFixed(2), m: x.m, ai: x.m }));
}
