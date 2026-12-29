/**
 * Place identity for the concierge booking draft. Shared by the chat and the server,
 * so a drop-off can be compared with the pick-up before the visitor continues.
 */

export type PlaceRef = {
  text?: string | null;
  id?: string | null;
  lat?: number | null;
  lng?: number | null;
};

const NEAR_METERS = 40;

/** Fold case, accents, punctuation and extra spaces so the same address still matches. */
export function normalizePlace(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function nameKeys(value: string): string[] {
  const full = normalizePlace(value);
  if (!full) return [];
  const head = normalizePlace(value.split(",")[0] ?? "");
  return head && head !== full ? [full, head] : [full];
}

function coord(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function metersApart(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLng * sinLng;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** True when two places are the same by place id, nearby coordinates, or normalized address/name. */
export function sameConciergePlace(a: PlaceRef, b: PlaceRef): boolean {
  const aId = typeof a.id === "string" ? a.id.trim() : "";
  const bId = typeof b.id === "string" ? b.id.trim() : "";
  if (aId && bId && aId === bId) return true;

  const aLat = coord(a.lat);
  const aLng = coord(a.lng);
  const bLat = coord(b.lat);
  const bLng = coord(b.lng);
  if (aLat != null && aLng != null && bLat != null && bLng != null && metersApart(aLat, aLng, bLat, bLng) <= NEAR_METERS) {
    return true;
  }

  const left = typeof a.text === "string" ? nameKeys(a.text) : [];
  const right = typeof b.text === "string" ? nameKeys(b.text) : [];
  return left.some((key) => right.includes(key));
}

export function draftPlace(
  draft: { from?: string; to?: string; fromId?: string; toId?: string; fromLat?: number; fromLng?: number; toLat?: number; toLng?: number },
  field: "from" | "to",
): PlaceRef {
  return field === "from"
    ? { text: draft.from, id: draft.fromId, lat: draft.fromLat, lng: draft.fromLng }
    : { text: draft.to, id: draft.toId, lat: draft.toLat, lng: draft.toLng };
}

/** A one-way drop-off that repeats the pick-up. */
export function samePickupAndDropoff(draft: {
  mode?: string;
  from?: string;
  to?: string;
  fromId?: string;
  toId?: string;
  fromLat?: number;
  fromLng?: number;
  toLat?: number;
  toLng?: number;
}): boolean {
  if (draft.mode === "hourly") return false;
  if (!draft.from?.trim() || !draft.to?.trim()) return false;
  return sameConciergePlace(draftPlace(draft, "from"), draftPlace(draft, "to"));
}
