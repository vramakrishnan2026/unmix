// Guitar, ukulele and bass guides: a chord box (the chord-book diagram) for
// the chord that's playing, worked out from the chord's notes, and for bass a
// short neck showing the one note to play.

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const INSTRUMENTS = {
  guitar: { label: 'Guitar', strings: [40, 45, 50, 55, 59, 64], names: ['E', 'A', 'D', 'G', 'B', 'E'], needBass: true },
  ukulele: { label: 'Ukulele', strings: [67, 60, 64, 69], names: ['G', 'C', 'E', 'A'], needBass: false },
  bass: { label: 'Bass guitar', strings: [28, 33, 38, 43], names: ['E', 'A', 'D', 'G'] },
};

const QUALITIES = [
  ['m7b5', [0, 3, 6, 10]], ['maj7', [0, 4, 7, 11]], ['dim7', [0, 3, 6, 9]], ['add9', [0, 4, 7, 2]],
  ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['sus', [0, 5, 7]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]],
  ['m9', [0, 3, 7, 10, 2]], ['m7', [0, 3, 7, 10]], ['m6', [0, 3, 7, 9]], ['M7', [0, 4, 7, 11]],
  ['maj', [0, 4, 7]], ['min', [0, 3, 7]], ['9', [0, 4, 7, 10, 2]], ['7', [0, 4, 7, 10]], ['6', [0, 4, 7, 9]],
  ['5', [0, 7]], ['+', [0, 4, 8]], ['m', [0, 3, 7]], ['', [0, 4, 7]],
];
const pcOf = (s) => { const m = /^([A-G])([#b]?)/.exec(s || ''); return m ? (PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? 11 : 0)) % 12 : null; };

/** { root, bass, tones: [pc], flats } for a chord name, or null. */
export function parseChord(name) {
  if (!name || /^N\.?C\.?$/i.test(name)) return null;
  const [main, slash] = String(name).split('/');
  const root = pcOf(main);
  if (root === null) return null;
  const rest = main.replace(/^[A-G][#b]?/, '');
  const q = QUALITIES.find(([k]) => rest.startsWith(k)) || QUALITIES[QUALITIES.length - 1];
  const flats = main[1] === 'b' || /b/.test(slash || '') || [5, 10, 3, 8, 1].includes(root);
  const kind = { maj: '', min: 'm', M7: 'maj7', sus: 'sus4', '+': 'aug' }[q[0]] ?? q[0];
  return { root, kind, bass: slash ? pcOf(slash) ?? root : root, tones: q[1].map((i) => (root + i) % 12), flats };
}
export const noteName = (pc, flats) => (flats ? FLATS : SHARPS)[((pc % 12) + 12) % 12];

// Shapes people actually learn: open chords first, then barre chords (E and A
// shapes) for the rest. Frets low string → high string, 'x' = don't play.
const OPEN_GUITAR = {
  '0:': 'x32010', '2:': 'xx0232', '4:': '022100', '7:': '320003', '9:': 'x02220',
  '9:m': 'x02210', '4:m': '022000', '2:m': 'xx0231',
  '9:7': 'x02020', '11:7': 'x21202', '0:7': 'x32310', '2:7': 'xx0212', '4:7': '020100', '7:7': '320001',
  '9:m7': 'x02010', '2:m7': 'xx0211', '4:m7': '020000',
  '0:maj7': 'x32000', '2:maj7': 'xx0222', '9:maj7': 'x02120', '5:maj7': 'xx3210', '7:maj7': '320002',
  '9:sus4': 'x02230', '2:sus4': 'xx0233', '4:sus4': '022200', '9:sus2': 'x02200', '2:sus2': 'xx0230',
};
const OPEN_UKE = {
  '0:': '0003', '2:': '2220', '4:': '1402', '5:': '2010', '7:': '0232', '9:': '2100', '11:': '4322', '10:': '3211',
  '9:m': '2000', '11:m': '4222', '0:m': '0333', '2:m': '2210', '4:m': '0432', '5:m': '1013', '7:m': '0231',
  '0:7': '0001', '2:7': '2223', '4:7': '1202', '5:7': '2313', '7:7': '0212', '9:7': '0100', '11:7': '2322',
  '9:m7': '0000', '2:m7': '2213', '4:m7': '0202', '0:maj7': '0002',
};
const BARRE = { // [shape name, frets relative to the barre fret r], −1 = don't play
  E: { '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0] },
  A: { '': [-1, 0, 2, 2, 2, 0], m: [-1, 0, 2, 2, 1, 0], 7: [-1, 0, 2, 0, 2, 0], m7: [-1, 0, 2, 0, 1, 0], maj7: [-1, 0, 2, 1, 2, 0] },
};
function known(chord, instKey) {
  const k = `${chord.root}:${chord.kind}`;
  if (instKey === 'ukulele') return OPEN_UKE[k] ? [...OPEN_UKE[k]].map(Number) : null;
  if (instKey !== 'guitar' || chord.bass !== chord.root) return null;
  if (OPEN_GUITAR[k]) return [...OPEN_GUITAR[k]].map((c) => (c === 'x' ? -1 : Number(c)));
  const r = ((chord.root - 4) % 12 + 12) % 12 || 12, a = ((chord.root - 9) % 12 + 12) % 12 || 12;
  const opts = [];
  if (BARRE.E[chord.kind]) opts.push({ at: r, rel: BARRE.E[chord.kind] });
  if (BARRE.A[chord.kind]) opts.push({ at: a, rel: BARRE.A[chord.kind] });
  const pick = opts.filter((o) => o.at <= 10).sort((x, y) => x.at - y.at)[0];
  return pick ? pick.rel.map((f) => (f < 0 ? -1 : pick.at + f)) : null;
}

function finish(frets) {
  const n = frets.length;
  const fretted = frets.filter((f) => f > 0);
  const min = fretted.length ? Math.min(...fretted) : 0, max = fretted.length ? Math.max(...fretted) : 0;
  const atMin = frets.map((f, s) => (f === min && min > 0 ? s : -1)).filter((s) => s >= 0);
  const barre = atMin.length >= 2 && frets.slice(atMin[0]).every((f) => f >= min) ? { fret: min, from: atMin[0], to: n - 1 } : null;
  const fingersUsed = barre ? 1 + fretted.filter((f) => f > min).length : fretted.length;
  const shape = { frets, min, max, barre, fingersUsed };
  const order = frets.map((f, s) => ({ f, s })).filter((x) => x.f > 0 && !(barre && x.f === barre.fret)).sort((p, q) => p.f - q.f || p.s - q.s);
  shape.fingers = frets.map(() => 0);
  if (barre) frets.forEach((f, s) => { if (f === barre.fret) shape.fingers[s] = 1; });
  order.forEach((x, i) => { shape.fingers[x.s] = Math.min(4, (barre ? 2 : 1) + i); });
  return shape;
}

const cache = new Map();
/**
 * A playable shape for `chord` on `inst`: frets per string (−1 = don't play,
 * 0 = open), fingers per string, and the barre if any. Searches positions
 * 0–9 and keeps the easiest shape that has every note of the chord (the 5th
 * may be left out of bigger chords) with the right bass note at the bottom.
 */
export function chordShape(chord, instKey) {
  const inst = INSTRUMENTS[instKey];
  const key = `${instKey}:${chord.tones.join(',')}:${chord.bass}`;
  if (cache.has(key)) return cache.get(key);
  const k = known(chord, instKey);
  if (k) { const sh = finish(k); cache.set(key, sh); return sh; }
  const n = inst.strings.length;
  const tones = new Set(chord.tones);
  const fifth = (chord.root + 7) % 12;
  let best = null;
  for (let pos = 0; pos <= 9; pos++) {
    const lo = Math.max(1, pos), hi = pos + 3;
    const options = inst.strings.map((open) => {
      const o = instKey === 'ukulele' ? [] : [-1];
      if (tones.has(open % 12)) o.push(0);
      for (let f = lo; f <= hi; f++) if (tones.has((open + f) % 12)) o.push(f);
      return o;
    });
    const frets = new Array(n);
    const walk = (s) => {
      if (s === n) { consider(frets.slice(), pos); return; }
      for (const f of options[s]) { frets[s] = f; walk(s + 1); }
    };
    walk(0);
  }
  function consider(frets, pos) {
    const played = frets.map((f, s) => (f < 0 ? null : inst.strings[s] + f));
    const sounding = played.filter((m) => m !== null);
    if (sounding.length < Math.min(3, n)) return;
    const have = new Set(sounding.map((m) => m % 12));
    const missing = chord.tones.filter((t) => !have.has(t));
    if (missing.length > 1 || (missing.length === 1 && (missing[0] !== fifth || chord.tones.length < 4))) return;
    const first = frets.findIndex((f) => f >= 0), last = frets.length - 1 - [...frets].reverse().findIndex((f) => f >= 0);
    if (inst.needBass && played[first] % 12 !== chord.bass) return;
    const inner = frets.slice(first, last + 1).filter((f) => f < 0).length;
    if (inner > 0) return;
    const fretted = frets.filter((f) => f > 0);
    const min = fretted.length ? Math.min(...fretted) : 0, max = fretted.length ? Math.max(...fretted) : 0;
    // Barre: several strings on the lowest fret, from the first such string up, with no open strings above it.
    const atMin = frets.map((f, s) => (f === min && min > 0 ? s : -1)).filter((s) => s >= 0);
    const barre = atMin.length >= 2 && frets.slice(atMin[0]).every((f) => f >= min);
    const fingers = barre ? 1 + fretted.filter((f) => f > min).length : fretted.length;
    if (fingers > 4) return;
    const cost = (n - sounding.length) * 1.2 + min * 1.6 + (max - min) * 1.2 + fingers * 0.6 + (barre ? 2.2 : 0) + inner * 3 + (n - (last - first + 1)) * 0.9 + missing.length * 1.5 - frets.filter((f) => f === 0).length * 0.4;
    if (!best || cost < best.cost) best = { cost, frets, min, max, barre: barre ? { fret: min, from: atMin[0], to: n - 1 } : null };
  }
  if (best) best = finish(best.frets);
  cache.set(key, best);
  return best;
}

/** Where to play one note on a bass (or the low strings of a guitar): lowest comfortable spot. */
export function notePlace(pc, instKey) {
  const inst = INSTRUMENTS[instKey];
  let best = null;
  inst.strings.forEach((open, s) => {
    for (let f = 0; f <= 7; f++) if ((open + f) % 12 === pc) { const c = f + s * 2; /* low strings first: the root sits under the music */ if (!best || c < best.c) best = { s, f, c }; }
  });
  return best;
}

// ---- Drawing (SVG strings, so they scale cleanly) ----

/** Chord box: vertical strings, horizontal frets, dots with finger numbers. */
export function chordBoxSVG(shape, instKey, { size = 1, faint = false } = {}) {
  const inst = INSTRUMENTS[instKey];
  const n = inst.strings.length, rows = 5;
  const gap = 34, top = 44, left = 34, h = gap * rows, w = gap * (n - 1);
  const W = left * 2 + w, H = top + h + 34;
  const start = shape.max > 5 ? shape.min : 1; // first fret drawn
  const ink = faint ? '#9A99A0' : '#1D1D24', dot = faint ? '#C9C7C0' : '#1D1D24';
  let g = '';
  for (let s = 0; s < n; s++) g += `<line x1="${left + s * gap}" y1="${top}" x2="${left + s * gap}" y2="${top + h}" stroke="${ink}" stroke-width="2"/>`;
  for (let r = 0; r <= rows; r++) g += `<line x1="${left}" y1="${top + r * gap}" x2="${left + w}" y2="${top + r * gap}" stroke="${ink}" stroke-width="${r === 0 && start === 1 ? 7 : 2}"/>`;
  if (start > 1) g += `<text x="${left - 12}" y="${top + gap / 2 + 6}" text-anchor="end" font-size="17" font-weight="700" fill="${ink}">${start}</text>`;
  shape.frets.forEach((f, s) => {
    const x = left + s * gap;
    if (f < 0) g += `<text x="${x}" y="${top - 14}" text-anchor="middle" font-size="20" font-weight="700" fill="${ink}">×</text>`;
    else if (f === 0) g += `<circle cx="${x}" cy="${top - 20}" r="8" fill="none" stroke="${ink}" stroke-width="2.5"/>`;
  });
  if (shape.barre) {
    const y = top + (shape.barre.fret - start + 0.5) * gap;
    g += `<rect x="${left + shape.barre.from * gap - 13}" y="${y - 13}" width="${(shape.barre.to - shape.barre.from) * gap + 26}" height="26" rx="13" fill="${dot}"/>`;
    g += `<text x="${left + shape.barre.from * gap}" y="${y + 6}" text-anchor="middle" font-size="16" font-weight="800" fill="#fff">1</text>`;
  }
  shape.frets.forEach((f, s) => {
    if (f <= 0 || (shape.barre && f === shape.barre.fret)) return;
    const x = left + s * gap, y = top + (f - start + 0.5) * gap;
    g += `<circle cx="${x}" cy="${y}" r="14" fill="${dot}"/><text x="${x}" y="${y + 6}" text-anchor="middle" font-size="16" font-weight="800" fill="#fff">${shape.fingers[s]}</text>`;
  });
  inst.names.forEach((nm, s) => { g += `<text x="${left + s * gap}" y="${top + h + 24}" text-anchor="middle" font-size="14" fill="#55555F">${nm}</text>`; });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W * size}" height="${H * size}" aria-hidden="true">${g}</svg>`;
}

/** A short neck (frets 0–7) with one note marked, and an optional ring for the next note. */
export function neckSVG(instKey, place, next, label) {
  const inst = INSTRUMENTS[instKey];
  const n = inst.strings.length, frets = 7;
  const fw = 64, gap = 26, left = 60, top = 14, w = fw * frets, h = gap * (n - 1);
  const yOf = (s) => top + (n - 1 - s) * gap; // high string on top, like tab
  const xOf = (f) => (f === 0 ? left - 18 : left + (f - 0.5) * fw);
  let g = `<rect x="${left}" y="${top}" width="${w}" height="${h}" fill="#F7F1E6"/>`;
  for (let f = 0; f <= frets; f++) g += `<line x1="${left + f * fw}" y1="${top}" x2="${left + f * fw}" y2="${top + h}" stroke="#1D1D24" stroke-width="${f === 0 ? 6 : 2}"/>`;
  [3, 5, 7].forEach((f) => { g += `<circle cx="${left + (f - 0.5) * fw}" cy="${top + h / 2}" r="5" fill="#DCDAD2"/>`; });
  for (let s = 0; s < n; s++) g += `<line x1="${left}" y1="${yOf(s)}" x2="${left + w}" y2="${yOf(s)}" stroke="#55555F" stroke-width="${1.5 + (n - s) * 0.4}"/><text x="12" y="${yOf(s) + 5}" font-size="14" fill="#55555F" text-anchor="middle">${inst.names[s]}</text>`;
  for (let f = 1; f <= frets; f++) g += `<text x="${left + (f - 0.5) * fw}" y="${top + h + 22}" font-size="13" fill="#55555F" text-anchor="middle">${f}</text>`;
  if (next) g += `<circle cx="${xOf(next.f)}" cy="${yOf(next.s)}" r="12" fill="none" stroke="#765BA7" stroke-width="3"/>`;
  if (place) g += `<circle cx="${xOf(place.f)}" cy="${yOf(place.s)}" r="13" fill="#765BA7"/><text x="${xOf(place.f)}" y="${yOf(place.s) + 5}" font-size="13" font-weight="800" fill="#fff" text-anchor="middle">${label}</text>`;
  return `<svg viewBox="0 0 ${left + w + 10} ${top + h + 30}" width="100%" style="max-width:${left + w + 10}px" aria-hidden="true">${g}</svg>`;
}
