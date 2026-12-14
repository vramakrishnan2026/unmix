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
export const FPS = RATE / FFT_HOP; // 86.13 frames a second (not a whole number)
const WINDOW = RATE * 2 - FFT_HOP; // 43844 samples per model call
const OVERLAP_FRAMES = 30;
const HALF_OVERLAP = OVERLAP_FRAMES / 2;
const OVERLAP = OVERLAP_FRAMES * FFT_HOP;
const HOP = WINDOW - OVERLAP;
export const LOWEST_MIDI = 21; // the model's 88 outputs are A0..C8

/** The layers that carry the harmony. Drums would only confuse it. */
export const HARMONY_LAYERS = ['guitar', 'piano', 'bass', 'other'];
/**
 * The singer often carries the 3rd that makes a chord major or minor (the
 * band may only play roots and 5ths), so vocals are mixed in at half volume:
 * enough to tip Am vs A, not enough for the tune to steer the chord.
 */
const VOCALS_GAIN = 0.5;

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

/** Mix [{ buffer, gain }] stereo AudioBuffers down to 22,050 Hz mono, the rate Basic Pitch expects. */
export async function toModelAudio(tracks) {
  const length = Math.ceil((tracks[0].buffer.length * RATE) / tracks[0].buffer.sampleRate);
  const ctx = new OfflineAudioContext(1, length, RATE);
  for (const { buffer, gain } of tracks) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(ctx.destination);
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
export async function noteFrames(audio, onProgress, signal, { onsets = null } = {}) {
  const tf = await loadTf();
  const model = await loadModel(tf);
  const padded = new Float32Array(audio.length + OVERLAP / 2);
  padded.set(audio, OVERLAP / 2);
  const windows = Math.ceil(padded.length / HOP);
  const wanted = Math.floor(audio.length * (FPS / RATE));
  // Each model window gives a few more frames than the audio it moves on by
  // (142 frames for 141.3 frames' worth), so frames can't simply be strung
  // together: that drifts late by about half a percent (a second after three
  // minutes). Instead each frame goes to the slot for the time it stands for.
  const frames = new Array(wanted);
  const onRows = onsets ? new Array(wanted) : null;
  for (let w = 0; w < windows; w++) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    onProgress?.(w / windows);
    const chunk = new Float32Array(WINDOW);
    chunk.set(padded.subarray(w * HOP, w * HOP + WINDOW));
    const [out, on] = tf.tidy(() => {
      const input = tf.tensor3d(chunk, [1, WINDOW, 1]);
      const res = model.execute(input, onsets ? ['Identity_1', 'Identity_2'] : ['Identity_1']);
      const list = Array.isArray(res) ? res : [res];
      const cut = (t) => t.slice([0, HALF_OVERLAP, 0], [1, t.shape[1] - OVERLAP_FRAMES, 88]).reshape([-1, 88]);
      return [cut(list[0]), onsets ? cut(list[1]) : null];
    });
    const rows = await out.array();
    out.dispose();
    const onArr = on ? await on.array() : null;
    on?.dispose();
    rows.forEach((r, k) => {
      const at = Math.round((w * HOP + (k + HALF_OVERLAP) * FFT_HOP - OVERLAP / 2) / FFT_HOP);
      if (at < 0 || at >= wanted || frames[at]) return;
      frames[at] = r;
      if (onRows) onRows[at] = onArr[k];
    });
    if (w * HOP - OVERLAP / 2 > audio.length) break;
    await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
  }
  onProgress?.(1);
  // Fill any slot no frame landed in with the one before it.
  for (let f = 0; f < wanted; f++) {
    if (!frames[f]) frames[f] = frames[f - 1] || new Array(88).fill(0);
    if (onRows && !onRows[f]) onRows[f] = onRows[f - 1] || new Array(88).fill(0);
  }
  if (onsets) for (const r of onRows) onsets.push(r);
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
    TEMPLATES.push({ name: NOTE_NAMES[root] + s.suffix, root, minor: s.suffix.startsWith('m'), tones: s.tones.map(([iv]) => (root + iv) % 12), v, bias: s.bias });
  }
}
export const NO_CHORD = 'N.C.';

// Bass notes after the slash are spelled to suit the chord: E/G#, not E/Ab.
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARP_ROOTS = new Set([1, 2, 4, 6, 7, 9, 11]); // C# D E F# G A B
function bassName(pc, root) { return (SHARP_ROOTS.has(root) ? SHARP_NAMES : FLAT_NAMES)[pc]; }

