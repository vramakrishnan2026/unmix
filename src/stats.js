// Usage stats for the admin page.
// - The app sends small anonymous events to POST /api/event (no names, files
//   or IP addresses; only a random per-browser id and Cloudflare's country
//   and city, worked out from the connection and not stored as an address).
// - The Worker counts its own requests per day, so we can watch the free limit.
// - Everything is stored in a D1 database bound as env.DB. Without it, events
//   are dropped quietly and the admin page explains how to set it up.
// - /admin signs in with GitHub; only env.ADMIN_GITHUB gets in.

import { ADMIN_PAGE } from './admin-page.js';

export const FREE_REQUESTS_PER_DAY = 100000;
const KEEP_DAYS = 180;
const EVENT_TYPES = new Set([
  'visit', 'split_start', 'split_done', 'split_fail', 'split_cancel',
  'chords_done', 'chords_fail', 'chord_edit', 'download', 'sheet_download',
  'open_saved', 'jamendo_search', 'storage', 'lyrics_done', 'lyrics_fail',
  'record_start', 'record_done', 'download_voice', 'voice_delay', 'about', 'melody_done', 'melody_fail', 'melody_edit', 'guide_instrument',
]);

const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

// ---- Database ---------------------------------------------------------------
let ready = null;
function init(db) {
  ready ??= db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, type TEXT NOT NULL, vid TEXT, country TEXT, data TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS events_day ON events (day, type)'),
    db.prepare('CREATE TABLE IF NOT EXISTS requests (day TEXT NOT NULL, route TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, route))'),
    db.prepare('CREATE TABLE IF NOT EXISTS people (vid TEXT PRIMARY KEY, ts INTEGER NOT NULL, first_ts INTEGER NOT NULL, age TEXT, name TEXT, parent_ok INTEGER, device TEXT, country TEXT, city TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS storage (vid TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, songs INTEGER, mb REAL, usage_mb REAL, quota_mb REAL, persisted INTEGER, device TEXT, country TEXT)'),
  ]).then(() => db.prepare('ALTER TABLE events ADD COLUMN city TEXT').run().catch(() => { /* already there */ }))
    .catch((err) => { ready = null; throw err; });
  return ready;
}

/** Count one Worker request (call from ctx.waitUntil). */
export async function countRequest(env, route, bytes = 0) {
  if (!env.DB) return;
  try {
    await init(env.DB);
    await env.DB.prepare('INSERT INTO requests (day, route, n, bytes) VALUES (?1, ?2, 1, ?3) ON CONFLICT (day, route) DO UPDATE SET n = n + 1, bytes = bytes + ?3')
      .bind(day(), route, bytes).run();
  } catch (err) { console.warn('count failed', err); }
}

