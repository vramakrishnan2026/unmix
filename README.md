# Unmix

Free web app that splits a song into instrument tracks (drums, bass, vocals, guitar, piano, other) so a musician can mute their own part and play along. Separation runs entirely in the user's browser; nothing is uploaded.

## How it fits together

- **Page** (`web/`): plain HTML/JS, bundled by Vite into `dist/`.
- **Separation**: the [unblend](https://github.com/Ryan5453/unblend) browser library (MIT), with onnxruntime-web on WebGPU, falling back to WebAssembly. ORT's `.wasm` files load from jsDelivr (version must match unblend's: 1.26.0).
- **Model**: `htdemucs_6s_fp16.onnx` (6 stems, 55,845,005 bytes) in the Hugging Face repo [UnMix2026/unmix-model](https://huggingface.co/UnMix2026/unmix-model). Hugging Face refuses browser (CORS) requests from `*.workers.dev` pages, so the Worker (`src/worker.js`) passes it through at `/hf/<file>.onnx`. The page saves it in Cache Storage after the first download.
- **Hosting**: Cloudflare Workers, deployed on every push to `main`.
  - Build command: `npm install && npm run build`
  - Deploy command: `npx wrangler deploy`

## Notes

- The GitHub account's "Cloudflare Workers and Pages" app must include this repo under Repository access, or pushes won't trigger builds.
- Model weights are not covered by unblend's MIT licence (HTDemucs weights are released by Meta without an explicit licence).
