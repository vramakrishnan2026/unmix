# Unmix

Free web app that splits a song into instrument tracks (drums, bass, vocals, guitar, piano, other) so a musician can mute their own part and play along. Separation runs entirely in the user's browser; nothing is uploaded.

## How it fits together

- **Page** (`web/`): plain HTML/JS, bundled by Vite into `dist/`.
- **Separation**: the [unblend](https://github.com/Ryan5453/unblend) browser library (MIT), with onnxruntime-web on WebGPU, falling back to WebAssembly. ORT's `.wasm` files load from jsDelivr (version must match unblend's: 1.26.0).
- **Model**: `htdemucs_6s_fp16.onnx` (6 stems, 55,845,005 bytes) in the Hugging Face repo [UnMix2026/unmix-model](https://huggingface.co/UnMix2026/unmix-model). Hugging Face refuses browser (CORS) requests from `*.workers.dev` pages, so the Worker (`src/worker.js`) passes it through at `/hf/<file>.onnx`. The page saves it in Cache Storage after the first download.
- **Hosting**: Cloudflare Workers, deployed on every push to `main`.
  - Build command: `npm install && npm run build`
  - Deploy command: `npx wrangler deploy`

## Chrome extension (private preview)

A Manifest V3 extension lives in `extension/`. It opens the existing Unmix app in a normal browser tab, so the six-stem engine, WebGPU/WASM runtime, model cache, IndexedDB song library, mixer and chord workflow remain in the same top-level browser environment as the existing web app.

The popup detects YouTube page metadata (title, URL and video ID) and passes that metadata to the app when opening it. The provider adapter is isolated in `extension/providers/youtube.js` for a future authorised integration. It is metadata-only: it does not download, capture, intercept or process YouTube audio. The extension requests only the `activeTab` permission and does not inject scripts into pages.

See [extension/README.md](extension/README.md) for unpacked installation instructions. The existing PWA is unchanged.

## Quality levels and saved songs

- **Standard:** HTDemucs 6-stem, one pass.
- **Careful:** same model, `shifts: 3` (three shifted passes averaged); about 3× the time, no download.
- **High quality:** BS-RoFormer SW fp16 (351 MB), WebGPU only. Served from our Hugging Face repo if uploaded there, otherwise from unblend's copy at a fixed revision. Licence is unclear: the unblend model card says CC-BY-NC-SA-4.0, the library code marks it "unlicensed". Check before promoting it publicly.
- **Your songs:** every split is saved in the browser (IndexedDB, 16-bit audio: the original plus six layers) and listed on the first screen.

## Free songs (Jamendo)

The first screen lists Creative Commons tracks from Jamendo (app "Unmix", non-commercial, Client ID in `wrangler.jsonc` vars). The Worker proxies `/jamendo/search`, `/jamendo/audio/<id>` and `/jamendo/img`, and only passes on tracks with `audiodownload_allowed` and without a No-Derivatives licence. The mixer credits title, artist, licence and Jamendo for these songs. The client secret is not used and must not be committed.

## Notes

- The GitHub account's "Cloudflare Workers and Pages" app must include this repo under Repository access, or pushes won't trigger builds.
- Model weights are not covered by unblend's MIT licence (HTDemucs weights are released by Meta without an explicit licence).

## Suggested chords

After a split, the mixer suggests chords for the song. The guitar, piano, bass
and "other" layers are mixed down to 22,050 Hz mono and run through Spotify's
Basic Pitch note model (Apache-2.0, files in `web/public/basic-pitch/`, loaded
with TensorFlow.js from jsDelivr). The note probabilities are matched to major,
minor, 7 and m7 chord shapes in half-second blocks, then smoothed so the chord
only changes when the evidence is clear (`web/chords.js`).

Chords are suggestions: tap one to change it, remove it or go back to the AI's
chord, or add one at the playhead. They are saved with the song. Downloading
the backing track puts each chord in the WAV as a cue marker (cue + LIST/adtl
labl chunks) and also saves a plain-text chord sheet.

## Stats page (/admin)

The app sends small anonymous reports to `POST /api/event` (src/stats.js):
visits, splits (quality, graphics chip or CPU, time taken), chords, downloads,
Jamendo searches, errors, and how much each browser keeps in Your songs. No
names, songs, file names or IP addresses; a random id per browser counts
visitors, and the country comes from Cloudflare. The Worker also counts its own
requests per day to watch the free plan's 100,000-a-day limit. Rows older than
180 days are deleted.

Everything goes into a D1 database bound as `DB`. Tables are created on first
use. `/admin` signs in with GitHub (an OAuth app) and lets in only
`ADMIN_GITHUB`. Needs: `GITHUB_CLIENT_ID` (var) and `GITHUB_CLIENT_SECRET`
(Worker secret). OAuth app callback: `https://play.unmix.workers.dev/admin/callback`.
