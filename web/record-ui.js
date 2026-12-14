// The Record panel: mic, recording modes, takes, voice timing and downloads.
// Everything here runs on this device. The only thing fetched is the spoken
// explanation behind the Listen buttons (a fixed audio clip).

import { Mic, micSupported, listMics, click, measureDelay } from './recorder.js';
import { loadTakes, addTake, useTake, deleteTake, deleteSongTakes, composeVoice, takeAt, takeLength, takeEnd } from './takes.js';
import { computePeaks, renderMixToWav, SAMPLE_RATE } from './audio.js';
import { buildFx, FX_DEFAULTS, fxIsFlat } from './fx.js';
import { track } from './telemetry.js';

const VOICE = 'voice';
const $ = (id) => document.getElementById(id);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const DELAY_KEY = 'unmix-voice-delay-ms';

let app = null;          // { getPlayer, getSong, drawAll, setVoiceRow, downloadMix, saveBlob, statsEl }
let mic = null;
let takes = [];
let songId = null;
let rec = null;          // the recording in progress
let delayMs = null;      // voice timing (ms); null until known
let delayChosen = false; // set by the person (typed, nudged or measured)

const el = {};

export function recBusy() { return !!rec; }

export function setupRecording(deps) {
  app = deps;
  for (const id of ['rec', 'recNoMic', 'recMicBlock', 'recMicOn', 'recMic', 'recMeterRow', 'recMeter', 'recDb',
    'recModeInfo', 'recModeNote', 'recModeHint', 'recClick', 'recBtn', 'recBtnLabel', 'recCount', 'recStatus',
    'recTakesBlock', 'recTakesTitle', 'recTakes', 'recTimeInfo', 'recTimeNote', 'recDelay', 'recDelayDown',
    'recDelayUp', 'recMeasure', 'recDownloads', 'recMixDl', 'recVoiceDl', 'recFxBlock']) el[id] = $(id);

  if (!micSupported()) {
    el.recNoMic.hidden = false;
    for (const id of ['recMicBlock', 'recBtn', 'recMeasure']) el[id].disabled = true;
    el.recMicOn.disabled = true;
  }

  try {
    const saved = localStorage.getItem(DELAY_KEY);
    if (saved !== null && saved !== '') { delayMs = Math.max(0, Math.min(1000, Number(saved) || 0)); delayChosen = true; }
  } catch { /* storage off */ }

  el.recMicOn.addEventListener('click', () => (mic?.open ? turnOffMic() : turnOnMic()));
  // Don't keep the mic open while nobody is looking at Unmix.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && !rec) turnOffMic(); });
  el.recMic.addEventListener('change', () => turnOnMic(el.recMic.value));
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (mic?.open) fillMicList(); });

  setupInfo(el.recModeInfo, el.recModeNote);
  setupInfo(el.recTimeInfo, el.recTimeNote);
  document.querySelectorAll('.info-listen').forEach((b) => b.addEventListener('click', () => listen(b)));

  document.querySelectorAll('input[name="recMode"]').forEach((r) => r.addEventListener('change', showHint));
  el.recBtn.addEventListener('click', () => (rec ? stopRecording() : startRecording()));
  // The Record button in the bottom play bar does the same, and follows its state.
  const dockRec = $('dockRec');
  if (dockRec) {
    dockRec.addEventListener('click', () => (rec ? stopRecording() : startRecording()));
    const mirror = () => {
      const on = el.recBtn.classList.contains('is-recording');
      dockRec.classList.toggle('is-recording', on);
      $('dockRecLabel').textContent = on ? 'Stop' : 'Record';
      dockRec.setAttribute('aria-label', on ? 'Stop recording' : 'Record');
      dockRec.disabled = el.recBtn.disabled;
    };
    new MutationObserver(mirror).observe(el.recBtn, { attributes: true });
    mirror();
  }

  el.recDelayDown.addEventListener('click', () => setDelay((delayMs ?? 0) - 10));
  el.recDelayUp.addEventListener('click', () => setDelay((delayMs ?? 0) + 10));
  el.recDelay.addEventListener('change', () => setDelay(Number(el.recDelay.value)));
  el.recMeasure.addEventListener('click', measure);

  document.querySelectorAll('input[name="recFx"]').forEach((r) => r.addEventListener('change', () => { readFx(); saveFx(); applyFx(); }));
  document.querySelectorAll('input[data-fx]').forEach((r) => r.addEventListener('input', () => { readFx(); saveFx(); applyFx(); }));
  $('recFxReset').addEventListener('click', () => { fx = { ...FX_DEFAULTS }; showFx(); saveFx(); applyFx(); });
  el.recMixDl.addEventListener('click', () => app.downloadMix(el.recMixDl));
  el.recVoiceDl.addEventListener('click', downloadVoice);

  if (delayMs === null) estimateDelay();
  showDelay();
  showHint();
}

