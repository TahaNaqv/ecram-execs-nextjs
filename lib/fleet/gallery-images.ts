const MAX_PHOTOS = 8;

/** A public photo URL. Temporary blob and data URLs, and empty or relative fragments, are dropped. */
export function galleryImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!url || /^(?:blob:|data:|file:)/i.test(url) || url.startsWith("//")) return null;
  if (url.startsWith("/")) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return url;
  } catch {
    return null;
  }
  return null;
}

/** Unique, publicly usable photo URLs, in order, capped at the gallery size. */
export function galleryImages(values: readonly unknown[] | null | undefined, max = MAX_PHOTOS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values ?? []) {
    const url = galleryImageUrl(value);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

/** The numbered file slot of an uploaded fleet photo, when the URL belongs to this vehicle. */
export function fleetImageSlot(id: string, url: string): number | null {
  const match = new RegExp(`^/api/fleet-images/${id}/([1-8])\\.(?:jpg|png|webp)(?:\\?.*)?$`).exec(url);
  return match ? Number(match[1]) : null;
}
