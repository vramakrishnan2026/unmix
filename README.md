# Unmix

Free web app that splits a song into instrument tracks (drums, bass, vocals, guitar, piano, other) so a musician can mute their own part and play along. Separation runs entirely in the user's browser; nothing is uploaded.

## How it fits together

- **Page** (`web/`): plain HTML/JS, bundled by Vite into `dist/`.
- **Separation**: the [unblend](https://github.com/Ryan5453/unblend) browser library (MIT), with onnxruntime-web on WebGPU, falling back to WebAssembly. ORT's `.wasm` files load from jsDelivr (version must match unblend's: 1.26.0).
- **Model**: `htdemucs_6s_fp16.onnx` (6 stems, 55,845,005 bytes) in the Hugging Face repo [UnMix2026/unmix-model](https://huggingface.co/UnMix2026/unmix-model). Hugging Face refuses browser (CORS) requests from `*.workers.dev` pages, so the Worker (`src/worker.js`) passes it through at `/hf/<file>.onnx`. The page saves it in Cache Storage after the first download.
- **Hosting**: Cloudflare Workers, deployed on every push to `main`.
  - Build command: `npm install && npm run build`
  - Deploy command: `npx wrangler deploy`

## Quality levels and saved songs

- **Standard:** HTDemucs 6-stem, one pass.
- **Careful:** same model, `shifts: 3` (three shifted passes averaged); about 3× the time, no download.
- **High quality:** BS-RoFormer SW fp16 (351 MB), WebGPU only. Served from our Hugging Face repo if uploaded there, otherwise from unblend's copy at a fixed revision. Licence is unclear: the unblend model card says CC-BY-NC-SA-4.0, the library code marks it "unlicensed". Check before promoting it publicly.
- **MVSep:** `mvsep_mega6_v2_fp16.onnx` (177,753,764 bytes), WebGPU only. It is ZFTurbo and MVSep's Mega 53-stem BS-RoFormer (`mvsep_mega_model_bs_roformer_53_stems_v1.ckpt`, Music-Source-Separation-Training v1.0.21, MIT licence, Copyright (c) 2024 Roman Solovyev (ZFTurbo); the training data is not disclosed). We kept the shared network and only 5 of its 53 output heads (bass, drums, vocal, guitar, piano); "other" is the mixture minus those five. The graph was written directly (no PyTorch) and follows unblend's RoFormer contract with BS-RoFormer SW's geometry (n_fft 2048, hop 512, 588,800-sample chunks, layers in the order bass, drums, other, vocals, guitar, piano), so the app loads it as `bs_roformer_sw` with a custom `modelUrl`. Weights are stored in fp16; matrix products run in fp16, and norms, softmax, rotary and GELU in fp32. Attention runs 4 heads × 64 queries at a time and the feed-forward 384 units at a time, to keep GPU buffers small, and no Concat joins more than 6 inputs: WebGPU allows only 8 storage buffers per shader stage (v1 joined all 62 frequency bands in one Concat and failed with "The number of storage buffers (63) … exceeds the maximum per-stage limit (8)"). Checked in numpy against a plain re-implementation of the checkpoint: every layer agrees to 49–62 dB. The file is over Cloudflare's 25 MiB per-file limit, so it is served from the site itself in eight pieces (`web/public/models/mvsep6-v2/part0.bin` … `part7.bin`, 23,000,000 bytes each, the last 16,753,764; `LICENSE.txt` beside them). The browser joins them, checks the whole file's SHA-256 (`785ada3a…53737`), and caches it like the other models. A new version of the model goes in a new folder, since the pieces are cached as immutable.
- **Your songs:** every split is saved in the browser (IndexedDB, 16-bit audio: the original plus six layers) and listed on the first screen.

## Free songs (Jamendo)

The first screen lists Creative Commons tracks from Jamendo (app "Unmix", non-commercial, Client ID in `wrangler.jsonc` vars). The Worker proxies `/jamendo/search`, `/jamendo/audio/<id>` and `/jamendo/img`, and only passes on tracks with `audiodownload_allowed` and without a No-Derivatives licence. The mixer credits title, artist, licence and Jamendo for these songs. The client secret is not used and must not be committed.

## Notes

- The GitHub account's "Cloudflare Workers and Pages" app must include this repo under Repository access, or pushes won't trigger builds.
- Model weights are not covered by unblend's MIT licence (HTDemucs weights are released by Meta without an explicit licence).

## Suggested chords

After a split, the mixer suggests chords for the song. The guitar, piano, bass
and "other" layers (plus vocals at half volume) are mixed down to 22,050 Hz mono and run through Spotify's
Basic Pitch note model (Apache-2.0, files in `web/public/basic-pitch/`, loaded
with TensorFlow.js from jsDelivr). The note probabilities are matched to major,
minor, 7 and m7 chord shapes in half-second blocks, then smoothed so the chord
only changes when the evidence is clear (`web/chords.js`).

Major or minor comes down to the chord's 3rd, which is often faint: guitars
play power chords and the singer carries it. So the vocals layer is mixed in
at half volume, the 3rd is weighed over the whole chord (after taking off the
note model's background level), then over every chord on the same root in the
song, and only if that's still unclear does the song's key decide
(Krumhansl–Kessler profiles: in C major, an A chord is Am).

The lowest clear note (G3 and below) is tracked as the bass. When the bass
holds a note other than the root for a second or more, the chord gets a slash:
C/E, Am7/G, D/F#. Shorter walking or passing notes don't count.

Above the chords, the person picks how to show them (remembered per browser):

- **Slash chords** (default): the full chord with its bass note, e.g. C/E, Am7/G.
- **Easy chords**, for beginners: just the chord's root, the one note to play
  (Am7/G → A, C/E → C, G7 → G). A root always fits the song, where turning a
  minor chord into a major one would clash. Neighbours that look the same are
  shown as one chip.

The saved chords always keep every detail; the choice only changes what is
shown, the chord sheet and the WAV markers.

Chords are suggestions: tap one to change it, remove it or go back to the AI's
chord, or add one at the playhead. They are saved with the song. Downloading
the backing track puts each chord in the WAV as a cue marker (cue + LIST/adtl
labl chunks) and also saves a plain-text chord sheet.

## Piano guide

Under the chords, a three-octave keyboard (`web/piano.js`) lights up the keys
for the chord that's playing: right hand in orange from middle C, left hand
(the bass note, or the note after the slash) in purple an octave lower, and
the next chord's keys marked with rings. With Easy chords it lights only the
root note. "Piano guide" turns it on or off (remembered per browser).

**Play the tune** (the switch on the right of the guide) teaches the whole
song: "Find the tune" runs FCPE (`web/pitch.js`; CNChTu/FCPE, MIT, ONNX by
Scicom, 48 MB, fetched once through `/hf/fcpe.onnx` and cached) on the vocals
layer at 16 kHz in 20 s pieces, giving the singer's pitch every 10 ms. That
line becomes notes: vibrato and wobble within ±0.7 of a key stay on it, a new
key counts once the voice settles there for 60 ms (the note starts where the
slide began), a 40 ms silence or a loudness dip on the same key starts a new
note, and notes under 80 ms are dropped. The tune is then moved by octaves
under the right hand (C4–B5). If FCPE can't load or run, Basic Pitch
(`web/melody.js`) is used instead. The right hand then lights the melody note and
the left hand the whole chord (in the octave below middle C), with falling
notes above the keys (a short strip on phones in portrait, taller on laptops
and phones held sideways). "Hear the tune on piano" plays the melody with a
soft synth in time with the song. Pause and tap a key to fix a wrong note;
"Remove note" and "Use AI's note" are there too. The melody is saved with the
song.

## Guitar, ukulele and bass guides

The guide's instrument menu (remembered per browser) also offers Guitar,
Ukulele and Bass guitar (`web/guitar.js`). Guitar and ukulele show a chord box
for the chord that's playing, with finger numbers, open strings and × for
strings to skip, plus the next chord's box smaller beside it. Common chords
use the shapes people learn (open chords, then E- and A-shape barres); any
other chord, slash chords included, gets the easiest shape found by searching
the first nine frets with the right bass note at the bottom. Bass guitar shows
the one note to play (the slash bass, or the root) on a short neck, with the
next note ringed. With Easy chords on, every instrument shows just the root.

"Play the tune" works on these too: each melody note is moved by octaves into
the instrument's range (guitar E3–E5, ukulele C4–A5, bass G1–D3) and given a
string and fret by planning the whole tune at once (Viterbi), preferring open
strings and low frets and keeping the hand in one place. The neck (12 frets)
shows the note to play and the next one, and a tab strip below scrolls the
coming notes as fret numbers towards a "now" line. Paused, tap a spot on the
neck to fix a note.

## Splitting in the background, and carrying on

Splitting runs in the page, so the browser decides whether it keeps running:
phones freeze a page whose app is in the background, and a frozen page can
lose its graphics chip. So (`web/resume.js`):

- Songs longer than 55 s are split in 45 s sections, each with 3 s of the song
  either side for context; neighbours blend over 0.5 s. Each finished section
  is saved (IndexedDB `unmix-jobs`, as 16-bit audio, keyed by a fingerprint of
  the song's audio and the model) and deleted when the split finishes; leftover
  progress is cleared after a week.
- If the split stops partway (graphics chip lost after the page was paused,
  for example), Unmix loads the model again and carries on from the last saved
  section, up to twice. If the page was closed, choosing the same song again
  picks up from there too ("carried on from section N").
- While splitting, the screen is kept awake (Screen Wake Lock) so a phone
  doesn't lock mid-way, the tab title shows the progress ("42% · Splitting"),
  and on computers "Notify me when it's done" sends a notification if the tab
  is in the background when it finishes.

## Lyrics

The one feature that sends anything off the device, and only when the person
presses "Get lyrics". The vocals layer is mixed to 16 kHz mono and cut into
pieces of 25–45 s at the quietest moment near each cut; pieces with under a
second of singing are skipped. Each piece goes as base64 WAV to
`POST /api/lyrics`, which passes it unchanged to Whisper large-v3-turbo on
Workers AI (`AI` binding in `wrangler.jsonc`; `vad_filter`, no conditioning
on previous text, `hallucination_silence_threshold` 2 s) and returns timed
lines. Nothing is stored on the server. Whisper writes the words in the
language they're sung in. The page drops Whisper's usual noise ("[Music]",
"Thank you.") and runs of one line repeated more than twice, then shows the
current and next line in time with the player, a tappable list, and an .lrc
download. Lyrics are saved with the song.

Lines in another script (Hindi in Devanagari, Urdu…) are rewritten in English
letters, not translated: the first piece fixes the song's language for the rest
(Urdu is written down as Hindi, so a song doesn't flip scripts), then
`POST /api/romanize` sends only the text to Llama 3.3 70B on Workers AI. If
that fails, Devanagari is converted letter by letter in the page.

**Pasted lyrics.** "Find lyrics" opens a web search for the song's lyrics;
"Paste lyrics" opens a box filled from the clipboard where the browser allows
it. Labels like [Chorus] are dropped, "(x2)" repeats a line, and text with
[mm:ss.xx] stamps keeps its own times. Otherwise the pasted lines are timed
against the AI's timed lines (fetched first if there are none, which sends
the singing): words are matched by a rough sound key (pehla ≈ pahala, kuch ≈
kuchh) in a global alignment, each line starts at its first matched word, and
lines with no match are spread between their neighbours. Unmix never fetches
lyrics from other sites itself.

**Editing.** Edit shows every line with its start time (tap to set it to the
play position), ±½ s nudges, its words and a delete button, plus "Add a line"
and "Edit all the words" (adding or removing lines re-times them). "Sync by
tapping" plays the song and sets each line's start as the person taps Now! (or
presses Space); its own Play/Pause, −5/−½/+½/+5 s buttons (P, ← → for ½ s, Shift+arrows for 5 s) give fine control, and going back past tapped lines makes them the next to tap. The AI's own lines are kept, so "Use AI's words" can always go
back. Saved with the song as `{ lines, ai, source: 'ai' | 'pasted' | 'edited' }`.

Cost: whisper-large-v3-turbo is about 47 neurons per audio minute; the free
allocation is 10,000 neurons a day (roughly 200 minutes of singing).

## Recording your part (voice or instrument)

The Record panel records from a microphone onto a seventh layer, "Your part": singing, or an instrument through the mic or a USB audio interface.
It all happens on the device: the mic is captured by a small AudioWorklet in
the player's own AudioContext (`web/recorder.js`), so each recorded sample has
a time on the same clock the song plays on, and takes are saved in IndexedDB
(`unmix-takes`, `web/takes.js`) next to the song. Nothing is uploaded.

- **From playhead** records from where the song is until Stop.
- **Punch in** plays a lead-in (1, 3 or 5 s, with optional clicks), records
  only the section dragged on the waveform, and stops by itself.
- **Loop takes** loops the section and keeps each full pass as a new take.
- Takes stack: the one most recently recorded or picked with "Use this" wins
  where takes overlap, with a 12 ms crossfade at its edges.
- **Timing** moves every take earlier by the device's delay (speaker out
  plus mic in). It starts from what the browser reports, "Measure delay" plays
  clicks out loud and times them through the mic, and the number can be nudged
  or typed. It's kept per device and applies to all takes at once.
- **Effects** (`web/fx.js`): Polish (low cut, less mud, presence, air and
  gentle compression), Echo, Doubler, Reverb (Room, Studio, Hall from an
  impulse response made on the device) and Tone (bass, middle, treble). One
  chain is built for live playback and again for downloads, so they match.
  Takes stay untouched. Settings are kept per song in localStorage. The
  doubler, echo and polish are adapted from NyxMix (Open Cosmic Software, MIT;
  the licence notice is at the top of `web/fx.js`).
- Downloads: the normal mix (named "… with my part" when it's on) and
  "My part only".
- The "i" notes have a Listen button. `/api/voice?clip=modes|timing` speaks the
  fixed note text with Deepgram Aura-2 on Workers AI (voice "thalia"); browsers
  keep the clip for a year, and the page falls back to the device's own speech
  if it can't be fetched. Change the text in `src/worker.js` and bump `v=` in
  `web/record-ui.js` together.

## Stats page (/admin)

**About you** (`web/about.js`): an optional card on the first screen (and a
footer link) asks for an age group (5–8 up to over 60) and a first name. For
under-18s the name is only sent if they tick that a parent or guardian said
it's OK. It's stored per browser in the `people` table and shown on /admin as
age groups and a People list with city and country.

The app sends small anonymous reports to `POST /api/event` (src/stats.js):
visits, splits (quality, graphics chip or CPU, time taken), chords, downloads,
Jamendo searches, errors, and how much each browser keeps in Your songs. No
names, songs, file names or IP addresses; a random id per browser counts
visitors, and the country and rough city come from Cloudflare (`request.cf`). Recording is counted (takes made, people who recorded), never the audio. The Worker also counts its own
requests per day to watch the free plan's 100,000-a-day limit. Rows older than
180 days are deleted.

Everything goes into a D1 database bound as `DB`. Tables are created on first
use. `/admin` signs in with GitHub (an OAuth app) and lets in only
`ADMIN_GITHUB`. Needs: `GITHUB_CLIENT_ID` (var) and `GITHUB_CLIENT_SECRET`
(Worker secret). OAuth app callback: `https://play.unmix.workers.dev/admin/callback`.
