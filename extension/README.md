# Unmix Chrome Extension (private preview)

This is a Manifest V3 Chrome extension that opens the existing Unmix studio in a normal browser tab. It deliberately reuses the deployed web app rather than bundling a second copy of the separation engine.

## What it does

- Opens the existing Unmix app at https://play.unmix.workers.dev/.
- Preserves the existing six-stem engine, quality options, mixer, chord suggestions, Jamendo catalogue and browser-local song library.
- Detects a YouTube page from the active tab and displays its title in the extension popup.
- Passes only page metadata (provider, video ID, title and page URL) to the Unmix app as query parameters.
- Keeps the YouTube provider behind a small adapter module so a future authorised integration can be added without changing the extension UI.

## What it does not do

- Does not download, capture, intercept, record or process YouTube audio.
- Does not inject scripts into YouTube pages.
- Does not request broad site access or background permissions.
- Does not upload local music files. Audio processing remains in the Unmix web app and runs in the browser.

The YouTube adapter currently reports `audioProcessing: false`. Do not change this to true until an authorised source and processing path has been designed and reviewed.

## Install locally (unpacked)

1. Download or clone the Unmix repository.
2. Open Chrome and visit `chrome://extensions`.
3. Turn on **Developer mode**.
4. Select **Load unpacked**.
5. Choose the repository's `extension` folder.
6. Pin **Unmix – Music Practice** from the Extensions menu.

Click the Unmix icon to inspect the current tab and open the studio.

## Architecture

- `manifest.json`: minimum MV3 permissions; only `activeTab`.
- `popup.html/css/js`: compact extension popup and launcher.
- `providers/youtube.js`: metadata-only provider adapter boundary.
- The actual separation engine and mixer remain in the existing web app. The extension opens it as a top-level tab so WebGPU/WASM isolation, model caching, IndexedDB and audio playback continue to use the already-tested app environment.

## Future authorised provider contract

A provider adapter may expose source metadata and an explicit capability declaration. Audio processing must remain disabled until the source's terms and permissions support it. The current YouTube adapter is metadata-only and is not an audio source.
