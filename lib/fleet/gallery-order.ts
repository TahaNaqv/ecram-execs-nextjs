export type GalleryOrderToken =
  | { kind: "keep"; url: string }
  | { kind: "replace"; url: string }
  | { kind: "new"; index: number };

/** `keep:<url>`, `replace:<url>`, or `new:<index>` — the photograph order saved from the vehicle form. */
export function galleryOrderValue(token: GalleryOrderToken): string {
  if (token.kind === "new") return `new:${token.index}`;
  return `${token.kind}:${token.url}`;
}

export function parseGalleryOrder(values: readonly string[]): GalleryOrderToken[] | null {
  if (values.length === 0) return null;
  const order: GalleryOrderToken[] = [];
  for (const value of values) {
    if (value.startsWith("keep:")) {
      const url = value.slice(5);
      if (!url) return null;
      order.push({ kind: "keep", url });
      continue;
    }
    if (value.startsWith("replace:")) {
      const url = value.slice(8);
      if (!url) return null;
      order.push({ kind: "replace", url });
      continue;
    }
    const created = /^new:(\d+)$/.exec(value);
    if (!created) return null;
    order.push({ kind: "new", index: Number(created[1]) });
  }
  return order;
}
