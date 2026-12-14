import { loadSeparator, isGpuError, QUALITY, modelBytes, highQualitySupport, isModelSaved } from './model.js';
import { saveSong, listSongs, getSong, deleteSong, toInt16, toFloat32, saveChords, saveLyrics, saveMelody } from './library.js';
import { jobKey, loadSections, saveSection, clearJob, clearOldJobs, keepAwake, titleProgress, canNotify, askToNotify, notifyDone } from './resume.js';
import { fetchLyrics, lrcFile, needsEnglishLetters, toEnglishLetters, parsePasted, alignToSinging } from './lyrics.js';
import { suggestChords, tidyChordName, chordSheet, chordLabel, CHORD_STYLES, NO_CHORD } from './chords.js';
import { decodeFile, toAudioBuffer, computePeaks, renderMixToWav, SAMPLE_RATE } from './audio.js';
import { Player } from './player.js';
import { setupAbout } from './about.js';
import { chordKeys, makeKeyboard, NOTE_NAMES } from './piano.js';
import { suggestMelody, noteAt } from './melody.js';
import { suggestMelodyFcpe } from './pitch.js';
import { INSTRUMENTS, parseChord, chordShape, notePlace, chordBoxSVG, neckSVG, noteName, placeTune, drawTab, foldInto } from './guitar.js';
import { setupRecording, recBusy, stopRecording, songOpened, songDeleted, voiceRowInfo } from './record-ui.js';
import { track, reportStorage } from './telemetry.js';

// One ink per layer, in the order they're shown.
const INKS = [
  { name: 'drums', label: 'Drums', c: '#0078BF', tint: '#E3EEF6' },
  { name: 'bass', label: 'Bass', c: '#765BA7', tint: '#ECE7F3' },
  { name: 'vocals', label: 'Vocals', c: '#FF48B0', tint: '#FBE5EF' },
  { name: 'guitar', label: 'Guitar', c: '#00A95C', tint: '#E1F2E8' },
  { name: 'piano', label: 'Piano', c: '#FF6C2F', tint: '#FCE9DF' },
  { name: 'other', label: 'Other', c: '#E8C400', tint: '#F7F1CF' },
];
// Your recorded voice, shown as a seventh layer once there's a take.
export const VOICE = { name: 'voice', label: 'Your part', c: '#D7263D', tint: '#FBE3E6' };
const inkOf = (name) => (name === VOICE.name ? VOICE : INKS.find((k) => k.name === name));
const QUICK_SECONDS = 30;
const OVERVIEW_OFFSETS = [[0, 0], [3, 2], [-3, -2], [4, -3], [-2, 3], [2, 4], [1, -4]];

const $ = (id) => document.getElementById(id);
const views = { pick: $('viewPick'), split: $('viewSplit'), mix: $('viewMix') };
const fileInput = $('file'), quickBox = $('quick');
const splitTitle = $('splitTitle'), splitStatus = $('splitStatus'), splitBar = $('splitBar'), splitNote = $('splitNote');
const cancelBtn = $('cancel'), retryBtn = $('retry'), newSongBtn = $('newSong');
const overview = $('overview'), tNow = $('tNow'), tLoop = $('tLoop'), tEnd = $('tEnd'), dNow = $('dNow'), dEnd = $('dEnd');
const playBtn = $('play'), songName = $('songName'), summary = $('summary');
const loopBtn = $('loop'), loopLabel = $('loopLabel'), loopClear = $('loopClear');
const layersEl = $('layers'), statsEl = $('stats');
const downloadBtns = [$('download'), $('downloadMobile')];
const libraryEl = $('library'), libList = $('libList'), savedNote = $('savedNote');
const qNow = $('qNow'), qCareful = $('qCareful'), qHigh = $('qHigh'), qHighNote = $('qHighNote'), qHighSize = $('qHighSize');
const qCarefulBox = $('qCarefulBox'), qHighBox = $('qHighBox');
const qMvsep = $('qMvsep'), qMvsepBox = $('qMvsepBox'), qMvsepNote = $('qMvsepNote'), qMvsepSize = $('qMvsepSize');
const catalogueEl = $('catalogue'), catForm = $('catForm'), catQ = $('catQ'), catTags = $('catTags'), catList = $('catList'), catMore = $('catMore'), catStatus = $('catStatus'), creditEl = $('credit');

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const prettyName = (file) => file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'Your song';

function show(view) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== view;
  newSongBtn.hidden = view === 'pick';
  libraryEl.hidden = view !== 'pick' || !libList.children.length;
  catalogueEl.hidden = view !== 'pick';
  if (view !== 'pick') document.getElementById('about').hidden = true;
  window.scrollTo(0, 0);
}

// ---- Splitting ----------------------------------------------------------------

let separator = null;      // { quality model id, sep }
let forceCpu = false;
let abort = null;
// The song on screen: { id, name, audio (AudioBuffer), quality, quick, done }
let current = null;

// Six ink segments that fill left to right with overall progress.
splitBar.innerHTML = INKS.map((k) => `<span style="--c:${k.c}"><i></i></span>`).join('');
const barFills = [...splitBar.querySelectorAll('i')];
function setBar(fraction) {
  const f = Math.max(0, Math.min(1, fraction));
  if (abort) titleProgress(f);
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
  if (file) loadSong(() => Promise.resolve(file), prettyName(file), null);
});

/** Read a song (getFile returns a File/Blob), then split it at standard quality. */
async function loadSong(getFile, name, credit) {
  stopRecording();
  player?.pause();
  chordAbort?.abort();
  chordAbort = null;
  clearTimeout(chordTimer);
  show('split');
  splitTitle.textContent = `Splitting ${name}`;
  setBar(0);
  setStatus(credit ? 'Getting the song from Jamendo…' : 'Reading the song…');
  splitNote.hidden = true;
  retryBtn.hidden = true;
  cancelBtn.textContent = 'Cancel';
  try {
    const file = await getFile();
    setStatus('Reading the song…');
    const audio = await decodeFile(file, quickBox.checked ? QUICK_SECONDS : 0);
    current = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, credit, audio, quick: quickBox.checked, quality: 'standard', done: false, source: credit ? 'jamendo' : 'file' };
    startSplit('standard');
  } catch (err) {
    setStatus(err?.message || String(err), true);
    cancelBtn.textContent = 'Back';
  }
}
retryBtn.addEventListener('click', () => current && startSplit(current.retryQuality || 'standard'));
cancelBtn.addEventListener('click', () => {
  if (abort) abort.abort();
  else show(current?.done ? 'mix' : 'pick');
});
newSongBtn.addEventListener('click', () => { stopRecording(); player?.pause(); abort?.abort(); refreshLibrary(); show('pick'); });

const TITLES = {
  standard: (n) => `Splitting ${n}`,
  careful: (n) => `Splitting ${n} again, more carefully`,
  high: (n) => `Splitting ${n} with the high-quality model`,
  mvsep: (n) => `Splitting ${n} with the MVSep model`,
};

async function startSplit(quality) {
  player?.pause();
  current.retryQuality = quality;
  show('split');
  splitTitle.textContent = (TITLES[quality] ?? TITLES.standard)(current.name);
  splitNote.hidden = true;
  retryBtn.hidden = true;
  cancelBtn.textContent = 'Cancel';
  setBar(0);
  abort = new AbortController();
  const { signal } = abort;
  track('split_start', { quality, source: current.source || 'saved', quick: !!current.quick, audioSec: current.audio.duration });
  keepAwake(true);
  showNotifyOffer();

  try {
    const t0 = performance.now();
    let result, backend;
    for (let attempt = 0; ; attempt++) {
      try {
        ({ result, backend } = await runSeparation(quality, current.audio, signal));
        break;
      } catch (err) {
        if (signal.aborted) throw err;
        // The page was paused (phone app switch, screen lock) or the graphics chip
        // dropped out: load the model again and carry on from the last saved section.
        if (attempt < 2 && (lastRunProgressed || wasHidden) && !(isGpuError(err) && /validation|limit|exceeds/i.test(err?.message || ''))) {
          console.warn('Split interrupted, continuing:', err);
          track('split_resume', { quality, reason: String(err?.message || err).slice(0, 160) });
          await dropSeparator();
          setStatus('Continuing where it stopped…');
          continue;
        }
        // A graphics-chip failure invalidates the separator; retry once on the CPU
        // (not possible for the high-quality model, which needs the graphics chip).
        if (!isGpuError(err) || forceCpu || QUALITY[quality].gpuOnly) throw err;
        console.warn('WebGPU failed, retrying on CPU:', err);
        await dropSeparator();
        forceCpu = true;
      }
    }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    track('split_done', { quality, backend, audioSec: current.audio.duration, tookSec: +secs, quick: !!current.quick });
    abort = null;
    current.quality = quality;
    current.done = true;
    notifyDone('Your song is split', `${current.name} is ready in Unmix.`);
    openMixer(result.stems);
    statsEl.textContent = `Split ${fmt(current.audio.duration)} of audio in ${secs} s on this device’s ${backend === 'webgpu' ? 'graphics chip' : 'CPU'}.`;
    remember(result.stems);
  } catch (err) {
    abort = null;
    await dropSeparator(); // a cancelled or failed run leaves the separator unusable
    titleProgress(null);
    keepAwake(false);
    if (signal.aborted) { track('split_cancel', { quality }); show(current.done ? 'mix' : 'pick'); return; }
    console.error(err);
    let msg = err?.message || String(err);
    track('split_fail', { quality, reason: msg.slice(0, 160) });
    if (QUALITY[quality].gpuOnly && /webgpu|memory|allocat|device/i.test(msg)) {
      // Keep the real error on screen too: "webgpu" or "device" can mean far
      // more than running out of memory, and the words help when reporting it.
      const model = quality === 'mvsep' ? 'the MVSep model' : 'the high-quality model';
      msg = `This graphics chip couldn’t run ${model}. Your earlier split is still there; try “Split more carefully” instead, or use a more powerful computer. (Details: ${msg.slice(0, 300)})`;
    }
    setStatus(msg, true);
    retryBtn.hidden = false;
    cancelBtn.textContent = 'Back';
  } finally {
    titleProgress(null);
    keepAwake(false);
    notifyBtn.hidden = true;
  }
}