/** POST /api/event { type, vid, data } */
export async function recordEvent(request, env, ctx) {
  const ok = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  if (!env.DB) return ok;
  const text = await request.text();
  if (text.length > 4000) return new Response('Too large', { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return new Response('Bad JSON', { status: 400 }); }
  const list = Array.isArray(body) ? body.slice(0, 20) : [body];
  const country = request.cf?.country || null;
  const city = request.cf?.city ? String(request.cf.city).slice(0, 60) : null;
  const now = Date.now();
  ctx.waitUntil((async () => {
    await init(env.DB);
    const stmts = [];
    for (const e of list) {
      if (!e || !EVENT_TYPES.has(e.type)) continue;
      const vid = typeof e.vid === 'string' ? e.vid.slice(0, 40) : null;
      const data = clean(e.data);
      if (e.type === 'about') {
        if (!vid) continue;
        const age = /^(5-8|9-12|13-17|18-24|25-40|41-60|60\+)$/.test(data.age) ? data.age : null;
        const name = typeof data.name === 'string' ? data.name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 30) || null : null;
        stmts.push(env.DB.prepare('INSERT INTO people (vid, ts, first_ts, age, name, parent_ok, device, country, city) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (vid) DO UPDATE SET ts = ?2, age = ?3, name = ?4, parent_ok = ?5, device = ?6, country = ?7, city = ?8')
          .bind(vid, now, age, name, data.parentOk ? 1 : 0, str(data.device), country, city));
      } else if (e.type === 'storage') {
        stmts.push(env.DB.prepare('INSERT INTO storage (vid, ts, day, songs, mb, usage_mb, quota_mb, persisted, device, country) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT (vid) DO UPDATE SET ts = ?2, day = ?3, songs = ?4, mb = ?5, usage_mb = ?6, quota_mb = ?7, persisted = ?8, device = ?9, country = ?10')
          .bind(vid, now, day(now), num(data.songs), num(data.mb), num(data.usageMb), num(data.quotaMb), data.persisted ? 1 : 0, str(data.device), country));
      } else {
        stmts.push(env.DB.prepare('INSERT INTO events (ts, day, type, vid, country, data, city) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
          .bind(now, day(now), e.type, vid, country, JSON.stringify(data), city));
      }
    }
    if (stmts.length) await env.DB.batch(stmts);
  })().catch((err) => console.warn('event failed', err)));
  return ok;
}

const num = (v) => (Number.isFinite(+v) ? +v : null);
const str = (v) => (typeof v === 'string' ? v.slice(0, 40) : null);
function clean(d) {
  const out = {};
  if (!d || typeof d !== 'object') return out;
  for (const [k, v] of Object.entries(d).slice(0, 12)) {
    if (!/^[a-zA-Z]{1,20}$/.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(v * 100) / 100;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 160);
  }
  return out;
}

// ---- Admin sign-in (GitHub) ---------------------------------------------------
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(env, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(`unmix-admin:${env.GITHUB_CLIENT_SECRET}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
function cookies(request) {
  return Object.fromEntries((request.headers.get('cookie') || '').split(/;\s*/).filter(Boolean).map((c) => {
    const i = c.indexOf('=');
    return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))];
  }));
}
const cookie = (name, value, maxAge) => `${name}=${encodeURIComponent(value)}; Path=/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function sessionUser(request, env) {
  const raw = cookies(request).unmix_admin;
  if (!raw || !env.GITHUB_CLIENT_SECRET) return null;
  const [login, exp, sig] = raw.split('.');
  if (!login || !exp || Date.now() > +exp) return null;
  if (sig !== await hmac(env, `${login}.${exp}`)) return null;
  return login.toLowerCase() === String(env.ADMIN_GITHUB || '').toLowerCase() ? login : null;
}

const html = (body, status = 200, extra = {}) => new Response(body, {
  status,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'content-security-policy': "frame-ancestors 'none'", ...extra },
});
const notice = (title, text) => html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px/1.5 system-ui;max-width:34rem;margin:15vh auto;padding:0 20px;background:#F2F1EC;color:#1D1D24"><h1 style="font-size:24px">${title}</h1><p>${text}</p></body>`);

export async function admin(request, env, url) {
  const configured = env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.ADMIN_GITHUB;
  if (!configured) {
    return notice('Stats sign-in isn’t set up yet', 'Add GITHUB_CLIENT_ID, ADMIN_GITHUB and the GITHUB_CLIENT_SECRET secret to the Worker, then reload.');
  }
  const callback = `${url.origin}/admin/callback`;

  if (url.pathname === '/admin/login') {
    const state = b64url(crypto.getRandomValues(new Uint8Array(18)));
    const p = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: callback, state, allow_signup: 'false' });
    return new Response(null, { status: 302, headers: { location: `https://github.com/login/oauth/authorize?${p}`, 'set-cookie': cookie('unmix_state', state, 600) } });
  }

  if (url.pathname === '/admin/callback') {
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    if (!code || !state || state !== cookies(request).unmix_state) return notice('Sign-in didn’t finish', 'The sign-in link expired or was opened in another browser. <a href="/admin/login">Sign in again</a>.');
    const tok = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: callback }),
    }).then((r) => r.json()).catch(() => ({}));
    if (!tok.access_token) return notice('Sign-in didn’t finish', `GitHub said: ${String(tok.error_description || tok.error || 'no answer').replace(/[<>&]/g, '')}. <a href="/admin/login">Try again</a>.`);
    const user = await fetch('https://api.github.com/user', {
      headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'unmix-admin' },
    }).then((r) => r.json()).catch(() => ({}));
    const login = String(user.login || '');
    if (!login || login.toLowerCase() !== String(env.ADMIN_GITHUB).toLowerCase()) {
      return notice('Not allowed', `You’re signed in to GitHub as ${login.replace(/[<>&]/g, '') || 'unknown'}, which isn’t the admin account for Unmix.`);
    }
    const exp = Date.now() + 7 * 86400000;
    const value = `${login}.${exp}.${await hmac(env, `${login}.${exp}`)}`;
    const h = new Headers({ location: '/admin' });
    h.append('set-cookie', cookie('unmix_admin', value, 7 * 86400));
    h.append('set-cookie', cookie('unmix_state', '', 0));
    return new Response(null, { status: 302, headers: h });
  }

  if (url.pathname === '/admin/logout') {
    return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': cookie('unmix_admin', '', 0) } });
  }

  const login = await sessionUser(request, env);
  if (url.pathname === '/admin' || url.pathname === '/admin/') {
    if (!login) return new Response(null, { status: 302, headers: { location: '/admin/login' } });
    return html(ADMIN_PAGE);
  }
  if (url.pathname === '/admin/api/stats') {
    if (!login) return Response.json({ error: 'Signed out' }, { status: 401 });
    const days = Math.max(1, Math.min(180, Number(url.searchParams.get('days')) || 30));
    return Response.json(await stats(env, days, login), { headers: { 'cache-control': 'no-store' } });
  }
  return new Response('Not found', { status: 404 });
}

