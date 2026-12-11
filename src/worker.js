// Unmix Worker.
// Static files in ./dist are served automatically. Requests that don't match
// a static file come here. /hf/<file> passes a model file through from
// Hugging Face, because Hugging Face refuses browser (CORS) requests from
// *.workers.dev pages.

// Each allowed file and where to fetch it, in order: our own repo first,
// then (for the high-quality model) unblend's copy at a fixed revision.
const UNBLEND = 'https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd';
const OURS = 'https://huggingface.co/UnMix2026/unmix-model/resolve/main';
const RELEASE = 'https://github.com/vramakrishnan2026/unmix/releases/download/models-v1';
const FILES = {
  'htdemucs_6s_fp16.onnx': [`${OURS}/htdemucs_6s_fp16.onnx`],
  'bs_roformer_sw_fp16.onnx': [`${OURS}/bs_roformer_sw_fp16.onnx`, `${UNBLEND}/bs_roformer_sw_fp16.onnx`],
  // MVSep Mega 53 cut to six layers (see README); a GitHub release of this repo holds the file.
  'mvsep_mega6_fp16.onnx': [`${OURS}/mvsep_mega6_fp16.onnx`, `${RELEASE}/mvsep_mega6_fp16.onnx`],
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
