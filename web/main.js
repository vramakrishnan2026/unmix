import { loadSeparator, isGpuError } from './model.js';
import { decodeFile, toAudioBuffer, computePeaks, renderMixToWav } from './audio.js';
import { Player } from './player.js';

// One ink per layer, in the order they're shown.
const INKS = [
  { name: 'drums', label: 'Drums', c: '#0078BF', tint: '#E3EEF6' },
  { name: 'bass', label: 'Bass', c: '#765BA7', tint: '#ECE7F3' },
  { name: 'vocals', label: 'Vocals', c: '#FF48B0', tint: '#FBE5EF' },
  { name: 'guitar', label: 'Guitar', c: '#00A95C', tint: '#E1F2E8' },
  { name: 'piano', label: 'Piano', c: '#FF6C2F', tint: '#FCE9DF' },
  { name: 'other', label: 'Other', c: '#E8C400', tint: '#F7F1CF' },
];
const QUICK_SECONDS = 30;
const OVERVIEW_OFFSETS = [[0, 0], [3, 2], [-3, -2], [4, -3], [-2, 3], [2, 4]];

const $ = (id) => document.getElementById(id);
const views = { pick: $('viewPick'), split: $('viewSplit'), mix: $('viewMix') };
const fileInput = $('file'), quickBox = $('quick');
const splitTitle = $('splitTitle'), splitStatus = $('splitStatus'), splitBar = $('splitBar'), splitNote = $('splitNote');
const cancelBtn = $('cancel'), retryBtn = $('retry'), newSongBtn = $('newSong');
const overview = $('overview'), tNow = $('tNow'), tLoop = $('tLoop'), tEnd = $('tEnd');
const playBtn = $('play'), songName = $('songName'), summary = $('summary');
const loopBtn = $('loop'), loopLabel = $('loopLabel');
const layersEl = $('layers'), statsEl = $('stats');
const downloadBtns = [$('download'), $('downloadMobile')];

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const prettyName = (file) => file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'Your song';

function show(view) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== view;
  newSongBtn.hidden = view === 'pick';
  window.scrollTo(0, 0);
}

// ---- Splitting ----------------------------------------------------------------

let separator = null;
let forceCpu = false;
let abort = null;
let current = null; // { file, name }

// Six ink segments that fill left to right with overall progress.
splitBar.innerHTML = INKS.map((k) => `<span style="--c:${k.c}"><i></i></span>`).join('');
const barFills = [...splitBar.querySelectorAll('i')];
function setBar(fraction) {
  const f = Math.max(0, Math.min(1, fraction));
  barFills.forEach((el, i) => { el.style.width = `${Math.max(0, Math.min(1, f * INKS.length - i)) * 100}%`; });
  splitBar.setAttribute('aria-valuenow', String(Math.round(f * 100)));
}
function setStatus(text, isError = false) {
  splitStatus.textContent = text;
  splitStatus.classList.toggle('error', isError);
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  fileInput.value = ''; // picking the same file again still fires 'change'
  if (file) startSplit(file);
});
retryBtn.addEventListener('click', () => current && startSplit(current.file));
cancelBtn.addEventListener('click', () => {
  if (abort) abort.abort();
  else show(separatorReady() ? 'mix' : 'pick');
});
newSongBtn.addEventListener('click', () => { player?.pause(); abort?.abort(); show('pick'); });

const separatorReady = () => player && player.layers.length > 0 && current?.done;

