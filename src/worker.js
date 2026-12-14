// Unmix Worker.
// Static files in ./dist are served automatically. Requests that don't match
// a static file come here. /hf/<file> passes a model file through from
// Hugging Face, because Hugging Face refuses browser (CORS) requests from
// *.workers.dev pages.

// Each allowed file and where to fetch it, in order: our own repo first,
// then (for the high-quality model) unblend's copy at a fixed revision.
const UNBLEND = 'https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd';
const OURS = 'https://huggingface.co/UnMix2026/unmix-model/resolve/main';
const FILES = {
  'htdemucs_6s_fp16.onnx': [`${OURS}/htdemucs_6s_fp16.onnx`],
  'bs_roformer_sw_fp16.onnx': [`${OURS}/bs_roformer_sw_fp16.onnx`, `${UNBLEND}/bs_roformer_sw_fp16.onnx`],
  // Voice pitch for "Play the tune": FCPE (CNChTu, MIT), ONNX export by Scicom.
  'fcpe.onnx': ['https://huggingface.co/Scicom-intl/fcpe-onnx/resolve/main/fcpe.onnx'],
};

// Jamendo: free Creative Commons music. Only tracks Jamendo lets apps offer
// for download, and never "No Derivatives" licences (splitting makes layers).
const JAMENDO_API = 'https://api.jamendo.com/v3.0/tracks/';
const usable = (t) => t.audiodownload_allowed && t.audiodownload && !/-nd[/-]|-nd$/.test(t.license_ccurl || '');
function licenseLabel(u = '') {
  const m = u.match(/licenses\/([a-z-]+)\/([\d.]+)/);
  return m ? `CC ${m[1].toUpperCase()} ${m[2]}` : 'Creative Commons';
}
// Cache good answers briefly; never cache errors or empty lists.
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'content-type': 'application/json',
    'cache-control': status === 200 && (data.tracks?.length ?? 1) > 0 ? 'public, max-age=300' : 'no-store',
  },
});

async function jamendo(url, env) {
  const id = env.JAMENDO_CLIENT_ID;
  if (!id) return json({ error: 'Music catalogue is not set up.' }, 503);

  if (url.pathname === '/jamendo/search') {
    const q = (url.searchParams.get('q') || '').slice(0, 80);
    const tag = (url.searchParams.get('tag') || '').replace(/[^a-z0-9]/gi, '').slice(0, 30);
    const offset = Math.max(0, Math.min(1000, Number(url.searchParams.get('offset')) || 0));
    const p = new URLSearchParams({ client_id: id, format: 'json', limit: '40', offset: String(offset), include: 'licenses', audiodlformat: 'mp32', imagesize: '100' });
    if (q) { p.set('search', q); p.set('boost', 'popularity_month'); }
    else if (tag) { p.set('tags', tag); p.set('order', 'popularity_month'); }
    else p.set('order', 'popularity_month');
    // Jamendo now and then answers "success" with no results; ask again (up to 3 tries).
    let data = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(JAMENDO_API + '?' + p);
      if (!res.ok) return json({ error: `Jamendo is not answering (HTTP ${res.status}).` }, 502);
      data = await res.json();
      if (data.headers?.status !== 'success' || (data.results || []).length > 0 || offset > 0) break;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
    if (data.headers && data.headers.status !== 'success') {
      return json({ error: `Jamendo said: ${data.headers.error_message || data.headers.status} (code ${data.headers.code})` }, 502);
    }
    const tracks = (data.results || []).filter(usable).slice(0, 20).map((t) => ({
      id: t.id, name: t.name, artist: t.artist_name, duration: t.duration,
      image: t.image ? `/jamendo/img?u=${encodeURIComponent(t.image)}` : '',
      license: licenseLabel(t.license_ccurl), licenseUrl: t.license_ccurl, page: t.shareurl,
    }));
    return json({ tracks, more: (data.results || []).length === 40 });
  }

  const audio = url.pathname.match(/^\/jamendo\/audio\/(\d+)$/);
  if (audio) {
    const p = new URLSearchParams({ client_id: id, format: 'json', id: audio[1], include: 'licenses', audiodlformat: 'mp32' });
    const meta = await (await fetch(JAMENDO_API + '?' + p)).json();
    const t = meta.results?.[0];
    if (!t || !usable(t)) return json({ error: 'This track can’t be used in Unmix.' }, 404);
    const file = await fetch(t.audiodownload);
    if (!file.ok) return json({ error: `Couldn’t get the track (HTTP ${file.status}).` }, 502);
    const headers = new Headers({ 'content-type': 'audio/mpeg', 'cache-control': 'public, max-age=86400' });
    const len = file.headers.get('content-length');
    if (len) headers.set('content-length', len);
    return new Response(file.body, { status: 200, headers });
  }

  if (url.pathname === '/jamendo/img') {
    let u;
    try { u = new URL(url.searchParams.get('u')); } catch { return new Response('Bad image', { status: 400 }); }
    if (u.protocol !== 'https:' || !/(^|\.)jamendo\.com$/.test(u.hostname)) return new Response('Not allowed', { status: 403 });
    const img = await fetch(u);
    return new Response(img.body, { status: img.status, headers: { 'content-type': img.headers.get('content-type') || 'image/jpeg', 'cache-control': 'public, max-age=604800' } });
  }

  return new Response('Not found', { status: 404 });
}

