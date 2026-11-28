# Unmix

Free web app that splits a song into instrument tracks (vocals, drums, bass, guitar, piano, other) so a musician can mute their own part and play along.

- Separation runs entirely in the user's browser (ONNX Runtime Web, WebGPU with CPU fallback).
- Model: `htdemucs_6s_fp16.onnx`, hosted at https://huggingface.co/UnMix2026/unmix-model
- Hosting: Cloudflare Workers static assets (`wrangler.jsonc` serves `./public`).

## Current status

`public/index.html` is a model loading test page: it downloads the model, caches it in the browser, and loads it.