// ---- Info notes and the Listen clips -----------------------------------------

function setupInfo(btn, note) {
  btn.addEventListener('click', () => {
    const open = note.hidden;
    note.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (!open) stopListening();
  });
}

let voiceClip = null, listening = null;
function stopListening() {
  if (voiceClip) { voiceClip.pause(); voiceClip = null; }
  try { speechSynthesis.cancel(); } catch { /* none */ }
  if (listening) { listening.querySelector('span').textContent = 'Listen'; listening = null; }
}

function listen(btn) {
  if (listening === btn) { stopListening(); return; }
  stopListening();
  listening = btn;
  btn.querySelector('span').textContent = 'Stop';
  const done = () => { if (listening === btn) stopListening(); };
  // A recorded voice (the same on every device), made by Cloudflare's text-to-speech.
  // If it can't be fetched, the device's own voice reads the note instead.
  const audio = new Audio(`/api/voice?clip=${btn.dataset.clip}&v=2`);
  voiceClip = audio;
  audio.onended = done;
  audio.play().catch(() => {
    if (voiceClip !== audio) return;
    voiceClip = null;
    try {
      const text = btn.closest('.info-note').innerText.replace(/^\s*(Listen|Stop)\s*/, '');
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.95;
      u.onend = done;
      speechSynthesis.speak(u);
    } catch { done(); }
  });
}

// ---- Microphone ----------------------------------------------------------------

async function turnOnMic(deviceId) {
  const player = app.getPlayer();
  if (!player) return false;
  mic ??= new Mic(player.ctx);
  mic.onLevel = showLevel;
  el.recMicOn.disabled = true;
  try {
    await mic.start(deviceId ?? mic.deviceId);
    showMicState();
    await fillMicList();
    if (!delayChosen) estimateDelay();
    status('');
    return true;
  } catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    status(denied
      ? 'The mic is blocked for this site. Allow the microphone in the browser’s site settings (the icon next to the address), then try again.'
      : err?.name === 'NotFoundError' ? 'No microphone was found. Plug one in or pair a headset, then try again.'
        : `The mic couldn’t start: ${err?.message || err}`);
    showMicState();
    return false;
  } finally {
    el.recMicOn.disabled = false;
  }
}

function turnOffMic() {
  if (!mic?.open || rec) return;
  mic.stop();
  showMicState();
  status('');
}

function showMicState() {
  const on = !!mic?.open;
  el.recMicOn.textContent = on ? 'Turn off the mic' : 'Turn on the mic';
  el.recMicOn.setAttribute('aria-pressed', String(on));
  el.recMic.hidden = !on;
  el.recMeterRow.hidden = !on;
  if (!on) showLevel(0);
}

async function fillMicList() {
  const mics = await listMics();
  el.recMic.textContent = '';
  for (const m of mics) el.recMic.append(new Option(m.label, m.id, false, m.id === mic.deviceId));
  if (![...el.recMic.options].some((o) => o.selected) && el.recMic.options.length) el.recMic.options[0].selected = true;
}

