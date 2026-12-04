// YouTube provider boundary for a future authorised integration.
// This adapter deliberately reads page metadata only. It does not inspect,
// capture, download, intercept, or process media/audio.
export function detectYouTubeSource(tab) {
  if (!tab?.url) return null;

  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return null;
  }

  const isYouTube = url.hostname === "youtube.com"
    || url.hostname === "www.youtube.com"
    || url.hostname === "m.youtube.com"
    || url.hostname === "youtu.be";

  if (!isYouTube) return null;

  const videoId = url.hostname === "youtu.be"
    ? url.pathname.slice(1).split("/")[0]
    : url.searchParams.get("v");

  return {
    provider: "youtube",
    kind: "video-page",
    videoId: videoId || null,
    title: tab.title || "YouTube page",
    pageUrl: tab.url,
    capabilities: {
      metadata: true,
      audioProcessing: false
    },
    status: "metadata-only"
  };
}
