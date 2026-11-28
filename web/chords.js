// Suggested chords: Spotify's Basic Pitch (Apache-2.0) hears which notes are
// sounding in the harmony layers, then we match those notes to chord shapes
// and smooth the result so it doesn't flicker. These are suggestions; the
// person can fix any of them in the mixer.

const TF_URLS = [
  'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@3.21.0/dist/tf.min.js',
  'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
];
const MODEL_URL = '/basic-pitch/model.json';

// Basic Pitch constants (from basic_pitch/constants.py).
const RATE = 22050;
const FFT_HOP = 256;
const FPS = Math.floor(RATE / FFT_HOP); // 86 frames a second
const WINDOW = RATE * 2 - FFT_HOP; // 43844 samples per model call
const OVERLAP_FRAMES = 30;
const HALF_OVERLAP = OVERLAP_FRAMES / 2;
const OVERLAP = OVERLAP_FRAMES * FFT_HOP;
const HOP = WINDOW - OVERLAP;
const LOWEST_MIDI = 21; // the model's 88 outputs are A0..C8

/** The layers that carry the harmony. Vocals and drums would only confuse it. */
export const HARMONY_LAYERS = ['guitar', 'piano', 'bass', 'other'];

let tfPromise = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.crossOrigin = 'anonymous';
    s.onload = () => resolve();
    s.onerror = () => { s.remove(); reject(new Error(`Couldn’t load ${src}`)); };
    document.head.append(s);
  });
}
async function loadTf() {
  tfPromise ??= (async () => {
    let lastErr;
    for (const url of TF_URLS) {
      try {
        if (!window.tf) await loadScript(url);
        await window.tf.ready();
        return window.tf;
      } catch (err) { lastErr = err; }
    }
    tfPromise = null;
    throw lastErr;
  })();
  return tfPromise;
}

let modelPromise = null;
async function loadModel(tf) {
  modelPromise ??= tf.loadGraphModel(MODEL_URL).catch((err) => { modelPromise = null; throw err; });
  return modelPromise;
}

/** Mix the given stereo AudioBuffers down to 22,050 Hz mono, the rate Basic Pitch expects. */
async function toModelAudio(buffers) {
  const length = Math.ceil((buffers[0].length * RATE) / buffers[0].sampleRate);
  const ctx = new OfflineAudioContext(1, length, RATE);
  for (const b of buffers) {
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.connect(ctx.destination);
    src.start();
  }
  const out = (await ctx.startRendering()).getChannelData(0);
  // Normalise so quiet mixes still register.
  let peak = 0;
  for (let i = 0; i < out.length; i++) { const v = Math.abs(out[i]); if (v > peak) peak = v; }
  if (peak > 0.001) { const g = 0.9 / peak; for (let i = 0; i < out.length; i++) out[i] *= g; }
  return out;
}

/** Run Basic Pitch; returns one row of 88 note probabilities per frame (86 a second). */
async function noteFrames(audio, onProgress, signal) {
  const tf = await loadTf();
  const model = await loadModel(tf);
  const padded = new Float32Array(audio.length + OVERLAP / 2);
  padded.set(audio, OVERLAP / 2);
  const windows = Math.ceil(padded.length / HOP);
  const wanted = Math.floor(audio.length * (FPS / RATE));
  const frames = [];
  for (let w = 0; w < windows && frames.length < wanted; w++) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    onProgress?.(w / windows);
    const chunk = new Float32Array(WINDOW);
    chunk.set(padded.subarray(w * HOP, w * HOP + WINDOW));
    const out = tf.tidy(() => {
      const input = tf.tensor3d(chunk, [1, WINDOW, 1]);
      const res = model.execute(input, ['Identity_1']);
      const t = Array.isArray(res) ? res[0] : res;
      return t.slice([0, HALF_OVERLAP, 0], [1, t.shape[1] - OVERLAP_FRAMES, 88]).reshape([-1, 88]);
    });
    const rows = await out.array();
    out.dispose();
    for (const r of rows) { if (frames.length < wanted) frames.push(r); }
    await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
  }
  onProgress?.(1);
  return frames;
}

// ---- From notes to chord names ---------------------------------------------

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHAPES = [
  { suffix: '', tones: [[0, 1], [4, 1], [7, 0.8]], bias: 1 },
  { suffix: 'm', tones: [[0, 1], [3, 1], [7, 0.8]], bias: 1 },
  { suffix: '7', tones: [[0, 1], [4, 1], [7, 0.8], [10, 0.7]], bias: 0.96 },
  { suffix: 'm7', tones: [[0, 1], [3, 1], [7, 0.8], [10, 0.7]], bias: 0.96 },
];
const TEMPLATES = [];
for (let root = 0; root < 12; root++) {
  for (const s of SHAPES) {
    const v = new Float32Array(12);
    for (const [iv, w] of s.tones) v[(root + iv) % 12] = w;
    let n = 0; for (const x of v) n += x * x;
    n = Math.sqrt(n);
    for (let i = 0; i < 12; i++) v[i] /= n;
    TEMPLATES.push({ name: NOTE_NAMES[root] + s.suffix, root, v, bias: s.bias });
  }
}
export const NO_CHORD = 'N.C.';

const BLOCK_SECONDS = 0.5;
const SWITCH_COST = 0.22;
const MIN_SECONDS = 1;

/**
 * Turn Basic Pitch frames into a chord list [{ t, name }].
 * Pure function so it can be tested without a browser.
 */
