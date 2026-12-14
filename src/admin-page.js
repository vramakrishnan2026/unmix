// The admin stats page. Served only to the signed-in admin by src/stats.js.
// All data arrives from /admin/api/stats and is written with textContent.
export const ADMIN_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Unmix stats</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&display=swap" rel="stylesheet">
<style>
  :root { --paper: #F2F1EC; --ink: #1D1D24; --muted: #55555F; --rule: #DCDAD2; --focus: #0078BF;
    --blue: #0078BF; --purple: #765BA7; --pink: #FF48B0; --green: #00A95C; --orange: #FF6C2F; --yellow: #E8C400; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.45 Archivo, system-ui, sans-serif; }
  a, button { color: inherit; }
  :focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; padding: 18px 20px; border-bottom: 1px solid var(--rule); }
  header h1 { margin: 0; font-size: 22px; font-weight: 900; font-stretch: 112%; flex: 1 1 auto; }
  header .who { color: var(--muted); font-size: 14px; }
  .range { display: flex; gap: 6px; }
  .range button, .btn { height: 36px; padding: 0 14px; border-radius: 18px; border: 1.5px solid var(--ink); background: transparent; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
  .range button[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
  main { padding: 8px 20px 48px; max-width: 1200px; margin: 0 auto; }
  section { padding: 22px 0; border-bottom: 1px solid var(--rule); }
  h2 { margin: 0 0 4px; font-size: 19px; font-weight: 800; font-stretch: 105%; }
  .sub { margin: 0 0 16px; color: var(--muted); font-size: 14px; max-width: 46rem; }
  .figs { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 18px 24px; margin: 0; }
  .figs div { border-left: 4px solid var(--c, var(--ink)); padding-left: 10px; }
  .figs dt { font-size: 13px; color: var(--muted); }
  .figs dd { margin: 0; font-size: 28px; font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .figs dd small { font-size: 13px; font-weight: 500; color: var(--muted); display: block; }
  .meter { margin: 6px 0 18px; }
  .meter .label { display: flex; justify-content: space-between; gap: 12px; font-size: 14px; margin-bottom: 6px; }
  .meter .track { height: 14px; border-radius: 7px; background: #fff; border: 1px solid var(--rule); overflow: hidden; }
  .meter .fill { height: 100%; background: var(--green); }
  .meter.warn .fill { background: var(--orange); }
  .meter.bad .fill { background: var(--pink); }
  .grid2 { display: grid; gap: 28px; }
  @media (min-width: 820px) { .grid2 { grid-template-columns: 1fr 1fr; } }
  .bars { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .bars li { display: grid; grid-template-columns: minmax(80px, 9rem) 1fr 3.5rem; align-items: center; gap: 10px; font-size: 14px; }
  .bars .b { height: 16px; border-radius: 4px; background: var(--c, var(--blue)); min-width: 2px; }
  .bars .n { text-align: right; font-variant-numeric: tabular-nums; font-weight: 700; }
  .empty { color: var(--muted); font-size: 14px; margin: 0; }
  .chart { width: 100%; height: 200px; display: block; }
  .legend { display: flex; gap: 16px; font-size: 13px; color: var(--muted); margin-top: 6px; }
  .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th { text-align: left; font-weight: 600; color: var(--muted); border-bottom: 1px solid var(--rule); padding: 6px 8px 6px 0; }
  td { border-bottom: 1px solid var(--rule); padding: 8px 8px 8px 0; font-variant-numeric: tabular-nums; vertical-align: top; }
  td.num, th.num { text-align: right; }
  .scroll { overflow-x: auto; }
  #status { color: var(--muted); }
  .err { color: #B3005E; font-weight: 600; }
</style>
</head>
<body>
<header>
  <h1>Unmix stats</h1>
  <div class="range" role="group" aria-label="Period">
    <button data-days="1" aria-pressed="false">Today</button>
    <button data-days="7" aria-pressed="false">7 days</button>
    <button data-days="30" aria-pressed="true">30 days</button>
    <button data-days="90" aria-pressed="false">90 days</button>
  </div>
  <span class="who" id="who"></span>
  <a class="btn" href="/admin/logout">Sign out</a>
</header>
<main>
  <p id="status">Loading…</p>
  <div id="content" hidden>
    <section>
      <h2>Cloudflare free limits</h2>
      <p class="sub">Requests that reach the Worker (model downloads, Jamendo, stats). The page itself is served as static files, which don't count. The free plan stops answering for the rest of the day at 100,000 requests (it resets at 05:30 India time).</p>
      <div class="meter" id="mReq"></div>
      <div class="meter" id="mDb"></div>
      <div class="scroll"><table id="routes"><thead><tr><th>What</th><th class="num">Requests</th><th class="num">Data sent</th></tr></thead><tbody></tbody></table></div>
    </section>

    <section>
      <h2>Usage</h2>
      <p class="sub" id="usageSub"></p>
      <svg class="chart" id="chart" role="img" aria-label="Visitors and splits per day"></svg>
      <div class="legend"><span><i style="background:var(--blue)"></i>Visitors</span><span><i style="background:var(--pink)"></i>Songs split</span></div>
      <dl class="figs" id="usage" style="margin-top:22px"></dl>
    </section>

    <section class="grid2">
      <div><h2>Quality chosen</h2><p class="sub">Finished splits.</p><ul class="bars" id="bQuality"></ul></div>
      <div><h2>Graphics chip or CPU</h2><p class="sub">Where the split ran.</p><ul class="bars" id="bBackend"></ul></div>
      <div><h2>Where the songs came from</h2><p class="sub">Started splits.</p><ul class="bars" id="bSource"></ul></div>
      <div><h2>Devices</h2><p class="sub">Visitors.</p><ul class="bars" id="bDevice"></ul></div>
      <div><h2>Countries</h2><p class="sub">Visitors, from Cloudflare's network. No IP addresses are kept.</p><ul class="bars" id="bCountry"></ul></div>
      <div><h2>Cities</h2><p class="sub">Visitors, by the city Cloudflare places their connection in (often the nearest big city).</p><ul class="bars" id="bCity"></ul></div>
      <div><h2>Lifted out in downloads</h2><p class="sub">Which layers people take out of their backing tracks.</p><ul class="bars" id="bLifted"></ul></div>
    </section>

    <section>
      <h2>Split speed</h2>
      <p class="sub">Average time to split one minute of music.</p>
      <div class="scroll"><table id="timing"><thead><tr><th>Quality</th><th>Ran on</th><th class="num">Splits</th><th class="num">Per minute of music</th><th class="num">Average split</th></tr></thead><tbody></tbody></table></div>
    </section>

    <section>
      <h2>Storage on visitors' devices</h2>
      <p class="sub">Each browser reports how many songs it keeps in Your songs and how much space they take. Latest report per browser in this period.</p>
      <dl class="figs" id="storage"></dl>
      <ul class="bars" id="bStorage" style="margin-top:22px;max-width:40rem"></ul>
    </section>

    <section class="grid2">
      <div><h2>Age groups</h2><p class="sub">From the optional "About you" card, all time.</p><ul class="bars" id="bAge"></ul></div>
    </section>

    <section>
      <h2>People</h2>
      <p class="sub">Everyone who filled in "About you", most recently seen first. Names of under-18s appear only when they ticked that a parent said it's OK.</p>
      <div class="scroll"><table id="people"><thead><tr><th>Name</th><th>Age</th><th>City</th><th>Country</th><th>Device</th><th>First seen</th><th>Last seen</th></tr></thead><tbody></tbody></table></div>
    </section>

    <section>
      <h2>Recent problems</h2>
      <p class="sub">Failed splits and chord suggestions, newest first.</p>
      <div class="scroll"><table id="errors"><thead><tr><th>When</th><th>What</th><th>Device</th><th>Country</th><th>Message</th></tr></thead><tbody></tbody></table></div>
    </section>
  </div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('en-IN');
const n = (v) => nf.format(Math.round(v || 0));
const mb = (v) => (v || 0) >= 1024 ? (v / 1024).toFixed(1) + ' GB' : Math.round(v || 0) + ' MB';
const bytes = (b) => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' KB' : (b || 0) + ' B';
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const NAMES = {
  standard: 'Standard', careful: 'More careful', high: 'High quality', webgpu: 'Graphics chip', wasm: 'CPU',
  file: 'Own file', jamendo: 'Jamendo', phone: 'Phone', desktop: 'Laptop or desktop', tablet: 'Tablet',
  split_fail: 'Split failed', chords_fail: 'Chords failed', lyrics_done: 'Lyrics', lyrics_fail: 'Lyrics failed',
};
const label = (k) => (k == null || k === '' ? 'Unknown' : NAMES[k] || String(k));
const ROUTES = { 'hf:htdemucs_6s_fp16.onnx': 'Standard model download', 'hf:bs_roformer_sw_fp16.onnx': 'High-quality model download',
  'jamendo:search': 'Jamendo search', 'jamendo:audio': 'Jamendo song', 'jamendo:img': 'Jamendo cover art', event: 'Usage reports', admin: 'This stats page' };
const COLORS = ['var(--blue)', 'var(--purple)', 'var(--pink)', 'var(--green)', 'var(--orange)', 'var(--yellow)'];

function meter(host, title, used, limit, text) {
  const f = limit ? used / limit : 0;
  host.className = 'meter' + (f > 0.9 ? ' bad' : f > 0.6 ? ' warn' : '');
  host.replaceChildren(
    el('div', { className: 'label' }, el('strong', { textContent: title }), el('span', { textContent: text })),
    el('div', { className: 'track' }, el('div', { className: 'fill', style: 'width:' + Math.min(100, f * 100).toFixed(1) + '%' })));
}
function bars(host, rows, color) {
  host.replaceChildren();
  if (!rows?.length) { host.append(el('li', { className: 'empty', textContent: 'Nothing yet.' })); return; }
  const max = Math.max(...rows.map((r) => r.n));
  rows.forEach((r, i) => {
    const b = el('div', { className: 'b' });
    b.style.width = ((r.n / max) * 100).toFixed(1) + '%';
    b.style.setProperty('--c', color || COLORS[i % COLORS.length]);
    host.append(el('li', {}, el('span', { textContent: r.label ?? label(r.k) }), b, el('span', { className: 'n', textContent: n(r.n) })));
  });
}
function figs(host, items) {
  host.replaceChildren(...items.map(([t, v, s, c], i) => {
    const d = el('div', {}, el('dt', { textContent: t }), el('dd', { textContent: v }, ...(s ? [el('small', { textContent: s })] : [])));
    d.style.setProperty('--c', c || COLORS[i % COLORS.length]);
    return d;
  }));
}
function rowsInto(table, rows) {
  const tb = table.tBodies[0];
  tb.replaceChildren();
  if (!rows.length) { tb.append(el('tr', {}, el('td', { colSpan: 9, className: 'empty', textContent: 'Nothing yet.' }))); return; }
  for (const r of rows) tb.append(el('tr', {}, ...r.map((c) => el('td', typeof c === 'object' ? c : { textContent: c }))));
}

function chart(svg, days, from, daily) {
  const byDay = Object.fromEntries(daily.map((d) => [d.day, d]));
  const list = [];
  const start = new Date(from + 'T00:00:00Z');
  for (let i = 0; i < days; i++) { const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10); list.push(byDay[d] || { day: d, visitors: 0, splits: 0 }); }
  const W = svg.clientWidth || 800, H = 200, pad = 24, bottom = 22;
  const max = Math.max(1, ...list.map((d) => Math.max(d.visitors || 0, d.splits || 0)));
  const slot = (W - pad) / list.length, bw = Math.max(1, Math.min(14, slot / 2 - 1));
  const ns = 'http://www.w3.org/2000/svg';
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.replaceChildren();
  const add = (tag, a) => { const e = document.createElementNS(ns, tag); for (const k in a) e.setAttribute(k, a[k]); svg.append(e); return e; };
  for (const g of [0, 0.5, 1]) {
    const y = H - bottom - g * (H - bottom - 10);
    add('line', { x1: pad, x2: W, y1: y, y2: y, stroke: '#DCDAD2' });
    add('text', { x: 0, y: y + 4, 'font-size': 11, fill: '#55555F' }).textContent = n(max * g);
  }
  list.forEach((d, i) => {
    const x = pad + i * slot + slot / 2;
    const h1 = ((d.visitors || 0) / max) * (H - bottom - 10), h2 = ((d.splits || 0) / max) * (H - bottom - 10);
    add('rect', { x: x - bw - 1, y: H - bottom - h1, width: bw, height: h1, fill: '#0078BF', rx: 2 }).append(Object.assign(document.createElementNS(ns, 'title'), { textContent: d.day + ': ' + (d.visitors || 0) + ' visitors' }));
    add('rect', { x: x + 1, y: H - bottom - h2, width: bw, height: h2, fill: '#FF48B0', rx: 2 }).append(Object.assign(document.createElementNS(ns, 'title'), { textContent: d.day + ': ' + (d.splits || 0) + ' songs split' }));
    const every = Math.ceil(list.length / 8);
    if (i % every === 0) add('text', { x, y: H - 6, 'font-size': 11, fill: '#55555F', 'text-anchor': 'middle' }).textContent = new Date(d.day + 'T00:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  });
}

let days = 30, last = null;
async function load() {
  $('status').hidden = false;
  $('status').textContent = 'Loading…';
  let s;
  try {
    const r = await fetch('/admin/api/stats?days=' + days, { credentials: 'same-origin' });
    if (r.status === 401) { location.href = '/admin/login'; return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    s = await r.json();
  } catch (err) {
    $('status').className = 'err';
    $('status').textContent = 'Couldn’t load the stats (' + err.message + '). Reload to try again.';
    return;
  }
  $('who').textContent = 'Signed in as ' + s.login;
  if (s.setup === 'no-db') {
    $('status').textContent = 'The stats database isn’t connected yet. Add a D1 database bound as DB to the Worker, and numbers will start to appear.';
    return;
  }
  $('status').hidden = true;
  $('content').hidden = false;
  last = s;
  const t = s.totals || {};

  const req = s.requests;
  meter($('mReq'), 'Worker requests today', req.today, req.limit, n(req.today) + ' of ' + n(req.limit) + ' (' + pct(req.today, req.limit) + ')');
  const dbb = s.database.bytes;
  meter($('mDb'), 'Stats database', dbb || 0, s.database.limitBytes, dbb == null ? 'size unknown' : bytes(dbb) + ' of 5 GB');
  rowsInto($('routes'), req.routes.map((r) => [ROUTES[r.route] || r.route, { className: 'num', textContent: n(r.n) }, { className: 'num', textContent: r.bytes ? bytes(r.bytes) : '–' }]));

  const periodName = days === 1 ? 'today' : 'in the last ' + days + ' days';
  $('usageSub').textContent = 'Anonymous counts ' + periodName + '. A visitor is one browser; the same person on two devices counts twice.';
  chart($('chart'), days, s.from, s.daily);
  figs($('usage'), [
    ['Visitors', n(t.visitors), n(t.visits) + ' visits'],
    ['Songs split', n(t.splits), pct(t.splits, t.starts) + ' of started splits finished'],
    ['Music split', n((t.audioSec || 0) / 60) + ' min'],
    ['Failed or cancelled', n((t.fails || 0) + (t.cancels || 0)), n(t.fails) + ' failed, ' + n(t.cancels) + ' cancelled'],
    ['Chords suggested', n(t.chords), n(t.chordEdits) + ' chords fixed by hand'],
    ['Backing tracks downloaded', n(t.downloads), n(t.downloadsWithChords) + ' with chord markers'],
    ['Chord sheets', n(t.sheets)],
    ['Reopened from Your songs', n(t.reopened)],
    ['Jamendo searches', n(t.searches)],
    ['Voice takes recorded', n(t.recordings)],
    ['People who recorded', n(t.recorders)],
  ]);

  bars($('bQuality'), s.byQuality);
  bars($('bBackend'), s.byBackend);
  bars($('bSource'), s.bySource);
  bars($('bDevice'), s.byDevice);
  bars($('bCountry'), s.byCountry, 'var(--green)');
  bars($('bCity'), s.byCity || [], 'var(--green)');
  bars($('bLifted'), s.lifted.map((r) => ({ n: r.n, label: r.k ? r.k.split(',').join(' + ') : 'Nothing (full mix)' })), 'var(--orange)');

  rowsInto($('timing'), s.timing.map((r) => [label(r.quality), label(r.backend), { className: 'num', textContent: n(r.n) },
    { className: 'num', textContent: r.perAudioSec ? Math.round(r.perAudioSec * 60) + ' s' : '–' },
    { className: 'num', textContent: r.avgTook ? Math.round(r.avgTook) + ' s' : '–' }]));

  const st = s.storage || {};
  figs($('storage'), [
    ['Browsers reporting', n(st.browsers)],
    ['Keeping songs', n(st.withSongs), pct(st.withSongs, st.browsers) + ' of browsers'],
    ['Songs kept', n(st.songs), 'most in one browser: ' + n(st.maxSongs)],
    ['Space used in total', mb(st.mb)],
    ['Average per browser', mb(st.avgMb), 'largest: ' + mb(st.maxMb)],
    ['Protected from clean-up', n(st.persisted), 'browsers that granted lasting storage'],
  ]);
  const order = ['none', 'under 100 MB', '100–500 MB', '0.5–2 GB', 'over 2 GB'];
  bars($('bStorage'), order.map((k) => ({ label: k === 'none' ? 'No songs' : k, n: (s.storageBuckets.find((b) => b.k === k) || {}).n || 0 })).filter((r) => r.n), 'var(--purple)');

  bars($('bAge'), s.byAge || [], 'var(--green)');
  const when = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  rowsInto($('people'), (s.people || []).map((p) => [p.name || '–', p.age || '–', p.city || '–', p.country || '–', label(p.device), when(p.firstTs), when(p.ts)]));

  rowsInto($('errors'), s.errors.map((e) => [new Date(e.ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
    label(e.type) + (e.quality ? ' (' + label(e.quality) + ')' : ''), label(e.device), e.country || '–', e.reason || '–']));
}

for (const b of document.querySelectorAll('.range button')) {
  b.addEventListener('click', () => {
    days = +b.dataset.days;
    document.querySelectorAll('.range button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    load();
  });
}
let rt = 0;
window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => last && chart($('chart'), days, last.from, last.daily), 200); });
load();
</script>
</body>
</html>`;
