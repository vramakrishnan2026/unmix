import { detectYouTubeSource } from "./providers/youtube.js";

const APP_URL = "https://play.unmix.workers.dev/";
const $ = (id) => document.getElementById(id);

let activeSource = null;

async function initialise() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeSource = detectYouTubeSource(tab);

  if (activeSource) {
    $("sourceName").textContent = activeSource.title;
    $("sourceNote").textContent = "YouTube page detected. Audio processing is not enabled for this source yet. Open Unmix to choose an authorised audio file or a Jamendo track.";
  } else {
    $("sourceName").textContent = tab?.title || "Ready to practise?";
    $("sourceNote").textContent = "Open the Unmix studio to process an audio file already on this device or choose a free Jamendo track.";
  }
}

$("open").addEventListener("click", async () => {
  const target = new URL(APP_URL);
  target.searchParams.set("from", "extension");

  // Pass only page metadata. The web app does not receive or process audio
  // from the current tab; the provider boundary can be extended later once
  // an authorised source integration exists.
  if (activeSource) {
    target.searchParams.set("provider", activeSource.provider);
    if (activeSource.videoId) target.searchParams.set("videoId", activeSource.videoId);
    target.searchParams.set("sourceTitle", activeSource.title);
    target.searchParams.set("sourceUrl", activeSource.pageUrl);
  }

  await chrome.tabs.create({ url: target.toString() });
  window.close();
});

initialise().catch((error) => {
  $("sourceName").textContent = "Unmix is ready";
  $("sourceNote").textContent = error?.message || "Open the studio to get started.";
});