let levelRaf = 0;
function showLevel(level) {
  if (levelRaf) return;
  levelRaf = requestAnimationFrame(() => {
    levelRaf = 0;
    const db = level > 0.0001 ? 20 * Math.log10(level) : -Infinity;
    const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    el.recMeter.firstElementChild.style.width = `${pct}%`;
    el.recMeter.classList.toggle('hot', db > -9 && db <= -2);
    el.recMeter.classList.toggle('clip', db > -2);
    el.recMeter.setAttribute('aria-valuenow', String(Math.round(pct)));
    el.recDb.textContent = Number.isFinite(db) ? `${Math.round(db)} dB` : '–';
  });
}

// ---- Voice timing --------------------------------------------------------------

function estimateDelay() {
  const ctx = app?.getPlayer()?.ctx;
  const s = (ctx?.outputLatency || 0) + (ctx?.baseLatency || 0) + (mic?.inputLatency() || 0.01);
  delayMs = Math.round(Math.min(400, s * 1000));
  showDelay();
}

function showDelay() { el.recDelay.value = delayMs ?? ''; }

let rebuildTimer = 0;
function setDelay(ms) {
  if (!Number.isFinite(ms)) { showDelay(); return; }
  delayMs = Math.max(0, Math.min(1000, Math.round(ms)));
  delayChosen = true;
  try { localStorage.setItem(DELAY_KEY, String(delayMs)); } catch { /* storage off */ }
  showDelay();
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(rebuildVoice, 250);
}

async function measure() {
  if (rec) return;
  const player = app.getPlayer();
  if (!player) return;
  if (!mic?.open && !(await turnOnMic())) return;
  player.pause();
  el.recMeasure.disabled = true;
  el.recBtn.disabled = true;
  status('Listening for clicks… Take your headphones off and keep quiet for 3 seconds.');
  try {
    const d = await measureDelay(mic);
    if (d === null) status('The clicks weren’t heard clearly. Turn the speakers up, take headphones off and try again, or set the number by ear.');
    else { setDelay(d * 1000); status(`Measured ${delayMs} ms on this device.`); track('voice_delay', { ms: delayMs }); }
  } catch (err) {
    status(`Measuring didn’t work: ${err?.message || err}`);
  } finally {
    el.recMeasure.disabled = false;
    el.recBtn.disabled = false;
  }
}

// ---- Recording -----------------------------------------------------------------

const mode = () => document.querySelector('input[name="recMode"]:checked')?.value || 'play';
const leadIn = () => Number(document.querySelector('input[name="recLead"]:checked')?.value || 3);

function showHint() {
  const player = app?.getPlayer();
  const loop = player?.loop;
  const span = loop ? `${fmt(loop.a)} – ${fmt(loop.b)}` : '';
  el.recModeHint.textContent = {
    play: 'Records from where the song is now until you press Stop.',
    punch: loop ? `Records only ${span}, after a lead-in, then stops by itself.` : 'Drag across the waveform first to pick the section to fix.',
    loop: loop ? `Plays ${span} over and over. Each time round is a new take. Press Stop when you have a good one.` : 'Drag across the waveform first to pick the section to loop.',
  }[mode()];
  el.recBtnLabel.textContent = rec ? 'Stop' : 'Record';
}