// ---- Numbers for the admin page ----------------------------------------------
export async function stats(env, days, login) {
  if (!env.DB) return { login, setup: 'no-db' };
  await init(env.DB);
  const db = env.DB;
  const from = day(Date.now() - (days - 1) * 86400000);
  const all = (sql, ...args) => db.prepare(sql).bind(...args).all().then((r) => r.results);
  const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const j = (k) => `json_extract(data, '$.${k}')`;

  // Tidy old rows now and then.
  if (Math.random() < 0.1) {
    const cut = day(Date.now() - KEEP_DAYS * 86400000);
    await db.batch([db.prepare('DELETE FROM events WHERE day < ?1').bind(cut), db.prepare('DELETE FROM requests WHERE day < ?1').bind(cut)]);
  }

  const [people, byAge] = await Promise.all([
    all('SELECT ts, first_ts AS firstTs, age, name, device, country, city FROM people ORDER BY ts DESC LIMIT 200'),
    all(`SELECT COALESCE(age, '?') AS k, COUNT(*) AS n FROM people GROUP BY k ORDER BY n DESC`),
  ]);
  const [daily, totals, byQuality, byBackend, bySource, byDevice, byCountry, byCity, timing, lifted, errors, reqDaily, reqRoutes, storage, storageBuckets, sizeMeta] = await Promise.all([
    all(`SELECT day,
        COUNT(DISTINCT CASE WHEN type = 'visit' THEN vid END) AS visitors,
        SUM(type = 'visit') AS visits,
        SUM(type = 'split_done') AS splits,
        SUM(type = 'split_fail') AS fails,
        SUM(type = 'download') AS downloads
      FROM events WHERE day >= ?1 GROUP BY day ORDER BY day`, from),
    one(`SELECT
        COUNT(DISTINCT CASE WHEN type = 'visit' THEN vid END) AS visitors,
        SUM(type = 'visit') AS visits,
        SUM(type = 'split_start') AS starts,
        SUM(type = 'split_done') AS splits,
        SUM(type = 'split_fail') AS fails,
        SUM(type = 'split_cancel') AS cancels,
        SUM(type = 'chords_done') AS chords,
        SUM(type = 'chords_fail') AS chordFails,
        SUM(type = 'chord_edit') AS chordEdits,
        SUM(type = 'download') AS downloads,
        SUM(type = 'download' AND ${j('chords')} = 1) AS downloadsWithChords,
        SUM(type = 'sheet_download') AS sheets,
        SUM(type = 'open_saved') AS reopened,
        SUM(type = 'jamendo_search') AS searches,
        SUM(type = 'record_done') AS recordings,
        COUNT(DISTINCT CASE WHEN type = 'record_done' THEN vid END) AS recorders,
        SUM(CASE WHEN type = 'split_done' THEN ${j('audioSec')} ELSE 0 END) AS audioSec
      FROM events WHERE day >= ?1`, from),
    all(`SELECT ${j('quality')} AS k, COUNT(*) AS n FROM events WHERE day >= ?1 AND type = 'split_done' GROUP BY k ORDER BY n DESC`, from),
    all(`SELECT ${j('backend')} AS k, COUNT(*) AS n FROM events WHERE day >= ?1 AND type = 'split_done' GROUP BY k ORDER BY n DESC`, from),
    all(`SELECT ${j('source')} AS k, COUNT(*) AS n FROM events WHERE day >= ?1 AND type = 'split_start' GROUP BY k ORDER BY n DESC`, from),
    all(`SELECT ${j('device')} AS k, COUNT(DISTINCT vid) AS n FROM events WHERE day >= ?1 AND type = 'visit' GROUP BY k ORDER BY n DESC`, from),
    all(`SELECT country AS k, COUNT(DISTINCT vid) AS n FROM events WHERE day >= ?1 AND type = 'visit' GROUP BY k ORDER BY n DESC LIMIT 20`, from),
    all(`SELECT COALESCE(city, '?') || ', ' || COALESCE(country, '?') AS k, COUNT(DISTINCT vid) AS n FROM events WHERE day >= ?1 AND type = 'visit' GROUP BY k ORDER BY n DESC LIMIT 30`, from),
    all(`SELECT ${j('quality')} AS quality, ${j('backend')} AS backend, COUNT(*) AS n,
        AVG(${j('tookSec')}) AS avgTook, AVG(${j('tookSec')} * 1.0 / NULLIF(${j('audioSec')}, 0)) AS perAudioSec
      FROM events WHERE day >= ?1 AND type = 'split_done' GROUP BY quality, backend ORDER BY n DESC`, from),
    all(`SELECT ${j('lifted')} AS k, COUNT(*) AS n FROM events WHERE day >= ?1 AND type = 'download' GROUP BY k ORDER BY n DESC LIMIT 10`, from),
    all(`SELECT ts, type, country, ${j('quality')} AS quality, ${j('reason')} AS reason, ${j('device')} AS device FROM events WHERE day >= ?1 AND type IN ('split_fail', 'chords_fail') ORDER BY ts DESC LIMIT 25`, from),
    all('SELECT day, SUM(n) AS n FROM requests WHERE day >= ?1 GROUP BY day ORDER BY day', from),
    all('SELECT route, SUM(n) AS n, SUM(bytes) AS bytes FROM requests WHERE day >= ?1 GROUP BY route ORDER BY n DESC', from),
    one(`SELECT COUNT(*) AS browsers, SUM(songs > 0) AS withSongs, SUM(songs) AS songs, SUM(mb) AS mb,
        AVG(CASE WHEN songs > 0 THEN mb END) AS avgMb, MAX(mb) AS maxMb, SUM(persisted) AS persisted,
        AVG(quota_mb) AS avgQuotaMb, MAX(songs) AS maxSongs
      FROM storage WHERE day >= ?1`, from),
    all(`SELECT CASE WHEN mb IS NULL OR mb = 0 THEN 'none' WHEN mb < 100 THEN 'under 100 MB' WHEN mb < 500 THEN '100–500 MB'
        WHEN mb < 2000 THEN '0.5–2 GB' ELSE 'over 2 GB' END AS k, COUNT(*) AS n FROM storage WHERE day >= ?1 GROUP BY k`, from),
    db.prepare('SELECT 1').run().then((r) => r.meta).catch(() => ({})),
  ]);
  const today = (await one('SELECT SUM(n) AS n FROM requests WHERE day = ?1', day()))?.n || 0;

  return {
    login, days, from, generated: Date.now(),
    daily, totals, byQuality, byBackend, bySource, byDevice, byCountry, byCity, timing, lifted, errors,
    people, byAge,
    requests: { today, limit: FREE_REQUESTS_PER_DAY, daily: reqDaily, routes: reqRoutes },
    storage, storageBuckets,
    database: { bytes: sizeMeta?.size_after ?? null, limitBytes: 5e9 },
  };
}
