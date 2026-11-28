import { Separator, MODEL_ARTIFACTS, SAMPLE_RATE } from 'unblend';

// ---- Settings -------------------------------------------------------------
const MODEL = 'htdemucs_6s';
const PRECISION = 'fp16';
// Hugging Face refuses browser requests from *.workers.dev pages, so the
// model comes through our own Worker (src/worker.js), from UnMix2026/unmix-model.
const MODEL_PATH = '/hf/htdemucs_6s_fp16.onnx';
const MODEL_BYTES = MODEL_ARTIFACTS[MODEL][PRECISION].sizeBytes; // 55,845,005
const MODEL_CACHE = 'unmix-models-v1';
// Must match the onnxruntime-web version unblend depends on (1.26.0).
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';
const QUICK_SECONDS = 30;

// ---- Elements -------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const fileInput = $('file'), fileLabel = $('fileLabel'), quickBox = $('quick');
const goBtn = $('go'), progressWrap = $('progressWrap'), bar = $('bar'), statusEl = $('status');
const mixerEl = $('mixer'), stemsEl = $('stems'), statsEl = $('stats');
const playBtn = $('play'), stopBtn = $('stop'), seek = $('seek'), timeEl = $('time');

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}
const mb = (n) => (n / 1048576).toFixed(1);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ---- Model: download once, keep in the browser ----------------------------
let separator = null;