async function startRecording() {
  const player = app.getPlayer();
  const song = app.getSong();
  if (!player || !song || rec) return;
  const m = mode();
  if (m !== 'play' && !player.loop) { status('First drag across the waveform to pick a section.'); showHint(); return; }
  if (!mic?.open && !(await turnOnMic())) return;
  stopListening();
  player.pause();

  const lead = leadIn();
  const pos = player.position();
  const a = m === 'play' ? pos : player.loop.a;
  const b = m === 'play' ? player.duration : player.loop.b;
  const from = Math.max(0, a - lead);
  const wasLoopOn = player.loopOn;
  player.loopOn = m === 'loop';

  rec = { mode: m, a, b, from, wasLoopOn, songId: song.id, delay: (delayMs ?? 0) / 1000, timer: 0, raf: 0 };
  mic.beginCapture();
  player.offset = from;
  const when = player.play({ leadIn: true });
  rec.when = when;
  const startAt = when + (a - from); // context time the recorded part begins

  if (el.recClick.checked) {
    for (let k = Math.min(4, Math.floor(a - from + 1e-6)); k >= 1; k--) click(player.ctx, startAt - k, k === 1);
  }
  if (m === 'punch') rec.timer = setTimeout(stopRecording, (startAt + (b - a) + rec.delay + 0.35 - player.ctx.currentTime) * 1000);

  el.recBtn.classList.add('is-recording');
  el.recMicOn.disabled = true;
  showHint();
  status(m === 'loop' ? 'Recording. Each time round is a new take.' : 'Recording…');
  const countdown = () => {
    if (!rec) return;
    if (!player.playing) { stopRecording(); return; } // the song reached its end
    const left = startAt - player.ctx.currentTime;
    el.recCount.textContent = left > 0 ? String(Math.ceil(left)) : '';
    if (m === 'loop' && left <= 0) {
      const pass = Math.floor((player.ctx.currentTime - startAt) / (b - a)) + 1;
      el.recCount.textContent = '';
      el.recStatus.textContent = `Recording take ${takes.reduce((n, t) => Math.max(n, t.n), 0) + pass}. Press Stop when you have a good one.`;
    }
    rec.raf = requestAnimationFrame(countdown);
  };
  countdown();
  track('record_start', { mode: m, lead });
}

/** Stop recording (if recording) and keep what was recorded. */
export async function stopRecording() {
  if (!rec) return;
  const r = rec;
  rec = null;
  clearTimeout(r.timer);
  cancelAnimationFrame(r.raf);
  el.recCount.textContent = '';
  el.recBtn.classList.remove('is-recording');
  el.recMicOn.disabled = false;
  const player = app.getPlayer();
  const captured = mic?.endCapture();
  player?.pause();
  if (player) { player.loopOn = r.wasLoopOn; player.restart(r.a); }
  showHint();
  if (!captured || !player) { status('Nothing was recorded.'); return; }

  const sr = player.ctx.sampleRate;
  const idx = (t) => Math.round(t * sr) - captured.frame; // context time → index in the recording
  const startAt = r.when + (r.a - r.from);
  const pieces = [];
  if (r.mode === 'play') {
    const i0 = Math.max(0, idx(startAt + r.delay));
    const i1 = Math.min(captured.data.length, i0 + Math.round((r.b - r.a) * sr));
    if (i1 - i0 > sr * 0.5) pieces.push({ start: r.a + r.delay, data: captured.data.subarray(i0, i1) });
  } else {
    const len = r.b - r.a;
    for (let k = 0; ; k++) {
      const i0 = idx(startAt + k * len + r.delay);
      const i1 = i0 + Math.round(len * sr);
      if (i0 < 0 || i1 > captured.data.length) break; // a pass that wasn't finished isn't kept
      pieces.push({ start: r.a + r.delay, data: captured.data.subarray(i0, i1) });
      if (r.mode === 'punch') break;
    }
  }
  if (!pieces.length) {
    status(r.mode === 'play' ? 'That was too short to keep.' : 'Stopped before the end of the section, so nothing was kept. Let it reach the end of the section.');
    return;
  }
  try {
    const added = [];
    for (const p of pieces) {
      const t = await addTake(r.songId, p.start, sr, p.data, takes);
      takes.push(t);
      added.push(t);
    }
    if (r.songId !== songId) return; // the song changed meanwhile
    status(added.length === 1 ? `Saved take ${added[0].n}.` : `Saved takes ${added[0].n}–${added[added.length - 1].n}. The last one is in use.`);
    track('record_done', { mode: r.mode, takes: added.length });
  } catch (err) {
    status(`The take couldn’t be saved on this device (it may be out of space): ${err?.message || err}`);
  }
  rebuildVoice();
}

// ---- Takes and the voice layer ---------------------------------------------------

export async function songOpened(id) {
  songId = id;
  turnOffMic();
  takes = [];
  try { takes = await loadTakes(id); } catch (err) { console.warn('Could not read takes:', err); }
  if (songId !== id) return;
  status('');
  loadFx(id);
  rebuildVoice();
}

// ---- Effects --------------------------------------------------------------------