// ---- Splitting in sections, each saved as it finishes (see resume.js).
const SECTION_S = 45, CONTEXT_S = 3, FADE_S = 0.5;
let lastRunProgressed = false, wasHidden = false;
document.addEventListener('visibilitychange', () => { if (document.hidden && abort) wasHidden = true; });
clearOldJobs();

const notifyBtn = $('notifyBtn');
function showNotifyOffer() {
  wasHidden = false;
  notifyBtn.hidden = !canNotify() || Notification.permission === 'granted';
  notifyBtn.textContent = 'Notify me when it’s done';
  notifyBtn.disabled = false;
}
notifyBtn.addEventListener('click', async () => {
  const ok = await askToNotify();
  notifyBtn.textContent = ok ? 'You’ll get a notification' : 'Notifications are blocked';
  notifyBtn.disabled = true;
});

function sliceAudio(audio, from, to) {
  const out = new AudioBuffer({ length: to - from, numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate });
  for (let c = 0; c < audio.numberOfChannels; c++) out.copyToChannel(audio.getChannelData(c).subarray(from, to), c);
  return out;
}

/**
 * Split the song section by section. Each section is split with a few seconds
 * of the song either side for context; neighbours blend over half a second.
 * Finished sections are saved, so a split that stops can carry on.
 */
async function separateInSections(sep, audio, q, quality, signal, onProgress) {
  const sr = audio.sampleRate, n = audio.length;
  const sec = SECTION_S * sr, ctx = CONTEXT_S * sr, fade = Math.round(FADE_S * sr);
  const bounds = [];
  for (let s0 = 0; s0 < n; s0 += sec) bounds.push([s0, Math.min(n, s0 + sec)]);
  if (bounds.length > 1 && bounds.at(-1)[1] - bounds.at(-1)[0] < 10 * sr) bounds.at(-2)[1] = bounds.pop()[1];
  const key = jobKey(audio, quality);
  const saved = await loadSections(key);
  const out = {};
  const place = (i, stems) => {
    const [s0, e0] = bounds[i];
    const lead = i > 0 ? Math.min(fade, s0) : 0;        // samples before s0 to blend with the section before
    for (const [name, raw] of Object.entries(stems)) {
      const dst = (out[name] ??= new Float32Array(n * 2));
      const scale = raw instanceof Int16Array ? 1 / 32767 : 1;
      const start = (s0 - lead) * 2;
      for (let k = 0; k < raw.length; k++) {
        const v = raw[k] * scale, at = start + k;
        if (k < lead * 2) { const w = (k >> 1) / lead; dst[at] = dst[at] * (1 - w) + v * w; } else dst[at] = v;
      }
    }
  };
  const resumed = bounds.filter((_, i) => saved.has(i)).length;
  const t0 = performance.now();
  let doneHere = 0;
  for (let i = 0; i < bounds.length; i++) {
    const [s0, e0] = bounds[i];
    if (saved.has(i)) { place(i, saved.get(i).stems); onProgress((i + 1) / bounds.length, i, bounds.length, resumed, null); continue; }
    const from = Math.max(0, s0 - ctx), to = Math.min(n, e0 + ctx);
    const lead = i > 0 ? Math.min(fade, s0) : 0;
    const r = await sep.separate(sliceAudio(audio, from, to), {
      signal,
      shifts: q.shifts,
      onProgress: (p) => {
        const elapsed = (performance.now() - t0) / 1000, partsDone = doneHere + p.fraction;
        const left = partsDone > 0.05 ? (elapsed / partsDone) * (bounds.length - i - p.fraction) : NaN;
        onProgress((i + p.fraction) / bounds.length, i, bounds.length, resumed, left);
      },
    });
    // Keep this section (plus its half-second lead-in), drop the context.
    const keep = {};
    for (const [name, f] of Object.entries(r.stems)) keep[name] = f.slice((s0 - lead - from) * 2, (e0 - from) * 2);
    place(i, keep);
    lastRunProgressed = true;
    doneHere++;
    if (bounds.length > 1) await saveSection(key, i, keep);
  }
  clearJob(key);
  return { stems: out };
}

async function runSeparation(quality, audio, signal) {
  const q = QUALITY[quality];
  // Keyed by file: MVSep and High quality share unblend's model name.
  if (separator && separator.file !== q.file) await dropSeparator();
  if (!separator) {
    const sep = await loadSeparator(quality, {
      forceCpu,
      signal,
      onStage: (stage, d) => {
        if (stage === 'download') {
          setBar(d.got / d.total);
          setStatus(`Downloading the ${{ high: 'high-quality ', mvsep: 'MVSep ' }[quality] ?? ''}model, one time only: ${(d.got / 1048576).toFixed(0)} of ${(d.total / 1048576).toFixed(0)} MB`);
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
    separator = { file: q.file, sep };
  }
  const { sep } = separator;
  setBar(0);
  setStatus('Splitting…');
  lastRunProgressed = false;
  const result = await separateInSections(sep, audio, q, quality, signal, (fraction, i, total, resumed, left) => {
    setBar(fraction);
    const part = total > 1 ? `Section ${i + 1} of ${total}` : 'Splitting';
    const again = resumed ? ` (carried on from section ${resumed + 1})` : '';
    setStatus(Number.isFinite(left) && fraction < 1 ? `${part}${again} · about ${fmtLeft(left)} left` : `${part}${again}`);
  });
  return { result, backend: sep.backend };
}

async function dropSeparator() {
  try { await separator?.sep.unload(); } catch { /* already gone */ }
  separator = null;
}

// ---- Your songs (saved on this device) -------------------------------------------

function interleave(buffer) {
  const L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
  const out = new Float32Array(L.length * 2);
  for (let i = 0, j = 0; i < L.length; i++, j += 2) { out[j] = L[i]; out[j + 1] = R[i]; }
  return out;
}

async function remember(stems) {
  savedNote.hidden = true;
  try {
    const packed = Object.fromEntries(Object.entries(stems).map(([k, v]) => [k, toInt16(v)]));
    const original = toInt16(interleave(current.audio));
    const bytes = original.byteLength + Object.values(packed).reduce((n, a) => n + a.byteLength, 0);
    const now = Date.now();
    await saveSong({ id: current.id, name: current.name, credit: current.credit ?? null, duration: current.audio.duration, quality: current.quality, quick: current.quick, created: current.created ?? now, updated: now, bytes, stems: packed, original, chords: current.chords ?? null, lyrics: current.lyrics ?? null, melody: current.melody ?? null });
    current.created ??= now;
    savedNote.textContent = 'Saved to Your songs on this device.';
    savedNote.hidden = false;
    refreshLibrary();
  } catch (err) {
    console.warn('Could not save the song:', err);
    savedNote.textContent = 'This split couldn’t be saved on this device (it may be out of space). It will be gone when you leave the page.';
    savedNote.hidden = false;
  }
}

const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const fmtMB = (b) => `${Math.max(1, Math.round(b / 1048576))} MB`;

async function refreshLibrary() {
  let songs = [];
  try { songs = await listSongs(); } catch (err) { console.warn('Could not read saved songs:', err); }
  libList.textContent = '';
  for (const s of songs) {
    const li = document.createElement('li');
    li.className = 'lib-item';
    li.innerHTML = `
      <button class="lib-open"><span class="lib-name"></span><span class="lib-meta"></span></button>
      <button class="btn btn-outline lib-go">Open</button>
      <button class="btn lib-del"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10"/></svg></button>`;
    li.querySelector('.lib-name').textContent = s.name;
    li.querySelector('.lib-meta').textContent = `${fmt(s.duration)}${s.quick ? ' (quick try)' : ''} · ${QUALITY[s.quality]?.label ?? 'Standard'} · ${fmtDate(s.updated)} · ${fmtMB(s.bytes)}`;
    li.querySelector('.lib-del').setAttribute('aria-label', `Delete ${s.name}`);
    li.querySelector('.lib-go').setAttribute('aria-label', `Open ${s.name}`);
    const openIt = () => openSaved(s.id);
    li.querySelector('.lib-open').onclick = openIt;
    li.querySelector('.lib-go').onclick = openIt;
    li.querySelector('.lib-del').onclick = async () => {
      await deleteSong(s.id);
      songDeleted(s.id);
      if (current?.id === s.id) current.created = undefined;
      refreshLibrary();
    };
    libList.append(li);
  }
  libraryEl.hidden = views.pick.hidden || !songs.length;
  reportStorage(songs);
}

async function openSaved(id) {
  const s = await getSong(id);
  if (!s) { refreshLibrary(); return; }
  const original = toFloat32(s.original);
  const audio = toAudioBuffer(original);
  current = { id: s.id, name: s.name, credit: s.credit ?? null, audio, quality: s.quality, quick: s.quick, created: s.created, done: true, chords: s.chords ?? null, lyrics: s.lyrics ?? null, melody: s.melody ?? null };
  const stems = Object.fromEntries(Object.entries(s.stems).map(([k, v]) => [k, toFloat32(v)]));
  openMixer(stems);
  statsEl.textContent = `Opened from Your songs. Split ${fmtDate(s.updated)}.`;
  track('open_saved', { quality: s.quality });
  savedNote.hidden = true;
}

refreshLibrary();

// ---- Free songs from Jamendo -------------------------------------------------

let catQuery = { q: '', tag: '' }, catOffset = 0;

async function loadCatalogue(append = false) {
  if (!append) { catOffset = 0; catList.textContent = ''; }
  catMore.hidden = true;
  catStatus.textContent = append ? '' : 'Loading songs…';
  try {
    const p = new URLSearchParams({ offset: String(catOffset) });
    if (catQuery.q) p.set('q', catQuery.q);
    if (catQuery.tag) p.set('tag', catQuery.tag);
    // Jamendo sometimes returns an empty list for a moment; wait and ask again.
    let res, data;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1200 * attempt));
      res = await fetch(`/jamendo/search?${p}`, attempt ? { cache: 'no-store' } : undefined);
      data = await res.json();
      if (!res.ok || data.tracks.length || append || catQuery.q) break;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    for (const t of data.tracks) catList.append(trackItem(t));
    catOffset += 40;
    catMore.hidden = !data.more;
    catStatus.textContent = catList.children.length ? '' : (catQuery.q ? `No free songs found for “${catQuery.q}”. Try another word, or choose your own file above.` : 'No songs here right now.');
  } catch (err) {
    catStatus.textContent = `Couldn’t load free songs: ${err.message}. Choosing your own file still works.`;
  }
}

function trackItem(t) {
  const li = document.createElement('li');
  li.className = 'cat-item';
  li.innerHTML = `${t.image ? '<img alt="" loading="lazy">' : '<span class="noimg"></span>'}
    <span class="cat-text"><span class="cat-name"></span><span class="cat-meta"></span></span>
    <button class="btn btn-outline">Split</button>`;
  if (t.image) li.querySelector('img').src = t.image;
  li.querySelector('.cat-name').textContent = t.name;
  li.querySelector('.cat-meta').textContent = `${t.artist} · ${fmt(t.duration)} · ${t.license}`;
  const btn = li.querySelector('button');
  btn.setAttribute('aria-label', `Split ${t.name} by ${t.artist}`);
  btn.onclick = () => loadSong(async () => {
    const res = await fetch(`/jamendo/audio/${t.id}`);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
      throw new Error(`Couldn’t get this song: ${msg}`);
    }
    return res.blob();
  }, `${t.name} – ${t.artist}`, { title: t.name, artist: t.artist, license: t.license, licenseUrl: t.licenseUrl, page: t.page });
  return li;
}

catForm.addEventListener('submit', (e) => {
  e.preventDefault();
  catQuery = { q: catQ.value.trim(), tag: '' };
  if (catQuery.q) track('jamendo_search');
  catTags.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
  loadCatalogue();
});
catTags.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  catTags.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
  catQ.value = '';
  catQuery = { q: '', tag: chip.dataset.tag };
  loadCatalogue();
});
catMore.addEventListener('click', () => loadCatalogue(true));
loadCatalogue();

