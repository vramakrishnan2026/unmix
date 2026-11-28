// Unmix Worker.
// Static files in ./dist are served automatically. Requests that don't match
// a static file come here. /hf/<file> passes a model file through from
// Hugging Face, because Hugging Face refuses browser (CORS) requests from
// *.workers.dev pages.

// Each allowed file and where to fetch it, in order: our own repo first,
// then (for the high-quality model) unblend's copy at a fixed revision.
const UNBLEND = 'https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd';
const OURS = 'https://huggingface.co/UnMix2026/unmix-model/resolve/main';
const FILES = {
  'htdemucs_6s_fp16.onnx': [`${OURS}/htdemucs_6s_fp16.onnx`],
  'bs_roformer_sw_fp16.onnx': [`${OURS}/bs_roformer_sw_fp16.onnx`, `${UNBLEND}/bs_roformer_sw_fp16.onnx`],
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/hf/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      const sources = FILES[url.pathname.slice('/hf/'.length)];
      if (!sources) return new Response('Not found', { status: 404 });

      let upstream = null;
      for (const src of sources) {
        upstream = await fetch(src, { method: request.method });
        if (upstream.ok) break;
      }
      if (!upstream.ok) {
        return new Response(`Model fetch failed: HTTP ${upstream.status}`, { status: 502 });
      }

      const headers = new Headers();
      headers.set('content-type', 'application/octet-stream');
      const len = upstream.headers.get('content-length');
      if (len) headers.set('content-length', len);
      headers.set('cache-control', 'public, max-age=604800');
      return new Response(upstream.body, { status: 200, headers });
    }

    return env.ASSETS.fetch(request);
  },
};