let fx = { ...FX_DEFAULTS };
const fxKey = (id) => `unmix-fx-${id}`;
function loadFx(id) {
  fx = { ...FX_DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(fxKey(id)) || 'null');
    if (saved) fx = { ...fx, ...saved };
    else {
      // Songs that only had reverb (before the other effects existed).
      const old = JSON.parse(localStorage.getItem(`unmix-reverb-${id}`) || 'null');
      if (old) fx = { ...fx, reverb: old.preset || '', reverbAmount: old.amount ?? 35 };
    }
  } catch { /* storage off */ }
  showFx();
}
function showFx() {
  (document.querySelector(`input[name="recFx"][value="${fx.reverb}"]`) || document.querySelector('input[name="recFx"][value=""]')).checked = true;
  for (const input of document.querySelectorAll('input[data-fx]')) input.value = String(fx[input.dataset.fx]);
  showFxValues();
}
function showFxValues() {
  for (const out of document.querySelectorAll('output[data-fx-out]')) {
    const v = fx[out.dataset.fxOut];
    out.value = out.dataset.unit === '%' ? `${v}%` : `${v > 0 ? '+' : ''}${v} dB`;
  }
  const amount = document.querySelector('input[data-fx="reverbAmount"]');
  amount.disabled = !fx.reverb;
  amount.closest('.fx-row').classList.toggle('off', !fx.reverb);
}
function readFx() {
  fx.reverb = document.querySelector('input[name="recFx"]:checked')?.value || '';
  for (const input of document.querySelectorAll('input[data-fx]')) fx[input.dataset.fx] = Number(input.value);
  showFxValues();
}
function saveFx() {
  if (!songId) return;
  try { localStorage.setItem(fxKey(songId), JSON.stringify(fx)); } catch { /* storage off */ }
}
function applyFx() {
  const player = app?.getPlayer();
  if (player?.find(VOICE)) player.setFx(VOICE, fxIsFlat(fx) ? null : fx, buildFx);
}

export function songDeleted(id) {
  try { localStorage.removeItem(fxKey(id)); localStorage.removeItem(`unmix-reverb-${id}`); } catch { /* storage off */ } deleteSongTakes(id).catch(() => {}); }

function rebuildVoice() {
  const player = app.getPlayer();
  if (!player || !player.layers.length) return;
  if (!takes.length) {
    if (player.find(VOICE)) player.removeLayer(VOICE);
    app.setVoiceRow(null);
  } else {
    const length = player.layers[0].buffer.length;
    const data = composeVoice(takes, length, SAMPLE_RATE, -(delayMs ?? 0) / 1000);
    const buffer = new AudioBuffer({ numberOfChannels: 1, length, sampleRate: SAMPLE_RATE });
    buffer.copyToChannel(data, 0);
    player.setLayer(VOICE, buffer);
    app.setVoiceRow(computePeaks(buffer));
    applyFx();
  }
  el.recFxBlock.hidden = !takes.length;
  renderTakes();
}

/** Called whenever the mixer changes (e.g. a new loop): keep the panel in step. */
export function voiceRowInfo() {
  if (!el.rec) return;
  showHint();
  renderTakes();
}