// ---- Quality ------------------------------------------------------------------

qHighSize.textContent = `${Math.round(modelBytes('high') / 1048576)} MB`;
qCareful.addEventListener('click', () => current && startSplit('careful'));
qHigh.addEventListener('click', () => current && startSplit('high'));
qMvsepSize.textContent = `${Math.round(modelBytes('mvsep') / 1048576)} MB`;
qMvsep.addEventListener('click', () => current && startSplit('mvsep'));

async function updateQuality() {
  if (!current) return;
  qNow.textContent = QUALITY[current.quality]?.label ?? 'Standard';
  qCarefulBox.classList.toggle('is-current', current.quality === 'careful');
  qHighBox.classList.toggle('is-current', current.quality === 'high');
  qCareful.disabled = current.quality !== 'standard';
  qCareful.textContent = current.quality === 'careful' ? 'Already split carefully' : 'Split more carefully';
  const support = await highQualitySupport();
  const saved = await isModelSaved('high');
  qHigh.disabled = !support.ok || current.quality === 'high';
  qHigh.textContent = current.quality === 'high' ? 'Already high quality' : saved ? 'Split with high quality' : 'Download and split';
  qHighNote.hidden = support.ok;
  qHighNote.textContent = support.reason || '';
  // The MVSep model needs the same graphics chip as the high-quality one.
  const mvsepSaved = await isModelSaved('mvsep');
  qMvsepBox.classList.toggle('is-current', current.quality === 'mvsep');
  qMvsep.disabled = !support.ok || current.quality === 'mvsep';
  qMvsep.textContent = current.quality === 'mvsep' ? 'Already split with MVSep' : mvsepSaved ? 'Split with MVSep' : 'Download and split';
  qMvsepNote.hidden = support.ok;
  qMvsepNote.textContent = (support.reason || '').replace(/^High quality/, 'The MVSep model').replace('the high-quality model', 'the MVSep model');
}

// ---- Mixer ------------------------------------------------------------------

let player = null;
let rows = [];      // { ink, el, lane: canvas, peaks, soloBtn, liftBtn, vol, out }
let globalPeak = 1;

function openMixer(stems) {
  const duration = current.audio.duration;
  player ??= new Player(updateMixer);
  const layers = INKS.filter((k) => stems[k.name]).map((k) => {
    const buffer = toAudioBuffer(stems[k.name]);
    return { name: k.name, buffer, lifted: false };
  });
  const peaks = Object.fromEntries(layers.map((l) => [l.name, computePeaks(l.buffer)]));
  globalPeak = Math.max(0.05, ...Object.values(peaks).map((p) => Math.max(...p)));

  stopRecording();
  tuneAbort?.abort();
  buildRows(layers, peaks);
  player.load(layers);
  songName.textContent = current.name;
  tEnd.textContent = fmt(duration);
  dEnd.textContent = fmt(duration);
  show('mix');
  drawAll();
  updateQuality();
  showCredit();
  openChords();
  openLyrics();
  songOpened(current.id);
}

function showCredit() {
  const c = current?.credit;
  creditEl.hidden = !c;
  if (!c) return;
  creditEl.textContent = '';
  const a = (href, text) => Object.assign(document.createElement('a'), { href, textContent: text, target: '_blank', rel: 'noopener' });
  creditEl.append('“', a(c.page, c.title), '” by ', c.artist, ', ', a(c.licenseUrl, c.license), ', from Jamendo.');
}

function buildRows(layers, peaks) {
  layersEl.textContent = '';
  rows = layers.map((l) => buildRow(l.name, peaks[l.name]));
}

/** Add the "Your part" row, or give it new peaks. Removes it when peaks is null. */
export function setVoiceRow(peaks) {
  const i = rows.findIndex((r) => r.ink.name === VOICE.name);
  if (!peaks) { if (i >= 0) { rows[i].el.remove(); rows.splice(i, 1); } return; }
  if (i >= 0) rows[i].peaks = peaks;
  else rows.push(buildRow(VOICE.name, peaks));
  drawAll();
}

function buildRow(name, rowPeaks) {
  {
    const l = { name };
    const ink = inkOf(name);
    const el = document.createElement('div');
    el.className = name === VOICE.name ? 'layer voice' : 'layer';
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
      ink, el, peaks: rowPeaks,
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
  }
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
      if (player.find(r.ink.name) && player.audible(player.find(r.ink.name))) {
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
    if (!player?.duration || recBusy()) return;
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
    else if (!s.dragging) {
      // Two quick taps clear the loop; a single tap jumps there.
      const now = performance.now();
      if (player.loop && now - lastTap < 350) { player.clearLoop(); lastTap = 0; }
      else { player.seek(timeAt(e)); lastTap = now; }
    }
    dragLoop = null;
    updateOverlays();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { start = null; dragLoop = null; updateOverlays(); });
}
attachScrub(overview);
let dragLoop = null;
let lastTap = 0;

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
  tuneTick(player.position());
  dNow.textContent = tNow.textContent;
  updateChordNow();
  updateLyricsNow();
}

// Everything that depends on player state.
function updateMixer() {
  if (!player) return;
  resetTuneSound(); // play, pause or a jump: start the tune's piano notes afresh
  lastNote = -2;
  playBtn.classList.toggle('is-playing', player.playing);
  playBtn.setAttribute('aria-label', player.playing ? 'Pause' : 'Play');

  const playing = player.layers.filter((l) => player.audible(l));
  const out = player.layers.filter((l) => l.lifted && l.name !== VOICE.name).map((l) => inkOf(l.name).label.toLowerCase());
  let text = `${playing.length} of ${player.layers.length} layers playing`;
  if (out.length) text += `, ${out.join(' and ')} lifted out`;
  if (player.find(VOICE.name)?.lifted) text += ', your part muted';
  if (player.solo) text = `Only ${inkOf(player.solo).label.toLowerCase()} playing (solo)`;
  summary.textContent = text;

  const loopText = player.loop ? `${fmt(player.loop.a)} – ${fmt(player.loop.b)}` : '';
  loopBtn.disabled = !player.loop;
  loopBtn.setAttribute('aria-pressed', String(!!player.looping));
  loopBtn.setAttribute('aria-label', player.loop ? (player.looping ? `Stop looping ${loopText}` : `Loop ${loopText}`) : 'Loop (drag across the waveform to choose a section)');
  loopLabel.textContent = player.looping ? `Looping ${loopText}` : player.loop ? `Loop ${loopText}` : 'Loop';
  tLoop.textContent = player.looping ? `Looping ${loopText}` : '';
  loopClear.hidden = !player.loop;

  for (const r of rows) {
    const l = player.find(r.ink.name);
    if (!l) continue;
    const words = r.ink.name === VOICE.name ? (l.lifted ? 'Unmute' : 'Mute') : (l.lifted ? 'Put back' : 'Lift out');
    r.el.classList.toggle('lifted', l.lifted);
    r.lane.classList.toggle('silent', !player.audible(l));
    r.liftBtn.textContent = words;
    r.liftBtn.setAttribute('aria-pressed', String(l.lifted));
    r.liftBtn.setAttribute('aria-label', `${words} ${r.ink.label}`);
    r.soloBtn.setAttribute('aria-pressed', String(player.solo === l.name));
  }
  drawAll();
  chordIdx = -2; // loop or position may have changed
  updateOverlays();
  if (player.playing) tick();
  voiceRowInfo();
}

let raf = 0;
function tick() {
  cancelAnimationFrame(raf);
  updateOverlays();
  if (player?.playing) raf = requestAnimationFrame(tick);
}

playBtn.addEventListener('click', () => (recBusy() ? stopRecording() : player?.toggle()));
loopBtn.addEventListener('click', () => player?.toggleLoop());
loopClear.addEventListener('click', () => player?.clearLoop());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !views.mix.hidden && player?.loop) { player.clearLoop(); return; }
  if (e.code !== 'Space' || views.mix.hidden) return;
  if (e.target.closest('input, button, select, textarea, label')) return;
  e.preventDefault();
  if (recBusy()) stopRecording(); else player?.toggle();
});

// Download what you hear now (lifted-out layers left out) as a WAV file.
for (const btn of downloadBtns) btn.addEventListener('click', () => downloadMix(btn));