import { admin, recordEvent, countRequest } from './stats.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const res = await route(request, env, ctx, url);
    // Count Worker requests per day, to watch the free plan's daily limit.
    const p = url.pathname;
    const name = p.startsWith('/hf/') ? `hf:${p.slice(4)}`
      : p.startsWith('/jamendo/audio/') ? 'jamendo:audio'
      : p.startsWith('/jamendo/') ? `jamendo:${p.split('/')[2] || ''}`
      : p === '/api/event' ? 'event'
      : p === '/api/lyrics' ? 'lyrics'
      : p === '/api/romanize' ? 'romanize'
      : p === '/api/voice' ? 'voice'
      : p.startsWith('/admin') ? 'admin' : 'other';
    const sent = /^(hf|jamendo:audio)/.test(name) ? Number(res.headers.get('content-length')) || 0 : 0;
    ctx.waitUntil(countRequest(env, name.slice(0, 60), sent));
    return res;
  },
};

async function route(request, env, ctx, url) {
  {
    if (url.pathname === '/api/event') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return recordEvent(request, env, ctx);
    }
    if (url.pathname === '/api/lyrics') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return lyrics(request, env, url);
    }
    if (url.pathname === '/api/romanize') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return romanize(request, env, url);
    }
    if (url.pathname === '/api/voice') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
      return voiceClip(env, url);
    }
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return admin(request, env, url);

    if (url.pathname.startsWith('/jamendo/')) {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      return jamendo(url, env);
    }

    if (url.pathname.startsWith('/hf/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      const sources = FILES[url.pathname.slice('/hf/'.length)];
      if (!sources) return new Response('Not found', { status: 404 });

      let upstream = null;
      for (const src of sources) {
        upstream = await fetch(src, { method: request.method });
        if (upstream.ok) break;
      }
      if (!upstream.ok) {
        return new Response(`Model fetch failed: HTTP ${upstream.status}`, { status: 502 });
      }

      const headers = new Headers();
      headers.set('content-type', 'application/octet-stream');
      const len = upstream.headers.get('content-length');
      if (len) headers.set('content-length', len);
      headers.set('cache-control', 'public, max-age=604800');
      return new Response(upstream.body, { status: 200, headers });
    }

    return env.ASSETS.fetch(request);
  }
}

// Lyrics: the page sends one piece of the vocals layer (16 kHz mono WAV, at
// most about a minute) as base64 text, and Whisper on Workers AI writes down
// what's sung, in the language it's sung in. The body is passed to the model
// as it arrives, without decoding, to keep the Worker's own CPU time tiny.
// Nothing is stored: the audio and the words only pass through.
const LYRICS_MODEL = '@cf/openai/whisper-large-v3-turbo';
const LYRICS_MAX_B64 = 3_000_000; // ~70 s of 16 kHz 16-bit mono
async function lyrics(request, env, url) {
  if (!env.AI) return json({ error: 'Lyrics aren’t switched on for this site.' }, 503);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'Forbidden' }, 403);
  const len = Number(request.headers.get('content-length')) || 0;
  if (len > LYRICS_MAX_B64) return json({ error: 'That piece of audio is too long.' }, 413);
  const audio = await request.text();
  if (!audio || audio.length > LYRICS_MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(audio.slice(0, 64))) {
    return json({ error: 'Send the audio as base64 text.' }, 400);
  }
  // ?lang=hi keeps every piece of one song in one language (and one script).
  const lang = /^[a-z]{2,3}$/.test(url.searchParams.get('lang') || '') ? url.searchParams.get('lang') : undefined;
  let out;
  try {
    out = await env.AI.run(LYRICS_MODEL, {
      audio,
      task: 'transcribe',
      ...(lang ? { language: lang } : {}),
      vad_filter: true,                  // skip stretches with no singing
      condition_on_previous_text: false, // stops one misheard line repeating
      hallucination_silence_threshold: 2,
    });
  } catch (err) {
    return json({ error: `The lyrics AI failed: ${String(err?.message || err).slice(0, 200)}` }, 502);
  }
  return json({ language: out?.transcription_info?.language ?? null, lines: whisperLines(out) });
}