// The song's key. When a chord's 3rd is faint (power chords, or only the
// singer has it), major or minor is decided by which one belongs to the key:
// in C major, A is almost always Am. Krumhansl–Kessler key profiles.
const KEY_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KEY_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
// Chords that belong to a key, as [interval from the key note, minor?].
const IN_MAJOR = [[0, false], [2, true], [4, true], [5, false], [7, false], [9, true]];
const IN_MINOR = [[0, true], [3, false], [5, true], [7, true], [7, false], [8, false], [10, false]];
function correlate(a, b) {
  const ma = a.reduce((x, y) => x + y, 0) / 12, mb = b.reduce((x, y) => x + y, 0) / 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
/** Best key for a 12-note profile: { tonic, minor, fit }. */
export function findKey(chroma) {
  let best = { tonic: 0, minor: false, fit: -2 };
  for (let tonic = 0; tonic < 12; tonic++) {
    const rot = Array.from({ length: 12 }, (_, i) => chroma[(i + tonic) % 12]);
    for (const [minor, prof] of [[false, KEY_MAJOR], [true, KEY_MINOR]]) {
      const fit = correlate(rot, prof);
      if (fit > best.fit) best = { tonic, minor, fit };
    }
  }
  return best;
}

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
      let low = -1;
      for (let k = 0; k < row.length; k++) {
        const p = row[k];
        if (p < 0.05) continue;
        const pc = (LOWEST_MIDI + k) % 12;
        chroma[pc] += p;
        energy += p;
        if (low < 0 && p >= 0.3) low = k;
      }
      // The bass note is the lowest clear note, if it's G3 or below.
      if (low >= 0 && LOWEST_MIDI + low <= 55) bass[(LOWEST_MIDI + low) % 12] += row[low];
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
      // A small nudge towards the bass note as root; kept small so C with E in
      // the bass stays C/E rather than turning into Em.
      const bassBonus = bm > 0 ? 0.1 * (b.bass[t.root] / bm) : 0.05;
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
  const spans = [];
  for (const s of segs) {
    if (spans.length && spans[spans.length - 1].name === s.name) continue;
    spans.push({ start: s.start, state: path[s.start], name: s.name });
  }
  spans.forEach((s, i) => { s.end = spans[i + 1]?.start ?? T; });

  // Major or minor? The 3rd decides, and it is often faint: guitars play
  // power chords, and the singer (only lightly in the mix) carries it. So
  // weigh the evidence over the whole chord, then over every chord on the
  // same root in the song (songs repeat their chords), and only then fall
  // back to the song's key.
  const sum3 = (from, to, root) => {
    const c = new Float32Array(12);
    for (let b = from; b < to; b++) for (let k = 0; k < 12; k++) c[k] += blocks[b].chroma[k];
    // Every note has a little background level from the note model; take it
    // off so a quiet but real 3rd stands out.
    const floor = [...c].sort((a, b) => a - b)[5];
    const top = Math.max(...c) - floor;
    return { m3: Math.max(0, c[(root + 3) % 12] - floor), M3: Math.max(0, c[(root + 4) % 12] - floor), top };
  };
  const verdict = ({ m3, M3, top }, ratio) => {
    const hi = Math.max(m3, M3), lo = Math.min(m3, M3);
    if (hi < 0.03 * top || hi < ratio * lo) return null;
    return m3 > M3;
  };
  const byRoot = new Map();
  for (const s of spans) {
    if (s.name === NO_CHORD) continue;
    const r = TEMPLATES[s.state].root, e = sum3(s.start, s.end, r), acc = byRoot.get(r) || { m3: 0, M3: 0, top: 0 };
    byRoot.set(r, { m3: acc.m3 + e.m3, M3: acc.M3 + e.M3, top: acc.top + e.top });
  }
  const songChroma = new Float32Array(12);
  for (const b of blocks) for (let k = 0; k < 12; k++) songChroma[k] += b.chroma[k];
  const key = findKey(songChroma);
  const inKey = new Set((key.minor ? IN_MINOR : IN_MAJOR).map(([iv, m]) => `${(key.tonic + iv) % 12}${m}`));
  for (const s of spans) {
    if (s.name === NO_CHORD) continue;
    const t = TEMPLATES[s.state];
    let minor = verdict(sum3(s.start, s.end, t.root), 1.5) ?? verdict(byRoot.get(t.root), 1.2);
    if (minor == null) {
      const maj = inKey.has(`${t.root}false`), min = inKey.has(`${t.root}true`);
      minor = maj !== min ? min : t.minor;
    }
    if (minor !== t.minor) {
      const want = NOTE_NAMES[t.root] + (minor ? 'm' : '') + (t.name.endsWith('7') ? '7' : '');
      s.state = TEMPLATES.findIndex((x) => x.name === want);
      s.name = want;
    }
  }
  for (let i = spans.length - 1; i > 0; i--) if (spans[i].name === spans[i - 1].name) { spans[i - 1].end = spans[i].end; spans.splice(i, 1); }

  // Slash chords: within each chord, find which note the bass is playing.
  // A bass note that holds for a second or more and isn't the root becomes
  // "C/E". Kept in the name; the mixer can hide it for beginners.
  const bassLevels = blocks.map((b) => b.bass.reduce((a, x) => a + x, 0)).sort((a, b) => a - b);
  const bassQuiet = Math.max(0.05, (bassLevels[Math.floor(bassLevels.length / 2)] || 0) * 0.25);
  const out = [];
  const push = (t, n) => {
    if (out.length && out[out.length - 1].name === n) return;
    out.push({ t: +((t * per) / fps).toFixed(2), name: n });
  };
  for (const s of spans) {
    if (s.name === NO_CHORD) { push(s.start, s.name); continue; }
    const tpl = TEMPLATES[s.state];
    // Which note is loudest in the bass, block by block. A block with no clear
    // bass keeps the note before it (or after it, at the start).
    const pcs = [];
    for (let b = s.start; b < s.end; b++) {
      const bass = blocks[b].bass;
      let total = 0, top = 0;
      for (let k = 0; k < 12; k++) { total += bass[k]; if (bass[k] > bass[top]) top = k; }
      pcs.push(total < bassQuiet ? -1 : top);
    }
    const firstKnown = pcs.find((p) => p >= 0) ?? -1;
    for (let i = 0; i < pcs.length; i++) if (pcs[i] < 0) pcs[i] = i ? pcs[i - 1] : firstKnown;
    // Runs of one bass note. A bass note shorter than a second (a walking or
    // passing note) doesn't count: that stretch is just the plain chord.
    const merged = [];
    for (let i = 0; i < pcs.length; i++) {
      const last = merged[merged.length - 1];
      if (last && last.pc === pcs[i]) last.end++;
      else merged.push({ pc: pcs[i], start: s.start + i, end: s.start + i + 1 });
    }
    for (const r of merged) if (r.end - r.start < minBlocks) r.pc = tpl.root;
    for (let i = merged.length - 1; i > 0; i--) {
      if (merged[i].pc === merged[i - 1].pc) { merged[i - 1].end = merged[i].end; merged.splice(i, 1); }
    }
    for (const r of merged) {
      const sum = new Float32Array(12);
      for (let b = r.start; b < r.end; b++) for (let k = 0; k < 12; k++) sum[k] += blocks[b].bass[k];
      let total = 0, top = 0;
      for (let k = 0; k < 12; k++) { total += sum[k]; if (sum[k] > sum[top]) top = k; }
      let n = s.name;
      if (r.pc !== tpl.root && total > 0 && top !== tpl.root && sum[top] >= 1.3 * sum[tpl.root]) {
        const chordTone = tpl.tones.includes(top);
        if (chordTone || (sum[top] >= 2 * sum[tpl.root] && sum[top] >= 0.5 * total)) n = `${s.name}/${bassName(top, tpl.root)}`;
      }
      push(r.start, n);
    }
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
  let use = layers.filter((l) => HARMONY_LAYERS.includes(l.name)).map((l) => ({ buffer: l.buffer, gain: 1 }));
  const vocals = layers.find((l) => l.name === 'vocals');
  if (use.length && vocals) use.push({ buffer: vocals.buffer, gain: VOCALS_GAIN });
  if (!use.length) use = layers.filter((l) => l.name !== 'drums').map((l) => ({ buffer: l.buffer, gain: 1 }));
  if (!use.length) throw new Error('There are no layers with chords in them.');
  const audio = await toModelAudio(use);
  const frames = await noteFrames(audio, onProgress, signal);
  return framesToChords(frames).map((c) => ({ ...c, ai: c.name }));
}

/** Tidy what someone typed into a chord name: "am7" → "Am7", "bb" → "Bb", "c/e" → "C/E". */
export function tidyChordName(text) {
  const s = String(text || '').trim().replace(/\s+/g, '').slice(0, 16);
  if (!s) return '';
  if (/^(n\.?c\.?|-|—|none)$/i.test(s)) return NO_CHORD;
  return (s[0].toUpperCase() + s.slice(1)).replace(/\/([a-g])/, (_, l) => '/' + l.toUpperCase());
}

/**
 * Chord styles the person can pick in the mixer:
 *  - 'slash': the full chord with its bass note, e.g. "C/E", "Am7/G".
 *  - 'easy':  for beginners, just the chord's root: the one note to play.
 *             "Am7/G" → "A", "C/E" → "C", "G7" → "G". A root note always fits
 *             the song, where turning Am into A major would clash with it.
 * The saved chord keeps every detail, so switching back and forth loses nothing.
 */
export const CHORD_STYLES = ['slash', 'easy'];
export function chordLabel(name, style) {
  if (!name || name === NO_CHORD || style !== 'easy') return name;
  const m = /^([A-G][#b]?)/.exec(name);
  return m ? m[1] : name;
}

/** A plain-text chord sheet with a time for each change. */
export function chordSheet(title, chords, duration, fmt, style = 'slash') {
  const lines = [
    `${title} – chords`,
    'Suggested by Unmix (AI), checked by you. * marks a chord you changed or added.',
    style === 'easy'
      ? 'Easy chords: one note per chord, the note to play (A = the A key).'
      : 'Slash chords: the note after the slash is the bass note (C/E = C chord with E in the bass).',
    '',
  ];
  chords.forEach((c, i) => {
    const end = chords[i + 1]?.t ?? duration;
    const mark = (c.mine ?? c.ai !== c.name) ? ' *' : '';
    lines.push(`${fmt(c.t).padStart(6)}  ${c.name}${mark}`.padEnd(24) + `(${Math.max(0, end - c.t).toFixed(1)} s)`);
  });
  lines.push('', 'Times are minutes:seconds from the start of the song.');
  return lines.join('\r\n') + '\r\n';
}