let shownKey = '', confirmDel = null, preview = null;
function renderTakes() {
  const player = app?.getPlayer();
  el.recDownloads.hidden = !takes.length;
  el.recTakesBlock.hidden = !takes.length;
  if (!takes.length) { el.recTakes.textContent = ''; shownKey = ''; return; }
  const loop = player?.loop;
  const list = loop ? takes.filter((t) => takeEnd(t) > loop.a && t.start < loop.b) : takes;
  const key = JSON.stringify([loop?.a, loop?.b, takes.map((t) => [t.id, t.rank]), confirmDel, preview?.id]);
  if (key === shownKey) return;
  shownKey = key;
  el.recTakesTitle.textContent = loop ? `Takes for ${fmt(loop.a)} – ${fmt(loop.b)}` : 'All takes';
  el.recTakes.textContent = '';
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'fine';
    li.textContent = 'No takes in this section yet.';
    el.recTakes.append(li);
    return;
  }
  for (const t of [...list].reverse()) {
    const mid = t.start + takeLength(t) / 2;
    const inUse = takeAt(takes, mid) === t;
    const li = document.createElement('li');
    li.className = `rec-take${inUse ? ' in-use' : ''}`;
    const playing = preview?.id === t.id;
    li.innerHTML = `
      <button class="rec-take-play">${playing
        ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" fill="currentColor"/></svg>'
        : '<svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><path d="M1 1l8 5-8 5z" fill="currentColor"/></svg>'}</button>
      <span class="rec-take-name"><b></b><small></small></span>
      <button class="rec-take-use"></button>
      <button class="rec-take-del"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10"/></svg></button>`;
    const shown = Math.max(0, t.start - (delayMs ?? 0) / 1000);
    li.querySelector('b').textContent = `Take ${t.n}`;
    li.querySelector('small').textContent = `${Math.round(takeLength(t))} s from ${fmt(shown)} · ${new Date(t.created).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
    const play = li.querySelector('.rec-take-play');
    play.setAttribute('aria-label', `${playing ? 'Stop' : 'Play'} take ${t.n} on its own`);
    play.onclick = () => previewTake(t);
    const use = li.querySelector('.rec-take-use');
    use.textContent = inUse ? 'In use' : 'Use this';
    use.disabled = inUse;
    use.setAttribute('aria-label', inUse ? `Take ${t.n} is in use` : `Use take ${t.n}`);
    use.onclick = async () => { await useTake(t, takes); rebuildVoice(); };
    const del = li.querySelector('.rec-take-del');
    if (confirmDel === t.id) {
      del.innerHTML = '<span style="font-size:13px;font-weight:700;color:#B3261E">Delete?</span>';
      del.style.width = 'auto';
    }
    del.setAttribute('aria-label', confirmDel === t.id ? `Tap again to delete take ${t.n}` : `Delete take ${t.n}`);
    del.onclick = async () => {
      if (confirmDel !== t.id) {
        confirmDel = t.id;
        renderTakes();
        setTimeout(() => { if (confirmDel === t.id) { confirmDel = null; renderTakes(); } }, 3000);
        return;
      }
      confirmDel = null;
      if (preview?.id === t.id) previewTake(t);
      await deleteTake(t.id);
      takes = takes.filter((x) => x.id !== t.id);
      rebuildVoice();
    };
    el.recTakes.append(li);
  }
}

function previewTake(t) {
  const player = app.getPlayer();
  if (preview) { try { preview.src.stop(); } catch { /* done */ } const same = preview.id === t.id; preview = null; renderTakes(); if (same) return; }
  player.pause();
  const buf = new AudioBuffer({ numberOfChannels: 1, length: t.data.length, sampleRate: t.sampleRate });
  const f = buf.getChannelData(0);
  for (let i = 0; i < f.length; i++) f[i] = t.data[i] / 32768;
  const src = player.ctx.createBufferSource();
  src.buffer = buf;
  src.connect(player.ctx.destination);
  src.onended = () => { if (preview?.src === src) { preview = null; renderTakes(); } };
  src.start();
  preview = { id: t.id, src };
  renderTakes();
}

async function downloadVoice() {
  const player = app.getPlayer();
  const voice = player?.find(VOICE);
  const song = app.getSong();
  if (!voice) return;
  const label = el.recVoiceDl.textContent;
  el.recVoiceDl.disabled = true;
  el.recVoiceDl.textContent = 'Preparing…';
  try {
    const blob = await renderMixToWav([{ buffer: voice.buffer, gain: voice.vol, fx: voice.fx }], voice.buffer.length);
    app.saveBlob(blob, `${song.name} – my part.wav`);
    track('download_voice', {});
  } catch (err) {
    status(err?.message || String(err));
  } finally {
    el.recVoiceDl.textContent = label;
    el.recVoiceDl.disabled = false;
  }
}

function status(text) {
  el.recStatus.textContent = text;
  // Someone using the bottom bar may not see the panel: bring a problem into view.
  if (text && !rec && document.activeElement?.id === 'dockRec') el.recStatus.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
