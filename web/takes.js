// Your recorded takes, kept on this device (IndexedDB), and how they are put
// together into one "Your part" layer.
//
// A take is { id, songId, n, start (song seconds), sampleRate, data: Int16Array
// (mono), created, rank }. Takes are stacked: the one with the highest rank
// wins wherever takes overlap, with a short crossfade at its edges. "Use this
// take" just gives a take the highest rank.

import { toInt16 } from './library.js';

const DB = 'unmix-takes';
const STORE = 'takes';
const FADE_S = 0.012;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('song', 'songId');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('Saving was cancelled')); };
  }));
}

export async function loadTakes(songId) {
  const all = await run('readonly', (s) => s.index('song').getAll(songId));
  return (all || []).sort((a, b) => a.n - b.n);
}

export async function addTake(songId, start, sampleRate, f32, existing) {
  const n = existing.reduce((m, t) => Math.max(m, t.n), 0) + 1;
  const rank = existing.reduce((m, t) => Math.max(m, t.rank), 0) + 1;
  const take = { id: `${songId}:${Date.now()}:${n}`, songId, n, start, sampleRate, data: toInt16(f32), created: Date.now(), rank };
  try { await navigator.storage?.persist?.(); } catch { /* best effort */ }
  await run('readwrite', (s) => s.put(take));
  return take;
}

export async function useTake(take, existing) {
  take.rank = existing.reduce((m, t) => Math.max(m, t.rank), 0) + 1;
  await run('readwrite', (s) => s.put(take));
}

export const deleteTake = (id) => run('readwrite', (s) => s.delete(id));

export async function deleteSongTakes(songId) {
  for (const t of await loadTakes(songId)) await deleteTake(t.id);
}

export const takeLength = (t) => t.data.length / t.sampleRate;
export const takeEnd = (t) => t.start + takeLength(t);

/** Which take is heard at song time `at` (or null). */
export function takeAt(takes, at) {
  let best = null;
  for (const t of takes) if (at >= t.start && at < takeEnd(t) && (!best || t.rank > best.rank)) best = t;
  return best;
}

/**
 * Put every take into one mono track `length` samples long at `rate`,
 * lowest rank first, so higher-ranked takes replace what's under them.
 * `shift` (seconds, can be negative) moves every take, for the timing nudge.
 */
export function composeVoice(takes, length, rate, shift = 0) {
  const out = new Float32Array(length);
  const fade = Math.max(1, Math.round(FADE_S * rate));
  for (const t of [...takes].sort((a, b) => a.rank - b.rank)) {
    const src = t.data, step = t.sampleRate / rate;
    const from = Math.round((t.start + shift) * rate);
    const n = Math.floor(src.length / step);
    for (let i = 0; i < n; i++) {
      const j = from + i;
      if (j < 0 || j >= length) continue;
      const p = i * step, k = Math.floor(p), f = p - k;
      const v = ((src[k] * (1 - f)) + (src[Math.min(k + 1, src.length - 1)] * f)) / 32768;
      const w = Math.min(1, i / fade, (n - 1 - i) / fade);
      out[j] = out[j] * (1 - w) + v * w;
    }
  }
  return out;
}
