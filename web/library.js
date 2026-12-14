// "Your songs": splits saved on this device (IndexedDB), so they can be
// reopened without splitting again. Audio is stored as 16-bit samples to
// halve the space, interleaved stereo per track.

const DB = 'unmix';
const STORE = 'songs';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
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

export function toInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const v = f32[i];
    out[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
  }
  return out;
}

export function toFloat32(i16) {
  const out = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) out[i] = i16[i] / 32768;
  return out;
}

/** Save or replace a song: { id, name, duration, quality, quick, created, stems: {name: Int16Array}, original: Int16Array } */
export async function saveSong(song) {
  try { await navigator.storage?.persist?.(); } catch { /* best effort */ }
  await run('readwrite', (s) => s.put(song));
}

/** List songs without their audio, newest first. */
export async function listSongs() {
  const all = await run('readonly', (s) => s.getAll());
  return (all || [])
    .map(({ stems, original, ...meta }) => ({ ...meta, bytes: meta.bytes ?? 0 }))
    .sort((a, b) => b.updated - a.updated);
}

export const getSong = (id) => run('readonly', (s) => s.get(id));
export const deleteSong = (id) => run('readwrite', (s) => s.delete(id));

/** Store the lyrics on a saved song (no-op if the song isn't saved). */
export async function saveLyrics(id, lyrics) {
  await run('readwrite', (s) => {
    const req = s.get(id);
    req.onsuccess = () => { if (req.result) s.put({ ...req.result, lyrics }); };
    return req;
  });
}

/** Store the chord list on a saved song (no-op if the song isn't saved). */
export async function saveChords(id, chords) {
  await run('readwrite', (s) => {
    const req = s.get(id);
    req.onsuccess = () => { if (req.result) s.put({ ...req.result, chords }); };
    return req;
  });
}

/** Store the melody on a saved song (no-op if the song isn't saved). */
export async function saveMelody(id, melody) {
  await run('readwrite', (s) => {
    const req = s.get(id);
    req.onsuccess = () => { if (req.result) s.put({ ...req.result, melody }); };
    return req;
  });
}
