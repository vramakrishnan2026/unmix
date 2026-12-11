// Running lyrics, written down by Whisper on Cloudflare Workers AI.
//
// Only the vocals layer leaves the device, and only when the person asks. It
// is mixed to 16 kHz mono (what Whisper listens at), cut into pieces of up to
// MAX_PIECE seconds at the quietest moment near each cut so no word is split,
// and pieces with no singing are skipped. Each piece goes to /api/lyrics as
// base64 WAV; the timed lines that come back are shifted to song time.

const RATE = 16000;
const MAX_PIECE = 45;      // seconds per request
const MIN_PIECE = 25;      // look for a quiet cut after this many seconds
const FRAME = 0.1;         // seconds per loudness frame

/** Mix a stereo AudioBuffer down to 16 kHz mono. */
async function toWhisperAudio(buffer) {
  const length = Math.ceil((buffer.length * RATE) / buffer.sampleRate);
  const ctx = new OfflineAudioContext(1, length, RATE);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Loudness per 0.1 s frame. */
function frameLevels(x) {
  const n = Math.floor(RATE * FRAME), out = new Float32Array(Math.ceil(x.length / n));
  for (let f = 0; f < out.length; f++) {
    let s = 0;
    const end = Math.min(x.length, (f + 1) * n);
    for (let i = f * n; i < end; i++) s += x[i] * x[i];
    out[f] = Math.sqrt(s / Math.max(1, end - f * n));
  }
  return out;
}

/**
 * Where to cut: pieces of MIN_PIECE..MAX_PIECE seconds, each ending at the
 * quietest frame in that window. Returns [{ from, to }] in frames, with a flag
 * for pieces that hold any singing at all.
 */
export function planPieces(levels) {
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const singing = Math.max(0.01, loud * 0.15);
  const minF = Math.round(MIN_PIECE / FRAME), maxF = Math.round(MAX_PIECE / FRAME);
  const pieces = [];
  for (let from = 0; from < levels.length;) {
    let to = levels.length;
    if (levels.length - from > maxF) {
      to = from + minF;
      for (let f = from + minF; f < from + maxF; f++) if (levels[f] < levels[to]) to = f;
    }
    let voiced = 0;
    for (let f = from; f < to; f++) if (levels[f] >= singing) voiced++;
    pieces.push({ from, to, voiced: voiced * FRAME >= 1 });
    from = to;
  }
  return pieces;
}

/** 16-bit mono WAV, as base64. */
function wavBase64(x) {
  const bytes = new Uint8Array(44 + x.length * 2);
  const v = new DataView(bytes.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 0x7fff, true);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// What Whisper tends to "hear" in music with no words in it.
const NOISE = /^[\s.,!?♪♫*~\-–—()[\]]*$|^\(?\[?(music|instrumental|applause|laughter|silence|singing|humming|no audio|inaudible)\]?\)?\.?$|^(thank you|thanks for watching|subtitles by.*|you)[.!]?$/i;

/** Tidy the lines: drop Whisper's usual noise and runs of one line repeated. */
export function cleanLines(lines) {
  const out = [];
  let repeat = 0;
  for (const l of lines) {
    const text = l.text.replace(/\s+/g, ' ').trim();
    if (!text || NOISE.test(text)) continue;
    const last = out[out.length - 1];
    if (last && last.text.toLowerCase() === text.toLowerCase()) {
      if (++repeat >= 3) continue;   // a chorus line twice is fine; five times is a glitch
    } else repeat = 0;
    out.push({ t: +l.start.toFixed(2), end: +l.end.toFixed(2), text });
  }
  return out;
}

/**
 * Lyrics for a split song. layers: the player's layers (uses 'vocals').
 * Returns { lines: [{ t, end, text }], language, sentSeconds }.
 */
export async function fetchLyrics(layers, { signal, onProgress = () => {} } = {}) {
  const vocals = layers.find((l) => l.name === 'vocals');
  if (!vocals) throw new Error('This song has no vocals layer.');
  const x = await toWhisperAudio(vocals.buffer);
  const levels = frameLevels(x);
  const pieces = planPieces(levels);
  const todo = pieces.filter((p) => p.voiced);
  const n = Math.round(RATE * FRAME);
  const lines = [];
  const langs = {};
  let done = 0, sentSeconds = 0, lang = null;
  onProgress(0);
  const ask = async (chunk, language) => {
    const q = language ? `?lang=${language}` : '';
    const res = await fetch(`/api/lyrics${q}`, { method: 'POST', body: wavBase64(chunk), headers: { 'content-type': 'text/plain' }, signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `The lyrics service answered HTTP ${res.status}.`);
    return data;
  };
  for (const p of todo) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const offset = p.from * FRAME;
    const chunk = x.subarray(p.from * n, Math.min(x.length, p.to * n));
    sentSeconds += chunk.length / RATE;
    let data = await ask(chunk, lang);
    // The first piece sets the song's language, so later pieces don't flip
    // between scripts (Whisper hears a Hindi film song as Hindi in one piece
    // and Urdu in the next). Hindi and Urdu are written down as Hindi.
    if (!lang && data.language) {
      lang = SAME_AS[data.language] || data.language;
      if (lang !== data.language) data = await ask(chunk, lang);
    }
    if (data.language) langs[data.language] = (langs[data.language] || 0) + 1;
    for (const l of data.lines || []) {
      const start = offset + Math.max(0, l.start), end = offset + Math.min(l.end, chunk.length / RATE);
      if (end > start) lines.push({ start, end, text: l.text });
    }
    onProgress(++done / todo.length);
  }
  const language = Object.entries(langs).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const out = await toEnglishLetters(cleanLines(lines), { signal });
  return { lines: out.lines, language, romanized: out.romanized, sentSeconds: Math.round(sentSeconds) };
}

const SAME_AS = { ur: 'hi' };

// A letter that isn't from the Latin alphabet (Devanagari, Urdu, Tamil…).
const NOT_LATIN = /[^\P{L}\p{Script=Latin}]/u;
export const needsEnglishLetters = (lines) => lines.some((l) => NOT_LATIN.test(l.text));

/**
 * Lines in another script, rewritten in English letters (not translated):
 * "चाहे तुम कुछ ना कहो" → "chahe tum kuch na kaho". Only the text goes to
 * Cloudflare's AI; if that fails, Hindi is converted here letter by letter.
 * Each changed line keeps its original as `orig`.
 */
export async function toEnglishLetters(lines, { signal } = {}) {
  const idx = lines.map((l, i) => (NOT_LATIN.test(l.text) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return { lines, romanized: 'none' };
  const out = lines.map((l) => ({ ...l }));
  let how = 'ai';
  for (let i = 0; i < idx.length; i += 60) {
    const part = idx.slice(i, i + 60);
    let got = null;
    try {
      const res = await fetch('/api/romanize', {
        method: 'POST', signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lines: part.map((k) => lines[k].text) }),
      });
      if (res.ok) got = (await res.json()).lines;
    } catch (err) {
      if (signal?.aborted) throw err;
    }
    part.forEach((k, j) => {
      const text = got?.[j] && !NOT_LATIN.test(got[j]) ? got[j] : devanagariToLatin(lines[k].text);
      if (!got?.[j] || NOT_LATIN.test(got[j])) how = 'mixed';
      out[k] = { ...out[k], text, orig: lines[k].orig ?? lines[k].text };
    });
  }
  return { lines: out, romanized: how };
}

// Fallback: Hindi (Devanagari) to English letters, the plain way people type
// it. Rough next to the AI (it can't know to drop every silent "a"), but always
// readable. Other scripts are left as they are.
const DV_CONS = { क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', क़: 'q', ख़: 'kh', ग़: 'gh', ज़: 'z', ड़: 'd', ढ़: 'rh', फ़: 'f', य़: 'y' };
const DV_VOW = { अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o' };
const DV_SIGN = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o' };
export function devanagariToLatin(text) {
  const chars = [...text.normalize('NFC')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    let c = chars[i];
    if (chars[i + 1] === '\u093C') { c += '\u093C'; i++; }   // nukta: क़, ज़, ड़…
    if (DV_CONS[c] !== undefined) {
      out += DV_CONS[c];
      const next = chars[i + 1];
      if (DV_SIGN[next] !== undefined) { out += DV_SIGN[next]; i++; }
      else if (next === '\u094D') i++;                        // virama: no vowel
      else if (next && /[\u0900-\u097F]/.test(next) && !/[\u0901-\u0903]/.test(next)) out += 'a';
      else if (/[\u0901-\u0903]/.test(next || '')) out += 'a';
      // at the end of a word the "a" is silent
    } else if (DV_VOW[c] !== undefined) out += DV_VOW[c];
    else if (c === '\u0902' || c === '\u0901') out += 'n';      // ं ँ
    else if (c === '\u0903') out += 'h';                         // ः
    else if (c === '\u0964' || c === '\u0965') out += '.';      // । ॥
    else out += c;
  }
  return out.replace(/aa\b/g, 'a').replace(/ee\b/g, 'i').replace(/oo\b/g, 'u');
}

/** An .lrc file: [mm:ss.xx] line, the format karaoke and music apps read. */
export function lrcFile(title, lines) {
  const ts = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
  return [`[ti:${title}]`, '[re:Unmix (lyrics written down by AI)]', ...lines.map((l) => `[${ts(l.t)}]${l.text}`)].join('\n') + '\n';
}