/** Download what you hear now. Exported so the Record panel's button can use it too. */
export async function downloadMix(btn) {
  {
    if (!player) return;
    const label = btn.textContent;
    const all = [...downloadBtns, btn];
    all.forEach((b) => { b.disabled = true; });
    btn.textContent = 'Preparing…';
    try {
      const tracks = player.layers.filter((l) => player.audible(l)).map((l) => ({ buffer: l.buffer, gain: l.vol, fx: l.fx }));
      if (!tracks.length) throw new Error('Every layer is lifted out, so there is nothing to save. Put at least one back.');
      const chords = viewChords();
      const blob = await renderMixToWav(tracks, player.layers[0].buffer.length, chords.map((c) => ({ t: c.t, label: c.name })));
      const out = player.layers.filter((l) => l.lifted && l.name !== VOICE.name).map((l) => l.name);
      const voice = player.find(VOICE.name);
      const withVoice = !!voice && player.audible(voice);
      track('download', { chords: chords.length > 0, chordStyle, lifted: out.join(','), solo: player.solo || '', quality: current.quality, voice: withVoice });
      // A soloed layer is all that's in the file, so name it: "Song – guitar only.wav".
      let what = player.solo ? `${inkOf(player.solo).label.toLowerCase()} only` : out.length ? `without ${out.join(' and ')}` : 'mix';
      if (withVoice && !player.solo) what += ' with my part';
      saveBlob(blob, `${current.name} – ${what}.wav`);
      if (chords.length) {
        setTimeout(downloadSheet, 400);
        statsEl.textContent = 'Downloaded. The chords are inside the WAV as markers, and the chord sheet is a separate text file.';
      }
    } catch (err) {
      statsEl.textContent = err?.message || String(err);
    } finally {
      btn.textContent = label;
      all.forEach((b) => { b.disabled = false; });
    }
  }
}

export function saveBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---- Suggested chords ------------------------------------------------------
const chStatus = $('chStatus'), chFind = $('chFind'), chAdd = $('chAdd'), chSheet = $('chSheet');
const chNow = $('chNow'), chCur = $('chCur'), chNext = $('chNext'), chList = $('chList');
const chEdit = $('chEdit'), chEditAt = $('chEditAt'), chEditName = $('chEditName'), chEditAi = $('chEditAi');
const chRevert = $('chRevert'), chRemove = $('chRemove'), chCancel = $('chCancel');
const CH_HELP = 'Suggested by AI from the guitar, piano, bass and singing, so some may be wrong. Tap a chord to fix it.';
let chordAbort = null, chordTimer = 0, chordIdx = -2, editing = null, confirmReplace = false, view = [];

// Easy chords (beginners: C, Am, G) or slash chords (C/E, Am7/G). The saved
// chords keep every detail; this only changes how they're shown, so the
// person can switch back and forth. Remembered in this browser.
const STYLE_HINTS = {
  easy: 'Easy chords: one note per chord. Play that key, like C, A or G. Great for beginners.',
  slash: 'Slash chords: the note after the slash is the bass note. C/E means a C chord with E as the lowest note.',
};
const chStyleHint = $('chStyleHint');
const chStyleInputs = document.querySelectorAll('input[name="chStyle"]');
let chordStyle = 'slash';
try { const saved = localStorage.getItem('unmix-chord-style'); if (CHORD_STYLES.includes(saved)) chordStyle = saved; } catch { /* storage off */ }
function showChordStyle() {
  chStyleInputs.forEach((el) => { el.checked = el.value === chordStyle; });
  chStyleHint.textContent = STYLE_HINTS[chordStyle];
  chEditName.placeholder = chordStyle === 'easy' ? 'e.g. A' : 'e.g. C/E';
}
chStyleInputs.forEach((el) => el.addEventListener('change', () => {
  if (!el.checked) return;
  chordStyle = el.value;
  try { localStorage.setItem('unmix-chord-style', chordStyle); } catch { /* storage off */ }
  showChordStyle();
  closeEditor();
  if (current) renderChords(true);
}));

/**
 * The chords as shown in the chosen style. Neighbours that look the same in
 * this style (C and C/E in easy chords) become one chip; members lists the
 * saved chords behind it.
 */
function viewChords() {
  const out = [];
  (current?.chords || []).forEach((c, i) => {
    const name = chordLabel(c.name, chordStyle);
    const mine = c.ai == null || chordLabel(c.ai, chordStyle) !== name;
    const last = out[out.length - 1];
    if (last && last.name === name) { last.members.push(i); last.mine ||= mine; return; }
    out.push({ t: c.t, name, ai: c.ai == null ? null : chordLabel(c.ai, chordStyle), mine, members: [i] });
  });
  return out;
}

const hasEdits = () => (current?.chords || []).some((c) => c.ai !== c.name);

function openChords() {
  chordAbort?.abort();
  chordAbort = null;
  clearTimeout(chordTimer);
  closeEditor();
  renderChords();
  if (!current.chords) chordTimer = setTimeout(findChords, 800);
}

async function findChords() {
  if (!player || chordAbort) return;
  const song = current;
  chordAbort = new AbortController();
  const { signal } = chordAbort;
  chFind.disabled = true;
  chStatus.textContent = 'Listening for chords…';
  const t0 = performance.now();
  try {
    const list = await suggestChords(player.layers, {
      signal,
      onProgress: (p) => { if (current === song) chStatus.textContent = `Listening for chords… ${Math.round(p * 100)}%`; },
    });
    if (current !== song) return;
    song.chords = list;
    persistChords();
    track('chords_done', { count: list.length, slash: list.filter((c) => c.name.includes('/')).length, chordStyle, tookSec: Math.round((performance.now() - t0) / 1000), audioSec: song.audio.duration });
    chStatus.textContent = list.length ? CH_HELP : 'No chords found in this song.';
  } catch (err) {
    if (signal.aborted || current !== song) return;
    console.error(err);
    track('chords_fail', { reason: String(err?.message || err).slice(0, 160) });
    chStatus.textContent = 'Couldn’t suggest chords on this device. Try again, or add them yourself with “Add chord here”.';
  } finally {
    if (chordAbort?.signal === signal) chordAbort = null;
    chFind.disabled = false;
    if (current === song) renderChords(true);
  }
}

function persistChords() {
  const { id, chords } = current;
  saveChords(id, chords).catch((err) => console.warn('Could not save chords:', err));
}

function renderChords(keepStatus = false) {
  const list = current?.chords;
  const busy = !!chordAbort;
  confirmReplace = false;
  chFind.textContent = list ? 'Suggest again' : 'Suggest chords';
  chFind.hidden = busy;
  chAdd.hidden = busy;
  chSheet.hidden = !list?.length;
  if (!keepStatus && !busy) chStatus.textContent = list ? (list.length ? CH_HELP : 'No chords yet. Add them with “Add chord here”.') : 'Suggested by AI from the guitar, piano, bass and singing.';
  view = viewChords();
  chList.textContent = '';
  view.forEach((c, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'ch-chip' + (c.mine ? ' mine' : '');
    b.innerHTML = '<b></b><small></small>';
    b.querySelector('b').textContent = c.name;
    b.querySelector('small').textContent = fmt(c.t);
    b.setAttribute('aria-label', `${c.name} at ${fmt(c.t)}${c.mine ? ', changed by you' : ''}. Edit`);
    b.onclick = () => { player?.seek(c.t); openEditor(i); };
    li.append(b);
    chList.append(li);
  });
  chordIdx = -2;
  updateChordNow();
}