/** Whisper's answer → [{ start, end, text }], from its segments or, failing that, its WebVTT. */
export function whisperLines(out) {
  const lines = [];
  for (const s of Array.isArray(out?.segments) ? out.segments : []) {
    const text = String(s?.text ?? '').trim();
    if (text && Number.isFinite(s.start) && Number.isFinite(s.end)) lines.push({ start: s.start, end: s.end, text });
  }
  if (lines.length || typeof out?.vtt !== 'string') return lines;
  const t = (x) => x.split(':').reduce((a, b) => a * 60 + Number(b), 0);
  for (const cue of out.vtt.split(/\n\s*\n/)) {
    const m = /((?:\d+:)?\d+:\d+\.\d+)\s*-->\s*((?:\d+:)?\d+:\d+\.\d+)[^\n]*\n([\s\S]+)/.exec(cue);
    if (m) {
      const text = m[3].replace(/\s+/g, ' ').trim();
      if (text) lines.push({ start: t(m[1]), end: t(m[2]), text });
    }
  }
  return lines;
}

// Lyrics in English letters: lines written in another script (Hindi in
// Devanagari, Urdu, Tamil…) are rewritten the way people type them in chats,
// e.g. "pehla nasha pehla khumaar". Only text is sent, never audio, and
// nothing is stored. Words are not translated.
const ROMANIZE_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const ROMANIZE_SYSTEM = [
  'You transliterate song lyrics into the Latin alphabet, the way Indian listeners type lyrics in chats and on YouTube',
  '(for example "पहला नशा पहला खुमार" becomes "pehla nasha pehla khumaar", "دل بے قرار" becomes "dil beqaraar").',
  'Never translate: keep every word, only change the letters. Lines already in Latin letters stay as they are.',
  'Use simple spelling without accents or diacritics. Reply with only a JSON array of strings: exactly one string per',
  'input line, in the same order.',
].join(' ');
async function romanize(request, env, url) {
  if (!env.AI) return json({ error: 'Lyrics aren’t switched on for this site.' }, 503);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'Forbidden' }, 403);
  const body = await request.json().catch(() => null);
  const lines = body?.lines;
  if (!Array.isArray(lines) || !lines.length || lines.length > 80 || lines.some((l) => typeof l !== 'string' || l.length > 400)) {
    return json({ error: 'Send up to 80 lines of text.' }, 400);
  }
  let out;
  try {
    out = await env.AI.run(ROMANIZE_MODEL, {
      messages: [{ role: 'system', content: ROMANIZE_SYSTEM }, { role: 'user', content: JSON.stringify(lines) }],
      max_tokens: 4096,
      temperature: 0,
    });
  } catch (err) {
    return json({ error: `The lyrics AI failed: ${String(err?.message || err).slice(0, 200)}` }, 502);
  }
  const result = parseLines(out?.response, lines.length);
  if (!result) return json({ error: 'The lyrics AI gave an answer that didn’t fit the lines.' }, 502);
  return json({ lines: result });
}

/** The model's answer → exactly n strings, or null. */
export function parseLines(response, n) {
  let arr = Array.isArray(response) ? response : null;
  if (!arr && typeof response === 'string') {
    const m = response.match(/\[[\s\S]*\]/);
    try { arr = m ? JSON.parse(m[0]) : null; } catch { arr = null; }
  }
  if (!Array.isArray(arr) || arr.length !== n || arr.some((x) => typeof x !== 'string')) return null;
  return arr.map((x) => x.replace(/\s+/g, ' ').trim());
}

// Spoken help for the Record panel (the Listen buttons). Fixed text only: the
// page names a clip, never sends its own words. Made by Deepgram Aura-2 on
// Workers AI in one natural female voice, so it sounds the same on every
// device. Browsers keep the clip for a year (the page asks for ?v=N, so a
// wording change just bumps N). Nothing about the person is sent or kept.
const VOICE_MODEL = '@cf/deepgram/aura-2-en';
const VOICE_SPEAKER = 'thalia';
const VOICE_CLIPS = {
  modes: 'There are three ways to record. From playhead starts recording from wherever the song is right now, and keeps going until you press Stop. It’s good for a quick run-through, or a whole song in one go. Punch in is for fixing one bit. Drag across a section, like a line you fluffed. It plays a few seconds before it, so you hear the lead-in, records only inside your section, then blends the new take in smoothly. Loop takes plays your section over and over, and records a new take each time round. Pick the best one afterwards.',
  timing: 'Timing. What you record reaches the app a little after the music, because the mic and the device need a moment to handle sound. This number moves your part earlier, so it sits on the beat. Press Measure delay once on each device, with the speakers on. If it still sounds late or early, nudge it by ten milliseconds, or type a number. Bluetooth headphones usually need a hundred and fifty milliseconds or more.',
};

async function voiceClip(env, url) {
  const text = VOICE_CLIPS[url.searchParams.get('clip')];
  if (!text) return new Response('Not found', { status: 404 });
  if (!env.AI) return new Response('Voice isn’t switched on for this site.', { status: 503 });
  try {
    const audio = await env.AI.run(VOICE_MODEL, { text, speaker: VOICE_SPEAKER, encoding: 'mp3' });
    return new Response(audio, {
      headers: { 'content-type': 'audio/mpeg', 'cache-control': 'public, max-age=31536000, immutable' },
    });
  } catch (err) {
    return new Response(`Voice failed: ${err?.message || err}`, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
