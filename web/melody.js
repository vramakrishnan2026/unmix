// The tune, from the vocals layer: Basic Pitch (the same note-reading model
// the chord finder uses) reads the singing, and the strongest note at each
// moment becomes a melody note on the piano. Singing slides and wobbles, so
// short blips are dropped and the result is moved by whole octaves into the
// right hand's range (middle C up to B5). People can fix any note by hand.

import { toModelAudio, noteFrames, FPS, LOWEST_MIDI } from './chords.js';

const LOWEST_SUNG = 40;   // E2
const HIGHEST_SUNG = 88;  // E6
const ON = 0.35;          // a note starts when it's this likely…
const HOLD = 0.22;        // …and carries on while it stays above this
const MIN_NOTE = 0.11;    // seconds; anything shorter is a slide or a blip
const ONSET = 0.7;        // how sure the model must be that a new note starts
export const RH_LOW = 60, RH_HIGH = 83; // where the right hand plays

/** [{ t, d, m, ai }] notes from Basic Pitch frames (one row of 88 per frame). */
export function framesToMelody(frames, onsets = null, fps = FPS) {
  const n = frames.length;
  const pitch = new Int16Array(n).fill(-1);
  let cur = -1;
  for (let f = 0; f < n; f++) {
    const row = frames[f];
    let best = -1, bp = 0;
    for (let m = LOWEST_SUNG; m <= HIGHEST_SUNG; m++) {
      const p = row[m - LOWEST_MIDI];
      if (p > bp) { bp = p; best = m; }
    }
    // Stay on the note that's sounding unless another one is clearly stronger.
    if (cur >= 0 && row[cur - LOWEST_MIDI] >= HOLD && !(best !== cur && bp > row[cur - LOWEST_MIDI] + 0.25)) pitch[f] = cur;
    else if (bp >= ON) pitch[f] = cur = best;
    else cur = -1;
  }
  // Smooth over one- or two-frame wobbles.
  const sm = new Int16Array(pitch);
  for (let f = 2; f < n - 2; f++) {
    const w = [pitch[f - 2], pitch[f - 1], pitch[f], pitch[f + 1], pitch[f + 2]].sort((a, b) => a - b);
    sm[f] = w[2];
  }
  // Runs of one pitch become notes. A new sung word on the same pitch as the
  // one before ("twin-kle") shows up in the model's onset output: split there.
  const notes = [];
  const add = (f, g, m) => { if ((g - f) / fps >= MIN_NOTE) notes.push({ t: f / fps, d: (g - f) / fps, m }); };
  for (let f = 0; f < n;) {
    let g = f;
    while (g < n && sm[g] === sm[f]) g++;
    if (sm[f] >= 0) {
      const m = sm[f], o = (k) => (onsets ? onsets[k][m - LOWEST_MIDI] : 0);
      let start = f;
      for (let k = f + 2; k < g - 2; k++) {
        if (o(k) >= ONSET && o(k) >= Math.max(o(k - 1), o(k - 2), o(k + 1), o(k + 2)) && (k - start) / fps >= MIN_NOTE && (g - k) / fps >= MIN_NOTE) {
          // The onset rises a frame or two before the sound: start the new note at the rise.
          let at = k; while (at > start + 1 && o(at - 1) > 0.3 && o(at - 1) < o(at)) at--;
          add(start, at, m); start = at;
        }
      }
      add(start, g, m);
    }
    f = g;
  }
  return fitToHand(notes).map((x) => ({ t: +x.t.toFixed(2), d: +x.d.toFixed(2), m: x.m, ai: x.m }));
}

/** Move the whole tune by octaves so most of it sits under the right hand, then fold in the outliers. */
export function fitToHand(notes) {
  if (!notes.length) return notes;
  const sorted = notes.map((x) => x.m).sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)];
  const shift = Math.round((66 - mid) / 12) * 12;
  return notes.map((x) => {
    let m = x.m + shift;
    while (m < RH_LOW) m += 12;
    while (m > RH_HIGH) m -= 12;
    return { ...x, m };
  });
}

/** Find the tune in the vocals layer (an AudioBuffer). */
export async function suggestMelody(vocals, { onProgress, signal } = {}) {
  const audio = await toModelAudio([{ buffer: vocals, gain: 1 }]);
  const onsets = [];
  const frames = await noteFrames(audio, onProgress, signal, { onsets });
  return framesToMelody(frames, onsets);
}

/** The melody note sounding at time t (or about to, within `ahead` seconds), as an index, or −1. */
export function noteAt(notes, t, ahead = 0) {
  let lo = 0, hi = notes.length - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (notes[mid].t <= t + ahead) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  if (ans >= 0 && t > notes[ans].t + notes[ans].d + 0.05) return -1;
  return ans;
}