async function startSplit(file) {
  current = { file, name: prettyName(file), done: false };
  player?.pause();
  show('split');
  splitTitle.textContent = `Splitting ${current.name}`;
  splitNote.hidden = true;
  retryBtn.hidden = true;
  cancelBtn.textContent = 'Cancel';
  setBar(0);
  setStatus('Reading the song…');
  abort = new AbortController();
  const { signal } = abort;

  try {
    const audio = await decodeFile(file, quickBox.checked ? QUICK_SECONDS : 0);
    const t0 = performance.now();
    let result, backend;
    try {
      ({ result, backend } = await runSeparation(audio, signal));
    } catch (err) {
      // A graphics-chip failure invalidates the separator; retry once on the CPU.
      if (signal.aborted || !isGpuError(err) || forceCpu) throw err;
      console.warn('WebGPU failed, retrying on CPU:', err);
      await dropSeparator();
      forceCpu = true;
      ({ result, backend } = await runSeparation(audio, signal));
    }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    abort = null;
    current.done = true;
    openMixer(result.stems, audio.duration);
    statsEl.textContent = `Split ${fmt(audio.duration)} of audio in ${secs} s on this device’s ${backend === 'webgpu' ? 'graphics chip' : 'CPU'}.`;
  } catch (err) {
    abort = null;
    await dropSeparator(); // a cancelled or failed run leaves the separator unusable
    if (signal.aborted) { show('pick'); return; }
    console.error(err);
    setStatus(err?.message || String(err), true);
    retryBtn.hidden = false;
    cancelBtn.textContent = 'Back';
  }
}

async function runSeparation(audio, signal) {
  if (!separator) {
    separator = await loadSeparator({
      forceCpu,
      signal,
      onStage: (stage, d) => {
        if (stage === 'download') {
          setBar(d.got / d.total);
          setStatus(`Downloading the model, one time only: ${(d.got / 1048576).toFixed(0)} of ${(d.total / 1048576).toFixed(0)} MB`);
        } else if (stage === 'prepare') {
          setBar(0);
          setStatus('Preparing the model…');
          if (d.backend !== 'webgpu') {
            splitNote.textContent = 'This device’s graphics chip can’t run the model, so Unmix is using the slower CPU mode. Keep this screen open until it finishes.';
            splitNote.hidden = false;
          }
        }
      },
    });
  }
  const sep = separator;
  setBar(0);
  setStatus('Splitting…');
  const t0 = performance.now();
  const result = await sep.separate(audio, {
    signal,
    onProgress: (p) => {
      setBar(p.fraction);
      const part = `Part ${Math.min(p.segIdx, p.totalSegs)} of ${p.totalSegs}`;
      const elapsed = (performance.now() - t0) / 1000;
      const left = p.fraction > 0.05 ? elapsed / p.fraction - elapsed : NaN;
      setStatus(Number.isFinite(left) && p.fraction < 1 ? `${part} · about ${Math.max(1, Math.round(left))} seconds left` : part);
    },
  });
  return { result, backend: sep.backend };
}

async function dropSeparator() {
  try { await separator?.unload(); } catch { /* already gone */ }
  separator = null;
}

// ---- Mixer ------------------------------------------------------------------

let player = null;
let rows = [];      // { ink, el, lane: canvas, peaks, soloBtn, liftBtn, vol, out }
let globalPeak = 1;

function openMixer(stems, duration) {
  player ??= new Player(updateMixer);
  const layers = INKS.filter((k) => stems[k.name]).map((k) => {
    const buffer = toAudioBuffer(stems[k.name]);
    return { name: k.name, buffer, lifted: false };
  });
  const peaks = Object.fromEntries(layers.map((l) => [l.name, computePeaks(l.buffer)]));
  globalPeak = Math.max(0.05, ...Object.values(peaks).map((p) => Math.max(...p)));

  buildRows(layers, peaks);
  player.load(layers);
  songName.textContent = current.name;
  tEnd.textContent = fmt(duration);
  show('mix');
  drawAll();
}

