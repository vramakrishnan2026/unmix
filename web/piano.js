// Piano guide: a keyboard under the chords that lights up the keys to press
// for the chord that's playing, with the next chord's keys marked faintly.
// Right hand plays the chord from middle C up; left hand plays the bass note
// (the note after the slash, or the root) an octave lower.

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const LOW = 48;   // C3: lowest key drawn
const HIGH = 83;  // B5: highest key drawn
const RH = 60;    // middle C: right hand starts here
const LH = 48;    // C3: left hand octave

// Chord qualities, longest first so "m7b5" wins over "m7".
const QUALITIES = [
  ['m7b5', [0, 3, 6, 10]], ['maj7', [0, 4, 7, 11]], ['dim7', [0, 3, 6, 9]], ['add9', [0, 4, 7, 14]],
  ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['sus', [0, 5, 7]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]],
  ['m9', [0, 3, 7, 10, 14]], ['m7', [0, 3, 7, 10]], ['m6', [0, 3, 7, 9]], ['M7', [0, 4, 7, 11]],
  ['maj', [0, 4, 7]], ['min', [0, 3, 7]], ['9', [0, 4, 7, 10, 14]], ['7', [0, 4, 7, 10]], ['6', [0, 4, 7, 9]],
  ['5', [0, 7]], ['+', [0, 4, 8]], ['°', [0, 3, 6]], ['m', [0, 3, 7]], ['', [0, 4, 7]],
];

const pcOf = (s) => {
  const m = /^([A-G])([#b]?)/.exec(s);
  if (!m) return null;
  return (PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? 11 : 0)) % 12;
};

/**
 * The keys for a chord name such as "C", "Am7", "D/F#" or just "A" (easy chords).
 * Returns { right: [midi], left: [midi], names } or null for no chord.
 * `rootOnly` gives just the root (what easy chords ask beginners to play).
 */
export const NOTE_NAMES = SHARPS;
export function chordKeys(name, rootOnly = false) {
  if (!name || /^N\.?C\.?$/i.test(name)) return null;
  const [main, slash] = String(name).split('/');
  const root = pcOf(main);
  if (root === null) return null;
  const rest = main.replace(/^[A-G][#b]?/, '');
  const quality = QUALITIES.find(([q]) => rest.startsWith(q)) || QUALITIES[QUALITIES.length - 1];
  const flats = /b/.test(main.slice(1, 2)) || /b/.test(slash || '') || [5, 10, 3, 8, 1].includes(root);
  const noteName = (m) => (flats ? FLATS : SHARPS)[m % 12];
  const bass = slash ? pcOf(slash) ?? root : root;
  const right = rootOnly ? [RH + root] : quality[1].map((iv) => RH + root + iv).filter((m) => m <= HIGH);
  const left = [LH + bass];
  return { right, left, names: { right: right.map(noteName), left: left.map(noteName) } };
}

/** Draw the keyboard into `host` once; returns { show(now, next) }. */
export function makeKeyboard(host) {
  const whites = [], blacks = [];
  for (let m = LOW; m <= HIGH; m++) ([1, 3, 6, 8, 10].includes(m % 12) ? blacks : whites).push(m);
  const W = 100 / whites.length;
  const xOf = (m) => whites.indexOf(m) * W;
  let html = '';
  for (const m of whites) {
    const label = SHARPS[m % 12] + (m % 12 === 0 ? Math.floor(m / 12) - 1 : '');
    html += `<div class="pk-w" data-m="${m}" style="left:${xOf(m)}%;width:${W}%"><span class="pk-dot"></span><span class="pk-name">${m % 12 === 0 ? label : SHARPS[m % 12]}</span></div>`;
  }
  for (const m of blacks) html += `<div class="pk-b" data-m="${m}" style="left:${xOf(m - 1) + W * 0.68}%;width:${W * 0.64}%"><span class="pk-dot"></span></div>`;
  host.innerHTML = `<div class="pk-keys"><canvas class="pk-fall" hidden></canvas><div class="pk-board">${html}</div></div>`;
  const keys = new Map([...host.querySelectorAll('[data-m]')].map((el) => [Number(el.dataset.m), el]));
  const canvas = host.querySelector('.pk-fall');
  return {
    keys,
    /**
     * Falling notes: `bars` are [{ m, t, d, kind: 'rh' | 'lh' }] in song seconds; `now` is the song
     * position and `ahead` how many seconds of the future to show. Pass null to hide.
     */
    fall(bars, now, ahead) {
      canvas.hidden = !bars;
      if (!bars) return;
      const dpr = window.devicePixelRatio || 1;
      const r = canvas.getBoundingClientRect();
      const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      // Faint guide lines between octaves, so it's easy to follow a note down to its key.
      ctx.fillStyle = 'rgba(29,29,36,0.06)';
      for (const m of keys.keys()) if (m % 12 === 0) ctx.fillRect(Math.round(xOf(m) / 100 * w), 0, 1, h);
      for (const b of bars) {
        const el = keys.get(b.m);
        if (!el) continue;
        const black = el.classList.contains('pk-b');
        const x = (parseFloat(el.style.left) / 100) * w, bw = (parseFloat(el.style.width) / 100) * w;
        const y1 = h - ((b.t - now) / ahead) * h, y0 = h - ((b.t + b.d - now) / ahead) * h;
        const top = Math.max(0, y0), bottom = Math.min(h, y1);
        if (bottom <= 0 || top >= h || bottom - top < 1) continue;
        const pad = (black ? 1 : 3) * dpr;
        ctx.fillStyle = b.kind === 'rh' ? (black ? '#D9480F' : '#FF6C2F') : 'rgba(118,91,167,0.55)';
        const rr = Math.min(6 * dpr, (bottom - top) / 2, (bw - 2 * pad) / 2);
        ctx.beginPath();
        ctx.roundRect(x + pad, top, bw - 2 * pad, bottom - top - 2 * dpr, rr);
        ctx.fill();
        if (b.kind === 'rh' && b.label && bottom - top > 20 * dpr && bw > 18 * dpr) {
          ctx.fillStyle = '#fff';
          ctx.font = `700 ${11 * dpr}px Archivo, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(b.label, x + bw / 2, bottom - 8 * dpr);
        }
      }
    },
    show(now, next) {
      for (const [m, el] of keys) {
        el.classList.toggle('rh', !!now?.right.includes(m));
        el.classList.toggle('lh', !!now?.left.includes(m));
        el.classList.toggle('next', !!next && (next.right.includes(m) || next.left.includes(m)) && !now?.right.includes(m) && !now?.left.includes(m));
      }
      // On a narrow screen the keyboard scrolls: keep the lit keys in view.
      if (now && host.scrollWidth > host.clientWidth && !host.matches(':active')) {
        const lit = [...now.left, ...now.right].map((m) => keys.get(m)).filter(Boolean);
        const from = Math.min(...lit.map((el) => el.offsetLeft)), to = Math.max(...lit.map((el) => el.offsetLeft + el.offsetWidth));
        host.scrollTo({ left: (from + to) / 2 - host.clientWidth / 2, behavior: 'smooth' });
      }
    },
  };
}