function chordAt(t) {
  let lo = 0, hi = view.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (view[m].t <= t + 0.02) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

function updateChordNow() {
  if (!player || !view.length) { chNow.hidden = true; if (typeof showPiano === "function") showPiano(-1); return; }
  const i = chordAt(player.position());
  chNow.hidden = false;
  chAdd.textContent = `Add chord at ${fmt(player.position())}`;
  if (i === chordIdx) return;
  chordIdx = i;
  chCur.textContent = i >= 0 ? view[i].name : '–';
  chNext.textContent = view[i + 1]?.name ?? 'end';
  const chips = chList.querySelectorAll('.ch-chip');
  const loop = player.loop;
  chips.forEach((el, k) => {
    el.classList.toggle('now', k === i);
    const end = view[k + 1]?.t ?? player.duration;
    el.classList.toggle('in-loop', !!loop && end > loop.a && view[k].t < loop.b);
  });
  showPiano(i);
  const chip = chips[Math.max(0, i)];
  if (chip) chList.scrollLeft = chip.offsetLeft - chList.clientWidth / 2 + chip.offsetWidth / 2;
}

// ---- Piano guide --------------------------------------------------------------
// Chords only: right hand plays the chord, left hand its bass note.
// "Play the tune" on: right hand plays the singer's melody (found in the vocals
// layer), left hand plays the chord, with falling notes above the keys.
const pianoBox = $('pianoBox'), pianoBtn = $('pianoBtn'), pianoSay = $('pianoSay'), pianoHost = $('piano');
const tuneSw = $('tuneSw'), tuneBar = $('tuneBar'), tuneFind = $('tuneFind'), tuneStatus = $('tuneStatus');
const tuneHear = $('tuneHear'), tuneHearRow = $('tuneHearRow'), tuneFix = $('tuneFix'), tuneFixText = $('tuneFixText');
const keyboard = makeKeyboard(pianoHost);
const noteLabel = (m) => NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
let pianoOn = true, tuneOn = false, tuneAbort = null, tuneError = '', lastNote = -2, fixing = -1, instrument = 'piano';
const guideInst = $('guideInst'), fretGuide = $('fretGuide');
try { instrument = INSTRUMENTS[localStorage.getItem('unmix-instrument')] ? localStorage.getItem('unmix-instrument') : 'piano'; } catch { /* storage off */ }
guideInst.value = instrument;
guideInst.addEventListener('change', () => {
  instrument = guideInst.value;
  try { localStorage.setItem('unmix-instrument', instrument); } catch { /* storage off */ }
  chordIdx = -2; lastNote = -2;
  updateChordNow();
  track('guide_instrument', { instrument });
});
try { pianoOn = localStorage.getItem('unmix-piano') !== 'off'; tuneOn = localStorage.getItem('unmix-tune') === 'on'; tuneHear.checked = localStorage.getItem('unmix-tune-hear') === 'on'; } catch { /* storage off */ }
const tuneNotes = () => current?.melody?.notes || null;

pianoBtn.addEventListener('click', () => {
  pianoOn = !pianoOn;
  try { localStorage.setItem('unmix-piano', pianoOn ? 'on' : 'off'); } catch { /* storage off */ }
  chordIdx = -2;
  updateChordNow();
});
tuneSw.addEventListener('click', () => {
  tuneOn = !tuneOn;
  try { localStorage.setItem('unmix-tune', tuneOn ? 'on' : 'off'); } catch { /* storage off */ }
  chordIdx = -2; lastNote = -2;
  updateChordNow();
});
tuneHear.addEventListener('change', () => { try { localStorage.setItem('unmix-tune-hear', tuneHear.checked ? 'on' : 'off'); } catch { /* storage off */ } resetTuneSound(); });
tuneFind.addEventListener('click', findTune);

function leftHandChord(name, easy) {
  const k = chordKeys(name, easy);
  if (!k) return null;
  if (easy) return { notes: k.left, names: k.names.left };
  // The chord's notes (and its bass note) within the octave below middle C,
  // so the left hand never crosses into the right hand's keys.
  const pcs = new Set([k.left[0] % 12, ...k.right.map((m) => m % 12)]);
  const notes = [...pcs].map((pc) => 48 + pc).sort((a, b) => a - b);
  return { notes, names: notes.map((m) => NOTE_NAMES[m % 12]) };
}

function showPiano(i) {
  pianoBtn.hidden = !view.length;
  pianoBtn.setAttribute('aria-pressed', String(pianoOn));
  pianoBox.hidden = !pianoOn || !view.length;
  if (pianoBox.hidden) return;
  const onPiano = instrument === 'piano';
  pianoHost.hidden = !onPiano;
  $('pianoLegend').hidden = !onPiano;
  fretGuide.hidden = onPiano;
  tuneSw.setAttribute('aria-checked', String(tuneOn));
  const notes = tuneNotes();
  tuneBar.hidden = !tuneOn;
  tuneFind.hidden = !!notes || !!tuneAbort;
  tuneHearRow.hidden = !notes;
  if (!onPiano) {
    if (tuneOn && notes) { stringView = null; lastNote = -2; tuneTick(player?.position() ?? 0, true); return; }
    if (tuneOn && !tuneAbort) tuneStatus.textContent = tuneError || (player?.find('vocals') ? 'Unmix can read the tune from the singing.' : 'This song has no vocals layer to read the tune from.');
    tuneFix.hidden = true; stringView = null;
    showStrings(i);
    return;
  }
  $('pianoNextLabel').textContent = tuneOn && notes ? 'Next note' : 'Next chord';
  if (tuneOn && notes) { lastNote = -2; tuneTick(player?.position() ?? 0, true); return; }
  if (tuneOn && !notes && !tuneAbort) tuneStatus.textContent = tuneError || (player?.find('vocals') ? 'Unmix can read the tune from the singing.' : 'This song has no vocals layer to read the tune from.');
  keyboard.fall(null);
  tuneFix.hidden = true;
  const easy = chordStyle === 'easy';
  const now = i >= 0 ? chordKeys(view[i].name, easy) : null;
  const next = chordKeys(view[i + 1]?.name, easy);
  keyboard.show(now, next);
  pianoSay.textContent = '';
  if (!now) { pianoSay.textContent = i < 0 ? 'Get ready for the first chord.' : 'No chord here: rest.'; return; }
  pianoSay.append(`${view[i].name}: right hand `, Object.assign(document.createElement('b'), { textContent: now.names.right.join(' ') }), ', left hand ', Object.assign(document.createElement('b'), { textContent: now.names.left.join(' ') }));
}

/** Guitar, ukulele or bass: a chord box (or, for bass and easy chords, the one note on the neck). */
function showStrings(i) {
  const easy = chordStyle === 'easy';
  const cur = i >= 0 ? view[i] : null, nxt = view[i + 1];
  const chord = parseChord(cur?.name), next = parseChord(nxt?.name);
  fretGuide.textContent = '';
  pianoSay.textContent = '';
  const b = (x) => Object.assign(document.createElement('b'), { textContent: x });
  if (!chord) { pianoSay.textContent = i < 0 ? 'Get ready for the first chord.' : 'No chord here: rest.'; return; }
  const ordinal = (f) => (f === 0 ? 'open' : `fret ${f}`);
  if (instrument === 'bass' || easy) {
    // One note: the bass note on bass guitar; the root for easy chords.
    const neckInst = instrument === 'ukulele' ? 'ukulele' : instrument === 'guitar' ? 'guitar' : 'bass';
    const pc = instrument === 'bass' && !easy ? chord.bass : chord.root;
    const place = notePlace(pc, neckInst);
    const nextPc = next ? (instrument === 'bass' && !easy ? next.bass : next.root) : null;
    const nextPlace = nextPc === null || nextPc === pc ? null : notePlace(nextPc, neckInst);
    const nm = noteName(pc, chord.flats);
    fretGuide.insertAdjacentHTML('beforeend', `<div class="neck">${neckSVG(neckInst, place, nextPlace, nm)}</div>`);
    pianoSay.append(`${cur.name}: play `, b(nm), ` on the ${INSTRUMENTS[neckInst].names[place.s]} string, ${ordinal(place.f)}`);
    if (nextPlace) pianoSay.append(` · next `, b(noteName(nextPc, next.flats)));
    return;
  }
  const shape = chordShape(chord, instrument);
  if (!shape) { pianoSay.textContent = `${cur.name}: no easy shape found. Try Easy chords.`; return; }
  const fig = (sh, name, cls, size) => `<figure class="${cls}">${chordBoxSVG(sh, instrument, { size, faint: cls === 'next-box' })}<figcaption>${name}</figcaption></figure>`;
  const narrow = window.matchMedia('(max-width: 500px)').matches; // side by side on a phone too
  let html = fig(shape, cur.name, 'now-box', narrow ? 0.85 : 1.15);
  const nextShape = next && nxt.name !== cur.name ? chordShape(next, instrument) : null;
  if (nextShape) html += fig(nextShape, `next ${nxt.name}`, 'next-box', narrow ? 0.55 : 0.75);
  fretGuide.innerHTML = html;
  const muted = shape.frets.filter((f) => f < 0).length;
  pianoSay.append(`${cur.name}: numbers are fingers (1 = pointing finger). `, muted ? 'Don’t play strings marked ×. ' : '', 'Rings are open strings.');
}

/** Every frame while "Play the tune" is on: light the melody note and chord, draw the falling notes. */
function tuneTick(t, force = false) {
  const notes = tuneNotes();
  if (!tuneOn || !notes || pianoBox.hidden) return;
  if (instrument !== 'piano') { stringTuneTick(t, notes, force); return; }
  const easy = chordStyle === 'easy';
  const ni = noteAt(notes, t);
  const ci = chordAt(t);
  const lh = ci >= 0 ? leftHandChord(view[ci].name, easy) : null;
  // Next note: the one after the current, or the next to come.
  let nextIdx = ni >= 0 ? ni + 1 : notes.findIndex((n) => n.t > t);
  if (nextIdx < 0 || nextIdx >= notes.length) nextIdx = -1;
  if (force || ni !== lastNote || ci !== chordIdx) {
    lastNote = ni;
    const now = { right: ni >= 0 ? [notes[ni].m] : [], left: lh?.notes || [] };
    const next = nextIdx >= 0 ? { right: [notes[nextIdx].m], left: [] } : null;
    keyboard.show(now, next);
    pianoSay.textContent = '';
    const b = (x) => Object.assign(document.createElement('b'), { textContent: x });
    pianoSay.append('Right hand ', b(ni >= 0 ? NOTE_NAMES[notes[ni].m % 12] : '–'), ci >= 0 && view[ci].name !== NO_CHORD ? ', left hand ' : '', ci >= 0 && lh ? b(`${view[ci].name} (${lh.names.join(' ')})`) : '');
    showFix(t);
  }
  const ahead = pianoHost.querySelector('.pk-fall').clientHeight > 160 ? 3.5 : 2.2;
  const bars = [];
  for (let k = Math.max(0, notes.findIndex((n) => n.t + n.d >= t)); k >= 0 && k < notes.length && notes[k].t < t + ahead; k++) bars.push({ m: notes[k].m, t: notes[k].t, d: notes[k].d, kind: 'rh', label: NOTE_NAMES[notes[k].m % 12] });
  for (let k = Math.max(0, ci); k < view.length && view[k].t < t + ahead; k++) {
    const end = view[k + 1]?.t ?? player.duration;
    if (end < t) continue;
    const chord = leftHandChord(view[k].name, easy);
    for (const m of chord?.notes || []) bars.push({ m, t: view[k].t, d: end - view[k].t - 0.05, kind: 'lh' });
  }
  keyboard.fall(bars, t, ahead);
  if (player?.playing && tuneHear.checked) scheduleTune(t, notes);
}

// ---- The tune on guitar, ukulele or bass: the neck plus a moving tab strip ----
let stringView = null; // { inst, notes, places, neck, tab }
function stringTuneTick(t, notes, force) {
  if (!stringView || stringView.inst !== instrument || stringView.notes !== notes || stringView.count !== notes.length || stringView.sig !== notes.map((n) => n.m).join()) {
    fretGuide.innerHTML = `<div class="neck tune-neck"></div><canvas class="tab-strip" style="height:${INSTRUMENTS[instrument].strings.length * 25 + 20}px"></canvas>`;
    stringView = { inst: instrument, notes, count: notes.length, sig: notes.map((n) => n.m).join(), places: placeTune(notes, instrument), neck: fretGuide.querySelector('.tune-neck'), tab: fretGuide.querySelector('.tab-strip') };
    force = true;
  }
  const { places, neck, tab } = stringView;
  const ni = noteAt(notes, t);
  let nextIdx = ni >= 0 ? ni + 1 : notes.findIndex((n) => n.t > t);
  if (nextIdx < 0 || nextIdx >= notes.length) nextIdx = -1;
  if (force || ni !== lastNote) {
    lastNote = ni;
    const cur = ni >= 0 ? places[ni] : null, nxt = nextIdx >= 0 ? places[nextIdx] : null;
    const label = cur ? NOTE_NAMES[cur.m % 12] : '';
    neck.innerHTML = neckSVG(instrument, cur, nxt && (!cur || nxt.s !== cur.s || nxt.f !== cur.f) ? nxt : null, label, { frets: 12, color: '#FF6C2F', cells: !player?.playing });
    const inst = INSTRUMENTS[instrument];
    const where = (p) => `${inst.names[p.s]} string, ${p.f === 0 ? 'open' : `fret ${p.f}`}`;
    pianoSay.textContent = '';
    const b = (x) => Object.assign(document.createElement('b'), { textContent: x });
    if (cur) pianoSay.append('Play ', b(NOTE_NAMES[cur.m % 12]), ` on the ${where(cur)}`);
    else pianoSay.append(nxt ? 'Get ready' : 'Rest');
    if (nxt && cur && nxt.s === cur.s && nxt.f === cur.f) pianoSay.append(' · next: the same again');
    else if (nxt) pianoSay.append(' · next ', b(NOTE_NAMES[nxt.m % 12]), ` (${where(nxt)})`);
    showFix(t);
  }
  const ahead = 3;
  const items = [];
  for (let k = Math.max(0, notes.findIndex((n) => n.t + n.d >= t - 0.3)); k >= 0 && k < notes.length && notes[k].t < t + ahead; k++) items.push({ i: k, t: notes[k].t, d: notes[k].d, s: places[k].s, f: places[k].f });
  drawTab(tab, instrument, items, t, ahead, ni);
  if (player?.playing && tuneHear.checked) scheduleTune(t, notes);
}
fretGuide.addEventListener('click', (e) => {
  const cell = e.target.closest('.cell');
  const notes = tuneNotes();
  if (!cell || fixing < 0 || !notes || player?.playing || instrument === 'piano') return;
  const m = INSTRUMENTS[instrument].strings[Number(cell.dataset.s)] + Number(cell.dataset.f);
  notes[fixing].m = foldInto(m, 60, 83); // the tune is kept in the piano's right-hand range
  saveTune(); lastNote = -2; tuneTick(player.position(), true);
  track('melody_edit', { instrument });
});

// "Hear the tune on piano": soft piano-like notes, scheduled a little ahead in step with the song.
let tuneSent = new Set(), tuneSession = 0, tuneVoices = [];
function resetTuneSound() {
  tuneSent = new Set(); tuneSession++;
  for (const o of tuneVoices) { try { o.stop(); } catch { /* done */ } }
  tuneVoices = [];
}
function scheduleTune(t, notes) {
  const ctx = player.ctx;
  for (let k = Math.max(0, notes.findIndex((n) => n.t >= t - 0.02)); k >= 0 && k < notes.length && notes[k].t < t + 0.3; k++) {
    const key = `${tuneSession}:${k}`;
    if (tuneSent.has(key)) continue;
    tuneSent.add(key);
    const n = notes[k], when = ctx.currentTime - player.latency() + Math.max(0, n.t - t), f = 440 * 2 ** ((n.m - 69) / 12); // t is the heard time
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(0.22, when + 0.008);
    g.gain.exponentialRampToValueAtTime(0.06, when + Math.min(0.5, n.d));
    g.gain.exponentialRampToValueAtTime(0.0008, when + n.d + 0.35);
    g.connect(ctx.destination);
    for (const [type, mul, lvl] of [['triangle', 1, 1], ['sine', 2, 0.35], ['sine', 3, 0.12]]) {
      const o = ctx.createOscillator(), og = ctx.createGain();
      o.type = type; o.frequency.value = f * mul; og.gain.value = lvl;
      o.connect(og).connect(g);
      o.start(when); o.stop(when + n.d + 0.4);
      tuneVoices.push(o);
      o.onended = () => { tuneVoices = tuneVoices.filter((x) => x !== o); };
    }
  }
}

// Fixing a wrong note: pause, then tap the right key (or remove the note).
function showFix(t) {
  const notes = tuneNotes();
  const paused = !player?.playing;
  fixing = -1;
  if (notes && paused) {
    fixing = noteAt(notes, t);
    if (fixing < 0) { const prev = notes.findLastIndex((n) => n.t <= t); if (prev >= 0 && t - (notes[prev].t + notes[prev].d) < 0.6) fixing = prev; }
  }
  tuneFix.hidden = fixing < 0;
  pianoHost.classList.toggle('fixing', fixing >= 0);
  if (fixing < 0) return;
  const n = notes[fixing];
  tuneFixText.textContent = instrument === 'piano' ? `Note at ${fmtT(n.t)} is ${noteLabel(n.m)}. Wrong? Tap the right key.` : `Note at ${fmtT(n.t)} is ${NOTE_NAMES[n.m % 12]}. Wrong? Tap the right spot on the neck.`;
  $('tuneUseAi').hidden = n.ai == null || n.ai === n.m;
}
pianoHost.addEventListener('click', (e) => {
  const key = e.target.closest('[data-m]');
  const notes = tuneNotes();
  if (!key || fixing < 0 || !notes || player?.playing) return;
  notes[fixing].m = Number(key.dataset.m);
  saveTune(); lastNote = -2; tuneTick(player.position(), true);
  track('melody_edit', {});
});
$('tuneRemove').addEventListener('click', () => {
  const notes = tuneNotes();
  if (fixing < 0 || !notes) return;
  notes.splice(fixing, 1);
  saveTune(); lastNote = -2; tuneTick(player.position(), true);
});
$('tuneUseAi').addEventListener('click', () => {
  const notes = tuneNotes();
  if (fixing < 0 || !notes) return;
  notes[fixing].m = notes[fixing].ai;
  saveTune(); lastNote = -2; tuneTick(player.position(), true);
});
function saveTune() { if (current?.id && current.created) saveMelody(current.id, current.melody).catch(() => {}); }

async function findTune() {
  const vocals = player?.find('vocals');
  if (!vocals) { tuneStatus.textContent = 'This song has no vocals layer to read the tune from.'; return; }
  const song = current;
  tuneAbort = new AbortController();
  tuneError = '';
  tuneFind.hidden = true;
  tuneStatus.textContent = 'Getting ready…';
  const listening = (f) => { tuneStatus.textContent = `Listening to the singing… ${Math.round(f * 100)}%`; };
  try {
    let notes, model = 'fcpe';
    try {
      // FCPE, made for voice pitch: a one-time 48 MB download.
      notes = await suggestMelodyFcpe(vocals.buffer, {
        signal: tuneAbort.signal, onProgress: listening,
        onDownload: (f) => { tuneStatus.textContent = `Downloading the pitch model (48 MB, only once)… ${Math.round(f * 100)}%`; },
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      // If it can't load or run here, the older note reader still gives a rough tune.
      console.warn('FCPE failed, using Basic Pitch:', err);
      track('melody_fail', { reason: `fcpe: ${String(err?.message || err).slice(0, 100)}` });
      model = 'basic-pitch';
      notes = await suggestMelody(vocals.buffer, { signal: tuneAbort.signal, onProgress: listening });
    }
    if (song !== current) return;
    current.melody = { notes, model };
    saveTune();
    tuneStatus.textContent = notes.length ? `Found ${notes.length} notes. Singing slides between notes, so some may be off: pause and tap a key to fix one.` : 'No clear tune found in the singing.';
    track('melody_done', { notes: notes.length, model });
  } catch (err) {
    if (err?.name !== 'AbortError') { tuneStatus.textContent = tuneError = `Couldn’t read the tune: ${err?.message || err}. Check the connection and try again.`; track('melody_fail', { reason: String(err?.message || err).slice(0, 120) }); }
  } finally {
    tuneAbort = null;
    chordIdx = -2;
    updateChordNow();
  }
}

function openEditor(index, atTime) {
  const c = index >= 0 ? view[index] : null;
  editing = { index, t: c ? c.t : atTime, members: c ? c.members : [], shown: c?.name ?? null };
  chEditAt.textContent = fmt(editing.t);
  chEditName.value = c ? (c.name === NO_CHORD ? '' : c.name) : '';
  chEditAi.textContent = c?.ai ? (c.mine ? `AI suggested ${c.ai}.` : 'Suggested by AI.') : 'Added by you.';
  chRevert.hidden = !c?.ai || !c.mine;
  chRemove.hidden = !c;
  chEdit.hidden = false;
  chEditName.focus();
  chEditName.select();
}
function closeEditor() { editing = null; chEdit.hidden = true; }

function commitChords(list) {
  track('chord_edit');
  list.sort((a, b) => a.t - b.t);
  current.chords = list;
  persistChords();
  closeEditor();
  renderChords();
}

chEdit.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!editing) return;
  const name = tidyChordName(chEditName.value) || NO_CHORD;
  // Saved as shown (e.g. "C" for a C/E in easy chords): keep the detail.
  if (editing.index >= 0 && name === editing.shown) { closeEditor(); return; }
  const list = [...(current.chords || [])];
  // Every saved chord behind the chip takes the new name, so "Use AI’s chord"
  // can still bring each one back.
  if (editing.index >= 0) for (const i of editing.members) list[i] = { ...list[i], name };
  else list.push({ t: +editing.t.toFixed(2), name, ai: null });
  commitChords(list);
});
chRevert.addEventListener('click', () => {
  if (!editing || editing.index < 0) return;
  const list = current.chords
    .map((c, i) => (editing.members.includes(i) ? (c.ai == null ? null : { ...c, name: c.ai }) : c))
    .filter(Boolean);
  commitChords(list);
});
chRemove.addEventListener('click', () => {
  if (!editing || editing.index < 0) return;
  commitChords(current.chords.filter((_, i) => !editing.members.includes(i)));
});
chCancel.addEventListener('click', closeEditor);
chEditName.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeEditor(); } });
chAdd.addEventListener('click', () => { if (player) { player.pause(); openEditor(-1, player.position()); } });
chFind.addEventListener('click', () => {
  if (hasEdits() && !confirmReplace) {
    confirmReplace = true;
    chFind.textContent = 'Replace your changes?';
    chStatus.textContent = 'Suggesting again replaces the chords you changed. Press again to go ahead.';
    return;
  }
  confirmReplace = false;
  closeEditor();
  findChords();
});

