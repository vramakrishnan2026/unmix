// Keeping a split going when the person looks away, and picking it up again
// when it is interrupted.
//
// The split runs in the page, so the browser decides whether it may keep
// running: phones freeze a page whose app is in the background, and a frozen
// page can lose its graphics chip. So the song is split in sections, each one
// saved here as it finishes; a split that stops (or a page that is reloaded and
// given the same song) carries on from the last saved section.

const DB = 'unmix-jobs';
const STORE = 'sections';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(out?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally { db.close(); }
}

/** A fingerprint of the song's audio and the model, so the same song finds its saved sections. */
export function jobKey(audio, quality) {
  let h = 2166136261 >>> 0;
  const mix = (x) => { h ^= x; h = Math.imul(h, 16777619) >>> 0; };
  mix(audio.length); mix(audio.sampleRate); mix(audio.numberOfChannels);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c);
    const step = Math.max(1, Math.floor(d.length / 4096));
    for (let i = 0; i < d.length; i += step) mix(Math.round(d[i] * 32767) & 0xffff);
  }
  return `${quality}:${audio.length}:${h.toString(36)}`;
}

/** Saved sections for a job: Map(index → { stems: { name: Int16Array } }). */
export async function loadSections(key) {
  const found = new Map();
  try {
    const range = IDBKeyRange.bound(`${key}#`, `${key}#￿`);
    const rows = await tx('readonly', (s) => s.getAll(range));
    for (const r of rows || []) found.set(r.index, r);
  } catch (err) { console.warn('Could not read saved split progress:', err); }
  return found;
}

export async function saveSection(key, index, stems) {
  const packed = {};
  for (const [name, f] of Object.entries(stems)) {
    const a = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) a[i] = Math.max(-1, Math.min(1, f[i])) * 32767;
    packed[name] = a;
  }
  try {
    await tx('readwrite', (s) => s.put({ index, stems: packed, saved: Date.now() }, `${key}#${String(index).padStart(4, '0')}`));
  } catch (err) { console.warn('Could not save split progress:', err); }
}

export async function clearJob(key) {
  try { await tx('readwrite', (s) => s.delete(IDBKeyRange.bound(`${key}#`, `${key}#￿`))); } catch { /* nothing saved */ }
}

/** Forget progress older than a week (a split someone never came back to). */
export async function clearOldJobs(maxAgeMs = 7 * 86400e3) {
  try {
    await tx('readwrite', (s) => {
      const req = s.openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        if (Date.now() - (c.value.saved || 0) > maxAgeMs) c.delete();
        c.continue();
      };
      return null;
    });
  } catch { /* no saved progress */ }
}

// ---- Screen wake lock: stop a phone locking (and pausing the split) mid-way.
let wakeLock = null, wantAwake = false;
async function grabWakeLock() {
  if (!wantAwake || wakeLock || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* not allowed (battery saver, no user gesture): the split still runs */ }
}
document.addEventListener('visibilitychange', grabWakeLock);   // the lock is dropped when the page is hidden
export function keepAwake(on) {
  wantAwake = on;
  if (on) grabWakeLock();
  else { wakeLock?.release().catch(() => {}); wakeLock = null; }
}

// ---- Progress in the tab title, so it shows while the person is in another tab.
const baseTitle = document.title;
export function titleProgress(fraction) {
  document.title = fraction == null ? baseTitle : `${Math.round(fraction * 100)}% · Splitting – Unmix`;
}

// ---- A notification when a split finishes while the page is hidden.
export const canNotify = () => 'Notification' in window && window.isSecureContext
  && Notification.permission !== 'denied' && matchMedia('(hover: hover)').matches;
export async function askToNotify() {
  try { return (await Notification.requestPermission()) === 'granted'; } catch { return false; }
}
export function notifyDone(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted' || document.visibilityState === 'visible') return;
  try {
    const n = new Notification(title, { body, tag: 'unmix-split' });
    n.onclick = () => { window.focus(); n.close(); };
  } catch { /* some browsers only allow notifications from a service worker */ }
}
