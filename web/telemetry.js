// Anonymous usage reports for the admin stats page: what happened (a split
// finished, a download), never the song, file name or anything personal.
// A random id per browser lets us count visitors.

let vid = null;
try {
  vid = localStorage.getItem('unmix-vid');
  if (!vid) { vid = crypto.randomUUID(); localStorage.setItem('unmix-vid', vid); }
} catch { vid = null; }

export const device = /iPad|Tablet/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)) ? 'tablet'
  : /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'phone' : 'desktop';

let queue = [], timer = 0;
function flush() {
  clearTimeout(timer);
  if (!queue.length) return;
  const body = JSON.stringify(queue.splice(0, 20));
  try {
    if (!navigator.sendBeacon?.('/api/event', new Blob([body], { type: 'application/json' }))) {
      fetch('/api/event', { method: 'POST', body, keepalive: true, headers: { 'content-type': 'application/json' } }).catch(() => {});
    }
  } catch { /* reports are best effort */ }
}

/** Report an event. Data values: numbers, booleans or short strings. */
export function track(type, data = {}) {
  queue.push({ type, vid, data: { device, ...data } });
  clearTimeout(timer);
  timer = setTimeout(flush, 1500);
}
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

/** Report how much this browser keeps in Your songs (once per page load). */
let storageSent = false;
export async function reportStorage(songs) {
  if (storageSent) return;
  storageSent = true;
  let usageMb = null, quotaMb = null, persisted = false;
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) { usageMb = est.usage / 1048576; quotaMb = est.quota / 1048576; }
    persisted = !!(await navigator.storage?.persisted?.());
  } catch { /* not available */ }
  const mb = songs.reduce((n, s) => n + (s.bytes || 0), 0) / 1048576;
  track('storage', { songs: songs.length, mb, usageMb, quotaMb, persisted });
}

track('visit', { isolated: !!self.crossOriginIsolated, webgpu: !!navigator.gpu });