function downloadSheet() {
  if (!current?.chords?.length) return;
  const text = chordSheet(current.name, viewChords(), current.audio.duration, fmt, chordStyle);
  saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${current.name} – chords.txt`);
}
chSheet.addEventListener('click', () => { track('sheet_download', { chordStyle }); downloadSheet(); });
showChordStyle();

// ---------- Lyrics ------------------------------------------------------------------
// Two ways in: paste the words (from any lyrics site) and Unmix times them to
// the singing, or let Whisper write them down. Either way the person can fix
// any line: its words, its timing (set to now, nudge), or tap along to re-time
// the whole song. Saved with the song as
//   { lines: [{ t, end, text, orig? }], ai?: [...the AI's own lines], source: 'ai' | 'pasted' | 'edited', language, romanized }
const lyStatus = $('lyStatus'), lyNow = $('lyNow'), lyCur = $('lyCur'), lyNext = $('lyNext'), lyList = $('lyList');
const lyGet = $('lyGet'), lyStop = $('lyStop'), lyLrc = $('lyLrc'), lyPaste = $('lyPaste'), lyFind = $('lyFind');
const lyEdit = $('lyEdit'), lySync = $('lySync'), lyUseAi = $('lyUseAi');
const lySheet = $('lySheet'), lyText = $('lyText'), lySheetLabel = $('lySheetLabel'), lySheetNote = $('lySheetNote'), lySheetCancel = $('lySheetCancel');
const lySyncBox = $('lySyncBox'), lySyncNext = $('lySyncNext'), lySyncTap = $('lySyncTap'), lySyncUndo = $('lySyncUndo'), lySyncDone = $('lySyncDone');
const lySyncPos = $('lySyncPos'), lySyncPlay = $('lySyncPlay');
const LY_HELP = lyStatus.textContent;
const LY_AI = 'Written down by AI, so some words may be wrong. Tap a line to jump there, or Edit to fix it.';
const LY_PASTED = 'Tap a line to jump there. If a line comes in early or late, use Edit or Sync by tapping.';
let lyricsAbort = null, lyricKey = '', lyEditing = false, sheetMode = 'paste', syncAt = -1;

const lyricsOf = (song) => song?.lyrics?.lines;
const aiLinesOf = (song) => song?.lyrics?.ai ?? ((song?.lyrics?.source ?? 'ai') === 'ai' ? song?.lyrics?.lines : null);

function openLyrics() {
  lyricsAbort?.abort();
  lyricsAbort = null;
  lyEditing = false;
  syncAt = -1;
  lySyncBox.hidden = true;
  lySheet.hidden = true;
  renderLyrics();
}

function saveLyricsNow(song = current) {
  saveLyrics(song.id, song.lyrics).catch((err) => console.warn('Could not save lyrics:', err));
}

/** Replace the lines (keeping the AI's version), fix up end times, save and redraw. */
function setLines(lines, source, extra = {}) {
  const song = current;
  const sorted = [...lines].sort((a, b) => a.t - b.t);
  sorted.forEach((l, i) => {
    l.t = Math.max(0, +l.t.toFixed(2));
    const next = sorted[i + 1]?.t ?? song.audio.duration;
    if (!(l.end > l.t) || l.end > next) l.end = +Math.min(next, l.t + Math.max(2, l.text.length * 0.12)).toFixed(2);
  });
  song.lyrics = { ...(song.lyrics || {}), ai: aiLinesOf(song) ?? undefined, ...extra, lines: sorted, source };
  saveLyricsNow(song);
  renderLyrics(true);
}

function renderLyrics(keepStatus = false) {
  const song = current;
  const lines = lyricsOf(song);
  const busy = !!lyricsAbort;
  const syncing = syncAt >= 0;
  lyFind.href = `https://www.google.com/search?q=${encodeURIComponent(`${song?.name ?? ''} lyrics`)}`;
  lyGet.hidden = busy || syncing;
  lyGet.textContent = lines && song.lyrics.source === 'ai' ? 'Get lyrics with AI again' : 'Get lyrics with AI';
  lyStop.hidden = !busy;
  lyPaste.hidden = busy || syncing;
  lyPaste.textContent = lines?.length ? 'Paste other lyrics' : 'Paste lyrics';
  lyFind.hidden = busy || syncing;
  lyEdit.hidden = !lines?.length || busy || syncing;
  lyEdit.textContent = lyEditing ? 'Done editing' : 'Edit';
  lySync.hidden = !lines?.length || busy || syncing || lyEditing;
  lyUseAi.hidden = !(song?.lyrics?.ai?.length && song.lyrics.source !== 'ai') || busy || syncing || lyEditing;
  lyLrc.hidden = !lines?.length || lyEditing;
  if (!keepStatus && !busy) {
    lyStatus.textContent = !lines ? LY_HELP : !lines.length ? 'No words found in the singing.' : song.lyrics.source === 'ai' ? LY_AI : LY_PASTED;
  }
  lyList.textContent = '';
  lyList.classList.toggle('editing', lyEditing);
  if (lyEditing) renderEditRows(lines || []);
  else {
    (lines || []).forEach((l) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.innerHTML = '<small></small><span></span>';
      b.querySelector('small').textContent = fmt(l.t);
      b.querySelector('span').textContent = l.text;
      b.onclick = () => player?.seek(l.t);
      li.append(b);
      lyList.append(li);
    });
  }
  lyricKey = '';
  updateLyricsNow();
  if (lines?.length && !busy && !lyEditing && needsEnglishLetters(lines)) convertSavedLyrics(song);
}

