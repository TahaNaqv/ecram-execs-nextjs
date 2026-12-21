const warmed = new Set<string>();

const BUST_PARAMS = new Set(["t", "ts", "_", "cache", "cachebust", "nocache", "rand"]);

/** Drop cache-busting query parameters so the same photo keeps one stable URL across renders. */
export function stableMediaUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("data:")) return trimmed;
  const hash = trimmed.indexOf("#");
  const withoutHash = hash >= 0 ? trimmed.slice(0, hash) : trimmed;
  const queryAt = withoutHash.indexOf("?");
  if (queryAt < 0) return withoutHash;
  const path = withoutHash.slice(0, queryAt);
  const kept = withoutHash
    .slice(queryAt + 1)
    .split("&")
    .filter((part) => {
      const key = decodeURIComponent(part.split("=")[0] ?? "").toLowerCase();
      return key.length > 0 && !BUST_PARAMS.has(key);
    });
  return kept.length > 0 ? `${path}?${kept.join("&")}` : path;
}

/** Fetch each vehicle or add-on photo once, so later steps and modals paint from the browser cache. */
export function preloadMedia(urls: readonly (string | null | undefined)[]) {
  if (typeof window === "undefined") return;
  for (const raw of urls) {
    if (!raw) continue;
    const url = stableMediaUrl(raw);
    if (!url || warmed.has(url)) continue;
    warmed.add(url);
    const image = new window.Image();
    image.decoding = "async";
    image.src = url;
  }
}