async function getModelBlobUrl() {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* no Cache Storage: download every time */ }
  const key = new URL(MODEL_PATH, location.href).href;

  if (cache) {
    const hit = await cache.match(key);
    if (hit) {
      const blob = await hit.blob();
      if (blob.size === MODEL_BYTES) {
        setStatus('Model found in your browser – no download needed.');
        return URL.createObjectURL(blob);
      }
      await cache.delete(key);
    }
  }

  setStatus('Downloading the separation model (one time, ~53 MB)…');
  const res = await fetch(MODEL_PATH);
  if (!res.ok) throw new Error(`Model download failed: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    bar.value = got / MODEL_BYTES;
    setStatus(`Downloading the separation model: ${mb(got)} of ${mb(MODEL_BYTES)} MB`);
  }
  if (got !== MODEL_BYTES) throw new Error(`Model download incomplete (${got} of ${MODEL_BYTES} bytes). Please try again.`);
  const blob = new Blob(parts, { type: 'application/octet-stream' });
  if (cache) {
    try { await cache.put(key, new Response(blob)); }
    catch (e) { console.warn('Could not save the model in the browser:', e); }
  }
  return URL.createObjectURL(blob);
}

// HTDemucs 6-stem binds a ~231 MB GPU buffer (seen on a phone:
// "Binding size (231211008) … larger than the maximum storage buffer binding
// size (134217728)"). Phones often allow only 128 MB, and unblend doesn't
// check, so we decide up front and use the CPU (WebAssembly) there.
const GPU_BUFFER_NEEDED = 231211008;
let forceCpu = false;

async function gpuCanRunModel() {
  try {
    if (!navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return !!adapter && adapter.limits.maxStorageBufferBindingSize >= GPU_BUFFER_NEEDED;
  } catch {
    return false;
  }
}

async function ensureSeparator() {
  if (separator) return separator;
  const backend = !forceCpu && await gpuCanRunModel() ? 'webgpu' : 'wasm';
  const url = await getModelBlobUrl();
  try {
    setStatus(backend === 'webgpu'
      ? 'Preparing the model…'
      : 'Preparing the model… (this device’s graphics chip can’t run it, so it will use the slower CPU mode)');
    bar.removeAttribute('value'); // indeterminate while ORT compiles
    separator = await Separator.load(MODEL, {
      backend,
      precision: PRECISION,
      modelUrl: url,
      wasmPaths: ORT_WASM,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
  return separator;
}

const isGpuError = (err) => /webgpu/i.test(String(err?.message || err));

// ---- Audio in -------------------------------------------------------------
async function decodeFile(file, quick) {
  // Decoding in a 44.1 kHz context resamples the song to what the model needs.
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  let buf;
  try { buf = await ctx.decodeAudioData(await file.arrayBuffer()); }
  finally { await ctx.close(); }
  if (!quick || buf.duration <= QUICK_SECONDS) return buf;
  const len = QUICK_SECONDS * SAMPLE_RATE;
  const cut = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: len, sampleRate: SAMPLE_RATE });
  for (let c = 0; c < buf.numberOfChannels; c++) cut.copyToChannel(buf.getChannelData(c).subarray(0, len), c);
  return cut;
}

// Interleaved [L0, R0, L1, R1, …] → stereo AudioBuffer
function toAudioBuffer(interleaved) {
  const frames = interleaved.length / 2;
  const out = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: SAMPLE_RATE });
  const L = out.getChannelData(0), R = out.getChannelData(1);
  for (let i = 0, j = 0; i < frames; i++, j += 2) { L[i] = interleaved[j]; R[i] = interleaved[j + 1]; }
  return out;
}

// ---- Split ----------------------------------------------------------------
fileInput.addEventListener('change', () => {
  const f = fileInput.files[0];
  fileLabel.textContent = f ? f.name : 'Choose a song (MP3, WAV, M4A, FLAC…)';
  goBtn.disabled = !f;
});

goBtn.addEventListener('click', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  goBtn.disabled = true;
  fileInput.disabled = true;
  progressWrap.hidden = false;
  bar.value = 0;
  stopPlayback();
  try {
    setStatus('Reading the song…');
    const audio = await decodeFile(file, quickBox.checked);

    const run = async () => {
      const sep = await ensureSeparator();
      setStatus('Splitting…');
      bar.value = 0;
      const mode = sep.backend === 'webgpu' ? '' : ' – CPU mode, this can take a few minutes';
      return sep.separate(audio, {
        onProgress: (p) => {
          bar.value = p.fraction;
          setStatus(`Splitting: part ${Math.min(p.segIdx, p.totalSegs)} of ${p.totalSegs} (${Math.round(p.fraction * 100)}%)${mode}`);
        },
      });
    };

    const t0 = performance.now();
    let result;
    try {
      result = await run();
    } catch (err) {
      // A graphics-chip failure invalidates the separator; retry once on the CPU.
      if (!isGpuError(err) || forceCpu) throw err;
      console.warn('WebGPU failed, retrying on CPU:', err);
      try { await separator?.unload(); } catch { /* ignore */ }
      separator = null;
      forceCpu = true;
      result = await run();
    }
    const sep = separator;
    const secs = ((performance.now() - t0) / 1000).toFixed(1);

    buildMixer(result.stems);
    bar.value = 1;
    setStatus(`Done in ${secs} s.`);
    statsEl.textContent = `${fmt(audio.duration)} of audio · ${result.numSegments} parts · ${secs} s · running on ${sep.backend === 'webgpu' ? 'graphics chip (WebGPU)' : 'CPU (WebAssembly)'}`;
  } catch (err) {
    console.error(err);
    setStatus('Something went wrong: ' + (err?.message || err), true);
    // A failed separation can leave the separator unusable; start fresh next time.
    try { await separator?.unload(); } catch { /* ignore */ }
    separator = null;
  } finally {
    goBtn.disabled = !fileInput.files[0];
    fileInput.disabled = false;
  }
});

// ---- Mixer & playback -----------------------------------------------------
let playCtx = null;
let tracks = [];          // { name, buffer, gain, source, muted, soloed, vol, row }
let duration = 0;
let startedAt = 0;        // playCtx.currentTime when playback (re)started
let offset = 0;           // song position (s) at startedAt
let playing = false;
let raf = 0;

function buildMixer(stems) {
  stopPlayback();
  playCtx ??= new AudioContext();
  stemsEl.textContent = '';
  tracks = Object.entries(stems).map(([name, data]) => {
    const buffer = toAudioBuffer(data);
    const gain = playCtx.createGain();
    gain.connect(playCtx.destination);
    const t = { name, buffer, gain, source: null, muted: false, soloed: false, vol: 1 };

    const row = document.createElement('div');
    row.className = 'stem';
    const label = Object.assign(document.createElement('span'), { className: 'name', textContent: name });
    const muteBtn = Object.assign(document.createElement('button'), { className: 'mute', textContent: 'Mute' });
    const soloBtn = Object.assign(document.createElement('button'), { className: 'solo', textContent: 'Solo' });
    const vol = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 1.5, step: 0.01, value: 1 });
    muteBtn.onclick = () => { t.muted = !t.muted; muteBtn.classList.toggle('on', t.muted); applyGains(); };
    soloBtn.onclick = () => { t.soloed = !t.soloed; soloBtn.classList.toggle('on', t.soloed); applyGains(); };
    vol.oninput = () => { t.vol = Number(vol.value); applyGains(); };
    // How much is in this track overall (dB scale), so empty tracks are obvious.
    t.rms = rms(data);
    const level = Object.assign(document.createElement('div'), { className: 'level' });
    const fill = document.createElement('i');
    const db = 20 * Math.log10(t.rms + 1e-9);
    fill.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
    level.title = `${db.toFixed(1)} dB`;
    level.append(fill);
    row.append(label, muteBtn, soloBtn, vol, level);
    stemsEl.append(row);
    t.row = row;
    return t;
  });
  duration = tracks[0]?.buffer.duration ?? 0;
  offset = 0;
  seek.max = duration;
  seek.value = 0;
  applyGains();
  updateTime();
  mixerEl.hidden = false;
}

function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

function applyGains() {
  const anySolo = tracks.some((t) => t.soloed);
  for (const t of tracks) {
    const audible = !t.muted && (!anySolo || t.soloed);
    t.gain.gain.value = audible ? t.vol : 0;
    t.row.classList.toggle('silent', !audible);
  }
}

function position() {
  return playing ? Math.min(duration, offset + playCtx.currentTime - startedAt) : offset;
}

function startPlayback() {
  if (!tracks.length) return;
  if (playCtx.state === 'suspended') playCtx.resume();
  if (offset >= duration) offset = 0;
  const when = playCtx.currentTime + 0.05; // same start time for every track keeps them in sync
  for (const t of tracks) {
    const src = playCtx.createBufferSource();
    src.buffer = t.buffer;
    src.connect(t.gain);
    src.start(when, offset);
    t.source = src;
  }
  tracks[0].source.onended = () => { if (playing && position() >= duration - 0.05) { stopPlayback(); offset = 0; updateTime(); } };
  startedAt = when;
  playing = true;
  playBtn.textContent = '❚❚ Pause';
  tick();
}

function stopSources() {
  for (const t of tracks) {
    if (t.source) { t.source.onended = null; try { t.source.stop(); } catch { /* already stopped */ } t.source = null; }
  }
}

function pausePlayback() {
  if (!playing) return;
  offset = position();
  stopSources();
  playing = false;
  playBtn.textContent = '▶ Play';
  cancelAnimationFrame(raf);
  updateTime();
}

function stopPlayback() {
  stopSources();
  playing = false;
  offset = 0;
  playBtn.textContent = '▶ Play';
  cancelAnimationFrame(raf);
  if (tracks.length) updateTime();
}

function updateTime() {
  const p = position();
  seek.value = p;
  timeEl.textContent = `${fmt(p)} / ${fmt(duration)}`;
}

function tick() {
  updateTime();
  if (playing) raf = requestAnimationFrame(tick);
}

playBtn.onclick = () => (playing ? pausePlayback() : startPlayback());
stopBtn.onclick = () => stopPlayback();
seek.oninput = () => {
  const wasPlaying = playing;
  if (playing) { stopSources(); playing = false; cancelAnimationFrame(raf); }
  offset = Number(seek.value);
  updateTime();
  if (wasPlaying) startPlayback();
};