// ---- Editing: words, timing (set to now, nudge ½ s), delete, add.
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
function renderEditRows(lines) {
  lines.forEach((l, i) => {
    const li = document.createElement('li');
    li.className = 'ly-row';
    const tBtn = document.createElement('button');
    tBtn.className = 'ly-t';
    tBtn.textContent = fmtT(l.t);
    tBtn.title = 'Set this line to start now';
    tBtn.setAttribute('aria-label', `Starts at ${fmtT(l.t)}. Set it to the play position`);
    tBtn.onclick = () => editLine(i, { t: player?.position() ?? l.t });
    const minus = document.createElement('button');
    minus.textContent = '−½';
    minus.setAttribute('aria-label', 'Half a second earlier');
    minus.onclick = () => editLine(i, { t: Math.max(0, l.t - 0.5) });
    const plus = document.createElement('button');
    plus.textContent = '+½';
    plus.setAttribute('aria-label', 'Half a second later');
    plus.onclick = () => editLine(i, { t: l.t + 0.5 });
    const input = document.createElement('input');
    input.value = l.text;
    input.setAttribute('aria-label', `Words of line ${i + 1}`);
    input.onfocus = () => player?.seek(l.t);
    input.onchange = () => {
      const text = input.value.replace(/\s+/g, ' ').trim();
      if (!text) editLine(i, null);
      else if (text !== l.text) editLine(i, { text, orig: undefined });
    };
    const del = document.createElement('button');
    del.className = 'ly-del';
    del.textContent = '✕';
    del.setAttribute('aria-label', `Remove line ${i + 1}`);
    del.onclick = () => editLine(i, null);
    li.append(tBtn, minus, plus, input, del);
    lyList.append(li);
  });
  const add = document.createElement('li');
  add.className = 'ly-add';
  const addBtn = document.createElement('button');
  addBtn.className = 'btn btn-outline';
  addBtn.textContent = `Add a line at ${fmt(player?.position() ?? 0)}`;
  addBtn.onclick = () => {
    const t = player?.position() ?? 0;
    setLines([...(lyricsOf(current) || []), { t, text: '…' }], 'edited');
    const rows = lyList.querySelectorAll('.ly-row');
    const k = (lyricsOf(current) || []).findIndex((l) => l.t === +t.toFixed(2) && l.text === '…');
    rows[k]?.querySelector('input')?.select();
  };
  const allBtn = document.createElement('button');
  allBtn.className = 'btn btn-outline';
  allBtn.textContent = 'Edit all the words';
  allBtn.onclick = () => openSheet('all');
  add.append(addBtn, allBtn);
  lyList.append(add);
}

function editLine(i, change) {
  const lines = (lyricsOf(current) || []).map((l) => ({ ...l }));
  if (change === null) lines.splice(i, 1);
  else lines[i] = { ...lines[i], ...change, end: change.t != null ? undefined : lines[i].end };
  setLines(lines, 'edited');
  lyStatus.textContent = 'Saved. Your changes stay with this song.';
}

// ---- Paste (or edit all the words at once).
async function openSheet(mode) {
  sheetMode = mode;
  lySheet.hidden = false;
  lySheetLabel.textContent = mode === 'all' ? 'Edit the words, one line per line' : 'Paste the lyrics, one line per line';
  lySheetNote.textContent = mode === 'all'
    ? 'Change, add or remove lines. If you add or remove lines, Unmix times them again.'
    : `Labels like [Chorus] are dropped and “(x2)” repeats a line. Lyrics with times in them ([01:09.50]) keep those times.${aiLinesOf(current)?.length ? '' : ' To time the others, Unmix sends only the singing to Cloudflare’s AI.'}`;
  if (mode === 'all') lyText.value = (lyricsOf(current) || []).map((l) => l.text).join('\n');
  else {
    lyText.value = '';
    // One tap: fill the box from the clipboard where the browser allows it.
    try {
      const clip = await navigator.clipboard?.readText?.();
      if (clip && clip.trim()) lyText.value = clip.trim();
    } catch { /* not allowed: the person pastes into the box */ }
  }
  lyText.focus();
  if (lyText.value) lyText.setSelectionRange(0, 0);
}

lySheet.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = lyText.value;
  lySheet.hidden = true;
  if (sheetMode === 'all') await editAllWords(text);
  else await usePasted(text);
});
lySheetCancel.addEventListener('click', () => { lySheet.hidden = true; });

async function editAllWords(text) {
  const old = lyricsOf(current) || [];
  const { lines } = parsePasted(text);
  if (!lines.length) { lyStatus.textContent = 'There were no words, so nothing changed.'; return; }
  if (lines.length === old.length) {
    setLines(old.map((l, i) => ({ ...l, text: lines[i].text, orig: l.text === lines[i].text ? l.orig : undefined })), 'edited');
    lyStatus.textContent = 'Saved. Your changes stay with this song.';
    return;
  }
  // Lines were added or removed: time them again (against the AI, or the old timing).
  await timeAndSet(lines, aiLinesOf(current) ?? old);
}

