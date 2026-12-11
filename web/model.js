// Loading separation models: download once, keep them in the browser, and
// pick the graphics chip (WebGPU) or the CPU (WebAssembly).
import { Separator, MODEL_ARTIFACTS } from 'unblend';

// Quality levels the app offers. "careful" reuses the standard model with
// extra shifted passes (the Demucs "shift trick"), so it needs no download.
export const QUALITY = {
  standard: { model: 'htdemucs_6s', file: 'htdemucs_6s_fp16.onnx', shifts: 1, label: 'Standard' },
  careful: { model: 'htdemucs_6s', file: 'htdemucs_6s_fp16.onnx', shifts: 3, label: 'Careful' },
  high: { model: 'bs_roformer_sw', file: 'bs_roformer_sw_fp16.onnx', shifts: 1, label: 'High quality', gpuOnly: true },
  // MVSep's free 53-instrument model (ZFTurbo / MVSep, MIT), cut down to our
  // six layers. Exported with the same STFT, chunk length and layer order as
  // BS-RoFormer SW, so unblend runs it through that model's pipeline.
  // The file is 178 MB, over Cloudflare's 25 MiB per-file limit, so the site
  // serves it in pieces (web/public/models/mvsep6-v2) and the browser joins them.
  mvsep: {
    model: 'bs_roformer_sw', file: 'mvsep_mega6_v2_fp16.onnx', shifts: 1, label: 'MVSep', gpuOnly: true,
    bytes: 177753764,
    sha256: '785ada3a122c1a4119a2ad4f93230295f67bcdf1f5f1c075fc0f98fb1ac53737',
    parts: Array.from({ length: 8 }, (_, i) => `/models/mvsep6-v2/part${i}.bin`),
  },
};
export const modelBytes = (q) => QUALITY[q].bytes ?? MODEL_ARTIFACTS[QUALITY[q].model].fp16.sizeBytes;

const MODEL_CACHE = 'unmix-models-v1';
// Model files that were replaced: free the space they took on this device.
const RETIRED = ['mvsep_mega6_fp16.onnx'];
globalThis.caches?.open(MODEL_CACHE)
  .then((cache) => Promise.all(RETIRED.map((f) => cache.delete(new URL(`/hf/${f}`, location.href).href))))
  .catch(() => { /* no Cache Storage */ });
// Must match the onnxruntime-web version unblend depends on (1.26.0).
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';

// HTDemucs 6-stem binds a ~231 MB GPU buffer (seen on a phone:
// "Binding size (231211008) … larger than the maximum storage buffer binding
// size (134217728)"). unblend doesn't check this, so we decide up front.
const GPU_BUFFER_NEEDED = 231211008;

async function gpuInfo() {
  try {
    if (!navigator.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    return {
      bigBuffers: adapter.limits.maxStorageBufferBindingSize >= GPU_BUFFER_NEEDED,
      f16: adapter.features.has('shader-f16'),
    };
  } catch {
    return null;
  }
}

/** Can this device run the high-quality model? Returns { ok, reason }. */
export async function highQualitySupport() {
  const gpu = await gpuInfo();
  if (!gpu) return { ok: false, reason: 'High quality needs a laptop or desktop graphics chip (WebGPU), which this browser doesn’t offer.' };
  if (!gpu.bigBuffers || !gpu.f16) return { ok: false, reason: 'This device’s graphics chip can’t run the high-quality model. Try a laptop or desktop.' };
  return { ok: true };
}

/** Returns a blob: URL for a model file, downloading it only the first time. */
async function getModelBlobUrl(file, bytes, onDownload, signal, { pieces = null, sha256 = null } = {}) {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* no Cache Storage: download every time */ }
  const key = new URL(`/hf/${file}`, location.href).href;

  if (cache) {
    const hit = await cache.match(key);
    if (hit) {
      const blob = await hit.blob();
      if (blob.size === bytes) return URL.createObjectURL(blob);
      await cache.delete(key);
    }
  }

  const parts = [];
  let got = 0;
  for (const url of pieces || [`/hf/${file}`]) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`The model download failed (HTTP ${res.status}). Check your connection and try again.`);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      onDownload(got, bytes);
    }
  }
  if (got !== bytes) throw new Error('The model download stopped part-way. Check your connection and try again.');
  const blob = new Blob(parts, { type: 'application/octet-stream' });
  // A model joined from pieces is checked as a whole, so a stale or mixed-up
  // piece can never reach the graphics chip.
  if (sha256) {
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hash !== sha256) throw new Error('The model download was damaged. Try again.');
  }
  if (cache) {
    try { await cache.put(key, new Response(blob)); }
    catch (e) { console.warn('Could not save the model in the browser:', e); }
  }
  return URL.createObjectURL(blob);
}

/** Is a model already saved in this browser? */
export async function isModelSaved(quality) {
  try {
    const cache = await caches.open(MODEL_CACHE);
    return !!(await cache.match(new URL(`/hf/${QUALITY[quality].file}`, location.href).href));
  } catch { return false; }
}

/**
 * Loads a Separator for a quality level. `forceCpu` skips the graphics chip.
 * onStage(stage, detail): 'download' ({ got, total }) | 'prepare' ({ backend }).
 */
export async function loadSeparator(quality, { forceCpu = false, onStage = () => {}, signal } = {}) {
  const q = QUALITY[quality];
  const gpu = await gpuInfo();
  const backend = q.gpuOnly ? 'webgpu' : (!forceCpu && gpu?.bigBuffers ? 'webgpu' : 'wasm');
  const url = await getModelBlobUrl(q.file, modelBytes(quality), (got, total) => onStage('download', { got, total }), signal,
    { pieces: q.parts, sha256: q.sha256 });
  try {
    onStage('prepare', { backend });
    return await Separator.load(q.model, {
      backend,
      precision: 'fp16',
      modelUrl: url,
      wasmPaths: ORT_WASM,
      signal,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const isGpuError = (err) => /webgpu/i.test(String(err?.message || err));
