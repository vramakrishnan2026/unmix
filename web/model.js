// Loading the separation model: download once, keep it in the browser, and
// pick the graphics chip (WebGPU) or the CPU (WebAssembly).
import { Separator, MODEL_ARTIFACTS } from 'unblend';

export const MODEL = 'htdemucs_6s';
const PRECISION = 'fp16';
// Hugging Face refuses browser requests from *.workers.dev pages, so the
// model comes through our own Worker (src/worker.js), from UnMix2026/unmix-model.
const MODEL_PATH = '/hf/htdemucs_6s_fp16.onnx';
export const MODEL_BYTES = MODEL_ARTIFACTS[MODEL][PRECISION].sizeBytes; // 55,845,005
const MODEL_CACHE = 'unmix-models-v1';
// Must match the onnxruntime-web version unblend depends on (1.26.0).
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';

// HTDemucs 6-stem binds a ~231 MB GPU buffer (seen on a phone:
// "Binding size (231211008) … larger than the maximum storage buffer binding
// size (134217728)"). unblend doesn't check this, so we decide up front.
const GPU_BUFFER_NEEDED = 231211008;

async function gpuCanRunModel() {
  try {
    if (!navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return !!adapter && adapter.limits.maxStorageBufferBindingSize >= GPU_BUFFER_NEEDED;
  } catch {
    return false;
  }
}

/** Returns a blob: URL for the model, downloading it only the first time. */
async function getModelBlobUrl(onDownload, signal) {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* no Cache Storage: download every time */ }
  const key = new URL(MODEL_PATH, location.href).href;

  if (cache) {
    const hit = await cache.match(key);
    if (hit) {
      const blob = await hit.blob();
      if (blob.size === MODEL_BYTES) return URL.createObjectURL(blob);
      await cache.delete(key);
    }
  }

  const res = await fetch(MODEL_PATH, { signal });
  if (!res.ok) throw new Error(`The model download failed (HTTP ${res.status}). Check your connection and try again.`);
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onDownload(got, MODEL_BYTES);
  }
  if (got !== MODEL_BYTES) throw new Error('The model download stopped part-way. Check your connection and try again.');
  const blob = new Blob(parts, { type: 'application/octet-stream' });
  if (cache) {
    try { await cache.put(key, new Response(blob)); }
    catch (e) { console.warn('Could not save the model in the browser:', e); }
  }
  return URL.createObjectURL(blob);
}

/**
 * Loads a Separator. `forceCpu` skips the graphics chip.
 * onStage(stage, detail): 'download' (got, total) | 'prepare' ({ backend }).
 */
export async function loadSeparator({ forceCpu = false, onStage = () => {}, signal } = {}) {
  const backend = !forceCpu && await gpuCanRunModel() ? 'webgpu' : 'wasm';
  const url = await getModelBlobUrl((got, total) => onStage('download', { got, total }), signal);
  try {
    onStage('prepare', { backend });
    return await Separator.load(MODEL, {
      backend,
      precision: PRECISION,
      modelUrl: url,
      wasmPaths: ORT_WASM,
      signal,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const isGpuError = (err) => /webgpu/i.test(String(err?.message || err));