async function usePasted(text) {
  const { lines, timed } = parsePasted(text);
  if (!lines.length) { lyStatus.textContent = 'There were no words to use. Copy the lyrics from a lyrics site, then press Paste lyrics.'; return; }
  const song = current;
  const busy = new AbortController();
  lyricsAbort = busy;
  renderLyrics(true);
  try {
    lyStatus.textContent = 'Reading your lyrics…';
    const english = (await toEnglishLetters(lines.map((l) => ({ t: l.t ?? 0, end: 0, text: l.text })), { signal: busy.signal })).lines;
    if (current !== song) return;
    if (timed) {
      lyricsAbort = null;
      setLines(english.map((l, i) => ({ ...l, t: lines[i].t })), 'pasted');
      lyStatus.textContent = `Your lyrics, with their own timing (${english.length} lines). ${LY_PASTED}`;
      track('lyrics_done', { how: 'pasted_timed', lines: english.length });
      return;
    }
    let ai = aiLinesOf(song);
    if (!ai?.length) {
      lyStatus.textContent = 'Listening to the singing to time your lyrics…';
      const r = await fetchLyrics(player.layers, {
        signal: busy.signal,
        onProgress: (p) => { if (current === song) lyStatus.textContent = `Timing your lyrics to the singing… ${Math.round(p * 100)}%`; },
      });
      if (current !== song) return;
      ai = r.lines;
      song.lyrics = { ...(song.lyrics || {}), ai, language: r.language };
    }
    lyricsAbort = null;
    await timeAndSet(english, ai, 'pasted');
  } catch (err) {
    if (current !== song) return;
    lyricsAbort = null;
    if (busy.signal.aborted) { lyStatus.textContent = 'Stopped.'; renderLyrics(true); return; }
    console.error(err);
    // Can't time them: keep the words, spread evenly, and offer tap-to-sync.
    const d = song.audio.duration;
    setLines(lines.map((l, i) => ({ text: l.text, t: (d * i) / lines.length })), 'pasted');
    lyStatus.textContent = `Your lyrics are in, but they couldn’t be timed (${err?.message || err}). Press Sync by tapping to time them.`;
    track('lyrics_fail', { how: 'pasted', reason: String(err?.message || err).slice(0, 160) });
  } finally {
    if (lyricsAbort === busy) lyricsAbort = null;
    if (current === song) renderLyrics(true);
  }
}

async function timeAndSet(lines, reference, source = 'edited') {
  const { lines: timed, matched } = alignToSinging(lines, reference || [], current.audio.duration);
  setLines(timed, source);
  lyStatus.textContent = matched >= 0.35
    ? `Your lyrics, timed to the singing. ${LY_PASTED}`
    : 'Your lyrics are in, but the singing didn’t match them well, so the timing is a guess. Press Sync by tapping to time them as the song plays.';
  track('lyrics_done', { how: 'pasted', lines: timed.length, matched: Math.round(matched * 100) });
}

// ---- Tap-to-sync: play the song and tap "Now!" as each line starts.
function startSync() {
  const lines = lyricsOf(current);
  if (!player || !lines?.length) return;
  syncAt = 0;
  lyEditing = false;
  lySyncBox.hidden = false;
  player.seek(Math.max(0, lines[0].t - 4));
  if (!player.playing) player.toggle();
  showSyncLine();
  showSyncClock();
  renderLyrics(true);
  lyStatus.textContent = 'Tap Now! the moment each line starts.';
  lySyncTap.focus();
}
function showSyncLine() {
  const lines = lyricsOf(current);
  lySyncNext.textContent = syncAt < lines.length ? `Line ${syncAt + 1} of ${lines.length}: “${lines[syncAt].text}”` : 'That was the last line.';
  lySyncTap.disabled = syncAt >= lines.length;
}
function syncTap() {
  const lines = (lyricsOf(current) || []).map((l) => ({ ...l }));
  if (syncAt < 0 || syncAt >= lines.length) return;
  const t = Math.max(0, player.position() - 0.15);   // allow for reaction time
  lines[syncAt].t = t;
  // Keep later lines after this one until they're tapped.
  for (let k = syncAt + 1; k < lines.length; k++) if (lines[k].t <= t) lines[k].t = t + 0.5 * (k - syncAt);
  lines.forEach((l) => { l.end = undefined; });
  current.lyrics = { ...current.lyrics, lines };
  syncAt++;
  setLines(lines, 'edited');
  showSyncLine();
  if (syncAt >= lines.length) finishSync();
}
function finishSync() {
  syncAt = -1;
  lySyncBox.hidden = true;
  if (player?.playing) player.toggle();
  renderLyrics(true);
  lyStatus.textContent = 'Timing saved. Tap a line to check it, or Edit to fine-tune one.';
}
// Fine control inside the sync box. Going back past lines already tapped
// makes them the next to tap again, so a missed tap is easy to redo.
function syncSeek(delta) {
  if (!player) return;
  const t = Math.max(0, Math.min(player.duration, player.position() + delta));
  player.seek(t);
  const lines = lyricsOf(current) || [];
  if (delta < 0) while (syncAt > 0 && lines[syncAt - 1].t >= t) syncAt--;
  showSyncLine();
  showSyncClock();
}
function syncPlayPause() {
  player?.toggle();
  showSyncClock();
}
function showSyncClock() {
  if (syncAt < 0 || !player) return;
  lySyncPos.textContent = fmtT(player.position());
  lySyncPlay.textContent = player.playing ? 'Pause' : 'Play';
  lySyncPlay.setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
}
$('lySyncB5').addEventListener('click', () => syncSeek(-5));
$('lySyncB1').addEventListener('click', () => syncSeek(-0.5));
$('lySyncF1').addEventListener('click', () => syncSeek(0.5));
$('lySyncF5').addEventListener('click', () => syncSeek(5));
lySyncPlay.addEventListener('click', syncPlayPause);
lySync.addEventListener('click', startSync);
lySyncTap.addEventListener('click', syncTap);
lySyncDone.addEventListener('click', finishSync);
lySyncUndo.addEventListener('click', () => {
  if (syncAt <= 0) return;
  syncAt--;
  player.seek(Math.max(0, (lyricsOf(current)[syncAt].t) - 3));
  showSyncLine();
  showSyncClock();
});
document.addEventListener('keydown', (e) => {
  if (syncAt < 0 || e.target.closest('input, textarea')) return;
  const step = e.shiftKey ? 5 : 0.5;
  const act = { Space: syncTap, KeyP: syncPlayPause, KeyK: syncPlayPause, ArrowLeft: () => syncSeek(-step), ArrowRight: () => syncSeek(step) }[e.code];
  if (!act) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  act();
}, true);

// Lyrics saved before they came in English letters (or where the AI step
// failed) are converted when the song is opened: only the text is sent.
let converting = null;
async function convertSavedLyrics(song) {
  if (converting === song) return;
  converting = song;
  lyStatus.textContent = 'Writing the lyrics in English letters…';
  try {
    const r = await toEnglishLetters(song.lyrics.lines);
    song.lyrics = { ...song.lyrics, lines: r.lines, romanized: r.romanized };
    if ((song.lyrics.source ?? 'ai') === 'ai') song.lyrics.ai = r.lines;
    saveLyricsNow(song);
  } catch (err) {
    console.warn('Could not convert lyrics:', err);
  } finally {
    if (current === song) renderLyrics();
    converting = song;   // don't retry until the song is opened again
  }
}

function updateLyricsNow() {
  showSyncClock();
  const lines = lyricsOf(current);
  if (!player || !lines?.length) { lyNow.hidden = true; return; }
  lyNow.hidden = false;
  const t = player.position() + 0.15;
  let lo = 0, hi = lines.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].t <= t) { i = m; lo = m + 1; } else hi = m - 1; }
  // Between lines (a long gap after one ends) show a rest, then the next line.
  const resting = i < 0 || t > lines[i].end + 2;
  const key = `${i}${resting}${lyEditing}`;
  if (key === lyricKey) return;
  lyricKey = key;
  lyCur.textContent = resting ? '♪' : lines[i].text;
  lyNext.textContent = lines[i + 1]?.text ?? '';
  const items = lyList.querySelectorAll(lyEditing ? '.ly-row' : 'button');
  items.forEach((el, k) => el.classList.toggle('now', k === i && !resting));
  if (lyEditing) return;   // don't scroll under someone's fingers
  const el = items[Math.max(0, i)];
  if (el) lyList.scrollTop = el.offsetTop - lyList.offsetTop - lyList.clientHeight / 2 + el.offsetHeight / 2;
}

async function getLyrics() {
  if (!player || lyricsAbort) return;
  const song = current;
  lyricsAbort = new AbortController();
  const { signal } = lyricsAbort;
  renderLyrics(true);
  lyStatus.textContent = 'Listening to the singing…';
  const t0 = performance.now();
  try {
    const r = await fetchLyrics(player.layers, {
      signal,
      onProgress: (p) => { if (current === song) lyStatus.textContent = `Writing down the lyrics… ${Math.round(p * 100)}%`; },
    });
    if (current !== song) return;
    song.lyrics = { lines: r.lines, ai: r.lines, source: 'ai', language: r.language, romanized: r.romanized, made: Date.now() };
    saveLyricsNow(song);
    track('lyrics_done', { how: 'ai', lines: r.lines.length, language: r.language, sentSec: r.sentSeconds, tookSec: Math.round((performance.now() - t0) / 1000), audioSec: song.audio.duration });
    lyStatus.textContent = r.lines.length ? LY_AI : 'No words found in the singing.';
  } catch (err) {
    if (current !== song) return;
    if (signal.aborted) { lyStatus.textContent = 'Stopped.'; return; }
    console.error(err);
    track('lyrics_fail', { how: 'ai', reason: String(err?.message || err).slice(0, 160) });
    lyStatus.textContent = `Couldn’t get the lyrics. ${err?.message || ''}`.trim();
  } finally {
    if (lyricsAbort?.signal === signal) lyricsAbort = null;
    if (current === song) renderLyrics(true);
  }
}

lyGet.addEventListener('click', getLyrics);
lyStop.addEventListener('click', () => lyricsAbort?.abort());
lyPaste.addEventListener('click', () => openSheet('paste'));
lyEdit.addEventListener('click', () => { lyEditing = !lyEditing; renderLyrics(true); if (!lyEditing) renderLyrics(); });
lyUseAi.addEventListener('click', () => {
  const ai = current?.lyrics?.ai;
  if (!ai?.length) return;
  setLines(ai.map((l) => ({ ...l })), 'ai');
  lyStatus.textContent = LY_AI;
});
lyLrc.addEventListener('click', () => {
  const lines = lyricsOf(current);
  if (!lines?.length) return;
  saveBlob(new Blob([lrcFile(current.name, lines)], { type: 'text/plain' }), `${current.name} – lyrics.lrc`);
});

function fmtLeft(sec) {
  sec = Math.max(1, Math.round(sec));
  return sec < 90 ? `${sec} second${sec === 1 ? '' : 's'}` : `${Math.round(sec / 60)} minutes`;
}

setupRecording({ getPlayer: () => player, getSong: () => current, drawAll, setVoiceRow, downloadMix, saveBlob, statsEl });
setupAbout();