function buildRows(layers, peaks) {
  layersEl.textContent = '';
  rows = layers.map((l) => {
    const ink = INKS.find((k) => k.name === l.name);
    const el = document.createElement('div');
    el.className = 'layer';
    el.style.setProperty('--c', ink.c);
    el.style.setProperty('--tint', ink.tint);
    el.innerHTML = `
      <div class="layer-main">
        <button class="layer-name" aria-expanded="false">${ink.label}</button>
        <div class="lane scrub"><canvas></canvas><div class="loopband" hidden></div><div class="playhead"></div></div>
        <button class="pill solo" aria-pressed="false" aria-label="Solo ${ink.label}">S</button>
        <button class="pill lift" aria-pressed="false">Lift out</button>
        <label class="vol"><span class="vol-label">Volume</span><input type="range" min="0" max="150" value="100" aria-label="${ink.label} volume"><output>100%</output></label>
      </div>`;
    layersEl.append(el);
    const row = {
      ink, el, peaks: peaks[l.name],
      lane: el.querySelector('.lane'),
      canvas: el.querySelector('.lane canvas'),
      nameBtn: el.querySelector('.layer-name'),
      soloBtn: el.querySelector('.solo'),
      liftBtn: el.querySelector('.lift'),
      vol: el.querySelector('.vol input'),
      out: el.querySelector('.vol output'),
    };
    row.nameBtn.onclick = () => {
      const open = !el.classList.contains('open');
      el.classList.toggle('open', open);
      row.nameBtn.setAttribute('aria-expanded', String(open));
    };
    row.soloBtn.onclick = () => player.setSolo(player.solo === l.name ? null : l.name);
    row.liftBtn.onclick = () => player.setLifted(l.name, !player.find(l.name).lifted);
    row.vol.oninput = () => { row.out.value = `${row.vol.value}%`; player.setVolume(l.name, row.vol.value / 100); };
    attachScrub(row.lane);
    return row;
  });
}

// Waveform drawing (canvas sized to its box, sharp on high-DPI screens).
function sizeCanvas(canvas) {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return { ctx: canvas.getContext('2d'), w, h, dpr };
}

function drawBars(ctx, peaks, color, w, h, dpr, dx = 0, dy = 0) {
  const bar = 2.5 * dpr, gap = 2 * dpr, step = bar + gap;
  const n = Math.floor(w / step);
  ctx.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i / n) * peaks.length), to = Math.max(from + 1, Math.floor(((i + 1) / n) * peaks.length));
    let m = 0;
    for (let j = from; j < to; j++) if (peaks[j] > m) m = peaks[j];
    const bh = Math.max(dpr * 1.5, Math.min(1, m / globalPeak) * (h - 4 * dpr));
    ctx.fillRect(i * step + dx * dpr, (h - bh) / 2 + dy * dpr, bar, bh);
  }
}

function drawAll() {
  if (!player) return;
  // Overview: every audible layer overprinted, like inks on paper.
  if (!views.mix.hidden && overview.offsetParent) {
    const { ctx, w, h, dpr } = sizeCanvas(overview.querySelector('canvas'));
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.9;
    rows.forEach((r, i) => {
      if (player.audible(player.find(r.ink.name))) {
        drawBars(ctx, r.peaks, r.ink.c, w, h, dpr, OVERVIEW_OFFSETS[i][0], OVERVIEW_OFFSETS[i][1]);
      }
    });
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }
  for (const r of rows) {
    const { ctx, w, h, dpr } = sizeCanvas(r.canvas);
    ctx.clearRect(0, 0, w, h);
    drawBars(ctx, r.peaks, r.ink.c, w, h, dpr);
  }
}
let resizeTimer = 0;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawAll, 100); });

// Tap to jump, drag to set a loop. Works on the overview (phone) and on each lane (desktop).
function attachScrub(el) {
  let start = null;
  const timeAt = (e) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * player.duration;
  };
  el.addEventListener('pointerdown', (e) => {
    if (!player?.duration) return;
    try { el.setPointerCapture(e.pointerId); } catch { /* not a real pointer */ }
    start = { x: e.clientX, t: timeAt(e), dragging: false };
  });
  el.addEventListener('pointermove', (e) => {
    if (!start) return;
    if (!start.dragging && Math.abs(e.clientX - start.x) > 8) start.dragging = true;
    if (start.dragging) {
      const t = timeAt(e);
      dragLoop = { a: Math.min(start.t, t), b: Math.max(start.t, t) };
      updateOverlays();
    }
  });
  const end = (e) => {
    if (!start) return;
    const s = start;
    start = null;
    if (s.dragging && dragLoop && dragLoop.b - dragLoop.a >= 0.5) player.setLoop(dragLoop.a, dragLoop.b);
    else if (!s.dragging) player.seek(timeAt(e));
    dragLoop = null;
    updateOverlays();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { start = null; dragLoop = null; updateOverlays(); });
}
attachScrub(overview);
let dragLoop = null;

