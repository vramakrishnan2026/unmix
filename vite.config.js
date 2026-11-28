import { defineConfig } from 'vite';

// onnxruntime-web references its .wasm/.mjs runtime files, so Vite would
// bundle them. The .wasm alone is ~26 MB, over Cloudflare's 25 MiB per-file
// limit, and the page loads them from jsDelivr instead (wasmPaths in main.js).
const stripOrtAssets = {
  name: 'strip-ort-assets',
  apply: 'build',
  generateBundle(_, bundle) {
    for (const key of Object.keys(bundle)) {
      if (/ort-.*\.(wasm|mjs)$/.test(key)) delete bundle[key];
    }
  },
};

export default defineConfig({
  root: 'web',
  plugins: [stripOrtAssets],
  // unblend starts its workers with new Worker(new URL(...)); excluding it
  // from pre-bundling keeps those worker URLs intact.
  optimizeDeps: { exclude: ['unblend'] },
  worker: { format: 'es' },
  build: {
    target: 'esnext',
    outDir: '../dist',
    emptyOutDir: true,
  },
});
