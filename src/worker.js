// Unmix Worker.
// Static files in ./public are served automatically. Requests that don't match
// a static file come here. /hf/<file> passes a model file through from our
// Hugging Face repo, because Hugging Face refuses browser (CORS) requests from
// *.workers.dev pages.

const HF_REPO = "UnMix2026/unmix-model";
const ALLOWED_FILE = /^[A-Za-z0-9_.-]+\.onnx$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/hf/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405 });
      }
      const file = url.pathname.slice("/hf/".length);
      if (!ALLOWED_FILE.test(file)) {
        return new Response("Not found", { status: 404 });
      }

      const upstream = await fetch(
        `https://huggingface.co/${HF_REPO}/resolve/main/${file}`,
        { method: request.method }
      );
      if (!upstream.ok) {
        return new Response(`Model fetch failed: HTTP ${upstream.status}`, { status: 502 });
      }

      const headers = new Headers();
      headers.set("content-type", "application/octet-stream");
      const len = upstream.headers.get("content-length");
      if (len) headers.set("content-length", len);
      // The file never changes under this name, so browsers may keep it.
      headers.set("cache-control", "public, max-age=604800");
      return new Response(upstream.body, { status: 200, headers });
    }

    return env.ASSETS.fetch(request);
  },
};