function updateOverlays() {
  if (!player) return;
  const d = player.duration || 1;
  const band = dragLoop || (player.looping ? player.loop : null);
  const pos = `${(player.position() / d) * 100}%`;
  for (const host of [overview, ...rows.map((r) => r.lane)]) {
    const lb = host.querySelector('.loopband');
    lb.hidden = !band;
    if (band) { lb.style.left = `${(band.a / d) * 100}%`; lb.style.width = `${((band.b - band.a) / d) * 100}%`; }
    host.querySelector('.playhead').style.left = pos;
  }
  tNow.textContent = fmt(player.position());
}

// Everything that depends on player state.
function updateMixer() {
  if (!player) return;
  playBtn.classList.toggle('is-playing', player.playing);
  playBtn.setAttribute('aria-label', player.playing ? 'Pause' : 'Play');

  const playing = player.layers.filter((l) => player.audible(l));
  const out = player.layers.filter((l) => l.lifted).map((l) => INKS.find((k) => k.name === l.name).label.toLowerCase());
  let text = `${playing.length} of ${player.layers.length} layers playing`;
  if (out.length) text += `, ${out.join(' and ')} lifted out`;
  if (player.solo) text = `Only ${INKS.find((k) => k.name === player.solo).label.toLowerCase()} playing (solo)`;
  summary.textContent = text;

  const loopText = player.loop ? `${fmt(player.loop.a)} – ${fmt(player.loop.b)}` : '';
  loopBtn.disabled = !player.loop;
  loopBtn.setAttribute('aria-pressed', String(!!player.looping));
  loopBtn.setAttribute('aria-label', player.loop ? (player.looping ? `Stop looping ${loopText}` : `Loop ${loopText}`) : 'Loop (drag across the waveform to choose a section)');
  loopLabel.textContent = player.looping ? `Looping ${loopText}` : player.loop ? `Loop ${loopText}` : 'Loop';
  tLoop.textContent = player.looping ? `Looping ${loopText}` : '';

  for (const r of rows) {
    const l = player.find(r.ink.name);
    r.el.classList.toggle('lifted', l.lifted);
    r.lane.classList.toggle('silent', !player.audible(l));
    r.liftBtn.textContent = l.lifted ? 'Put back' : 'Lift out';
    r.liftBtn.setAttribute('aria-pressed', String(l.lifted));
    r.liftBtn.setAttribute('aria-label', `${l.lifted ? 'Put back' : 'Lift out'} ${r.ink.label}`);
    r.soloBtn.setAttribute('aria-pressed', String(player.solo === l.name));
  }
  drawAll();
  updateOverlays();
  if (player.playing) tick();
}

let raf = 0;
function tick() {
  cancelAnimationFrame(raf);
  updateOverlays();
  if (player?.playing) raf = requestAnimationFrame(tick);
}

playBtn.addEventListener('click', () => player?.toggle());
loopBtn.addEventListener('click', () => player?.toggleLoop());
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || views.mix.hidden) return;
  if (e.target.closest('input, button, select, textarea, label')) return;
  e.preventDefault();
  player?.toggle();
});

// Download what you hear now (lifted-out layers left out) as a WAV file.
for (const btn of downloadBtns) {
  btn.addEventListener('click', async () => {
    if (!player) return;
    const label = btn.textContent;
    downloadBtns.forEach((b) => { b.disabled = true; });
    btn.textContent = 'Preparing…';
    try {
      const tracks = player.layers.filter((l) => player.audible(l)).map((l) => ({ buffer: l.buffer, gain: l.vol }));
      if (!tracks.length) throw new Error('Every layer is lifted out, so there is nothing to save. Put at least one back.');
      const blob = await renderMixToWav(tracks, player.layers[0].buffer.length);
      const out = player.layers.filter((l) => l.lifted).map((l) => l.name);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${current.name} – ${out.length ? `without ${out.join(' and ')}` : 'mix'}.wav`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (err) {
      statsEl.textContent = err?.message || String(err);
    } finally {
      btn.textContent = label;
      downloadBtns.forEach((b) => { b.disabled = false; });
    }
  });
}