export function framesToChords(frames, fps = FPS) {
  const per = Math.max(1, Math.round(BLOCK_SECONDS * fps));
  const blocks = [];
  for (let start = 0; start < frames.length; start += per) {
    const chroma = new Float32Array(12), bass = new Float32Array(12);
    let energy = 0;
    const end = Math.min(frames.length, start + per);
    for (let f = start; f < end; f++) {
      const row = frames[f];
      for (let k = 0; k < row.length; k++) {
        const p = row[k];
        if (p < 0.05) continue;
        const midi = LOWEST_MIDI + k, pc = midi % 12;
        chroma[pc] += p;
        energy += p;
        if (midi <= 52) bass[pc] += p; // E3 and below
      }
    }
    blocks.push({ chroma, bass, energy: energy / (end - start) });
  }
  if (!blocks.length) return [];

  const sorted = blocks.map((b) => b.energy).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  const quiet = Math.max(0.15, median * 0.2);

  // Score every chord for every block.
  const states = TEMPLATES.length + 1; // last state = no chord
  const scores = blocks.map((b) => {
    const s = new Float32Array(states);
    let n = 0; for (const x of b.chroma) n += x * x;
    n = Math.sqrt(n) || 1;
    let bm = 0; for (const x of b.bass) if (x > bm) bm = x;
    for (let i = 0; i < TEMPLATES.length; i++) {
      const t = TEMPLATES[i];
      let dot = 0; for (let k = 0; k < 12; k++) dot += t.v[k] * b.chroma[k];
      const bassBonus = bm > 0 ? 0.2 * (b.bass[t.root] / bm) : 0.1;
      s[i] = (dot / n) * 0.8 * t.bias + bassBonus;
    }
    s[states - 1] = b.energy < quiet ? 1.2 : 0;
    return s;
  });

  // Viterbi: best path where changing chord costs a little, so it doesn't flicker.
  const T = scores.length;
  let prev = Float32Array.from(scores[0]);
  const back = [];
  for (let t = 1; t < T; t++) {
    let best = 0;
    for (let j = 1; j < states; j++) if (prev[j] > prev[best]) best = j;
    const cur = new Float32Array(states), from = new Int16Array(states);
    for (let j = 0; j < states; j++) {
      const stay = prev[j], jump = prev[best] - SWITCH_COST;
      if (stay >= jump) { cur[j] = stay + scores[t][j]; from[j] = j; }
      else { cur[j] = jump + scores[t][j]; from[j] = best; }
    }
    back.push(from);
    prev = cur;
  }
  let state = 0;
  for (let j = 1; j < states; j++) if (prev[j] > prev[state]) state = j;
  const path = new Array(T);
  path[T - 1] = state;
  for (let t = T - 1; t > 0; t--) { state = back[t - 1][state]; path[t - 1] = state; }

  // Merge into segments, then fold very short ones into their neighbour.
  const name = (s) => (s === states - 1 ? NO_CHORD : TEMPLATES[s].name);
  let segs = [];
  for (let t = 0; t < T; t++) {
    const n = name(path[t]);
    if (segs.length && segs[segs.length - 1].name === n) segs[segs.length - 1].len++;
    else segs.push({ start: t, len: 1, name: n });
  }
  const minBlocks = Math.ceil(MIN_SECONDS / BLOCK_SECONDS);
  segs = segs.filter((s, i) => s.len >= minBlocks || i === 0);
  const out = [];
  for (const s of segs) {
    if (out.length && out[out.length - 1].name === s.name) continue;
    out.push({ t: +((s.start * per) / fps).toFixed(2), name: s.name });
  }
  if (out.length) out[0].t = 0;
  return out;
}

/**
 * Suggest chords for a song from its separated layers.
 * @param layers [{ name, buffer }] stereo AudioBuffers from the split
 * @returns [{ t, name, ai }] where ai is what the AI suggested (kept so edits can be undone)
 */
export async function suggestChords(layers, { onProgress, signal } = {}) {
  let use = layers.filter((l) => HARMONY_LAYERS.includes(l.name));
  if (!use.length) use = layers.filter((l) => l.name !== 'drums');
  if (!use.length) throw new Error('There are no layers with chords in them.');
  const audio = await toModelAudio(use.map((l) => l.buffer));
  const frames = await noteFrames(audio, onProgress, signal);
  return framesToChords(frames).map((c) => ({ ...c, ai: c.name }));
}

/** Tidy what someone typed into a chord name: "am7" → "Am7", "bb" → "Bb". */
export function tidyChordName(text) {
  const s = String(text || '').trim().replace(/\s+/g, '').slice(0, 16);
  if (!s) return '';
  if (/^(n\.?c\.?|-|—|none)$/i.test(s)) return NO_CHORD;
  return s[0].toUpperCase() + s.slice(1);
}

/** A plain-text chord sheet with a time for each change. */
export function chordSheet(title, chords, duration, fmt) {
  const lines = [
    `${title} – chords`,
    'Suggested by Unmix (AI), checked by you. * marks a chord you changed or added.',
    '',
  ];
  chords.forEach((c, i) => {
    const end = chords[i + 1]?.t ?? duration;
    const mark = c.ai !== c.name ? ' *' : '';
    lines.push(`${fmt(c.t).padStart(6)}  ${c.name}${mark}`.padEnd(24) + `(${Math.max(0, end - c.t).toFixed(1)} s)`);
  });
  lines.push('', 'Times are minutes:seconds from the start of the song.');
  return lines.join('\r\n') + '\r\n';
}
