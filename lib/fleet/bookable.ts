/**
 * Bookable-fleet rules shared by the concierge, the recommender, and tests.
 * A car is bookable only when it is switched on and not coming soon. Trailers stay off this list.
 */

import { fleetPicks, normalizeVehicleKey, type FleetPick } from "./vehicles.ts";

export type BookableOffer = {
  key: string;
  name?: string;
  seats?: number | null;
  bags?: number | null;
  soon?: boolean;
  expected?: string | null;
};

const TRAILER = /^(trailer|luggage_trailer)$/;

export function isTrailerOfferKey(key: string): boolean {
  const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return TRAILER.test(slug) || slug.startsWith("luggage_trailer_") || slug.endsWith("_luggage_trailer");
}

/** Active cars a visitor may choose. Coming soon, switched off, archived, and trailers are left out. */
export function bookableVehicles<T extends BookableOffer>(
  offers: readonly T[],
  unavailable: ReadonlySet<string> = new Set(),
): T[] {
  return offers.filter((offer) => {
    if (!offer.key || isTrailerOfferKey(offer.key)) return false;
    if (offer.soon || offer.expected != null) return false;
    const normalized = normalizeVehicleKey(offer.key) ?? offer.key;
    return !unavailable.has(offer.key) && !unavailable.has(normalized);
  });
}

export function clearVehicleSelection<T extends Record<string, unknown>>(draft: T): T {
  const next = { ...draft };
  delete next.vehicle;
  delete next.vehicles;
  delete next.vehicleId;
  delete next.vehicleIds;
  delete next.carId;
  delete next.price;
  delete next.priceEstimate;
  delete next.quote;
  return next;
}

export function draftVehiclePicks(draft: { vehicle?: string; vehicles?: unknown }): FleetPick[] {
  const picks = fleetPicks(draft.vehicles);
  if (picks.length > 0) return picks;
  if (draft.vehicle && draft.vehicle !== "advise") {
    const key = normalizeVehicleKey(draft.vehicle) ?? draft.vehicle;
    return key ? [{ key, count: 1 }] : [];
  }
  return [];
}

/** Every chosen id must be in the bookable list. "advise" is allowed only while at least one car is bookable. */
export function unbookableVehicleIds(
  draft: { vehicle?: string; vehicles?: unknown },
  bookable: readonly { key: string }[],
): string[] {
  const allowed = new Set(bookable.map((offer) => normalizeVehicleKey(offer.key) ?? offer.key));
  if (draft.vehicle === "advise") return bookable.length === 0 ? ["advise"] : [];
  const bad: string[] = [];
  for (const pick of draftVehiclePicks(draft)) {
    const key = normalizeVehicleKey(pick.key) ?? pick.key;
    if (!allowed.has(key) && !allowed.has(pick.key)) bad.push(pick.key);
  }
  return bad;
}

export function withVehiclePicks<T extends Record<string, unknown>>(draft: T, picks: FleetPick[]): T & { vehicle?: string; vehicles?: FleetPick[] } {
  const clean = fleetPicks(picks);
  if (clean.length === 0) {
    const next = { ...draft };
    delete next.vehicle;
    delete next.vehicles;
    return next;
  }
  return { ...draft, vehicle: clean[0].key, vehicles: clean };
}

const WORD_COUNT: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  een: 1,
  two: 2,
  twee: 2,
  three: 3,
  drie: 3,
  four: 4,
  vier: 4,
  five: 5,
  vijf: 5,
};

const ALIASES: { key: string; pattern: RegExp }[] = [
  { key: "mercedes_esprinter", pattern: /\b(?:e-?sprinters?|sprinters?)\b/i },
  { key: "audi", pattern: /\b(?:audi(?:\s+e-?tron(?:\s+gt)?)?|e-?tron(?:\s+gt)?)\b/i },
  { key: "cadillac_escalade", pattern: /\b(?:cadillac(?:\s+escalade(?:\s+iq)?)?|escalades?)\b/i },
  { key: "range_rover", pattern: /\brange\s*rovers?(?:\s+ev)?\b/i },
  { key: "hongqi_e_hs9", pattern: /\bhongqi(?:\s+e-?hs9)?\b/i },
  { key: "mercedes_vle_300", pattern: /\b(?:vle(?:\s*300)?|mercedes(?:-|\s+)benz\s+vle)\b/i },
];

function countBefore(text: string, index: number): number {
  const before = text.slice(Math.max(0, index - 16), index).toLowerCase();
  const digits = before.match(/(\d+)\s*[×x]?\s*$/);
  if (digits) return Math.min(5, Math.max(1, Number(digits[1])));
  const word = before.match(/\b(a|an|one|een|two|twee|three|drie|four|vier|five|vijf)\s*$/);
  if (word) return WORD_COUNT[word[1]] ?? 1;
  return 1;
}

/**
 * Read a multi-car request such as "two Sprinters and an Audi".
 * Only keys present in `bookable` are returned. Names that are not bookable are listed separately.
 */
export function parseVehicleRequest(
  message: string,
  bookable: readonly { key: string; name?: string }[],
): { picks: FleetPick[]; unavailable: string[] } {
  const allowed = new Map(bookable.map((offer) => [normalizeVehicleKey(offer.key) ?? offer.key, offer]));
  const picks: FleetPick[] = [];
  const unavailable: string[] = [];
  const seen = new Set<string>();

  const consider = (key: string, index: number, label: string) => {
    const normalized = normalizeVehicleKey(key) ?? key;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    const count = countBefore(message, index);
    if (!allowed.has(normalized)) {
      unavailable.push(label);
      return;
    }
    picks.push({ key: normalized, count });
  };

  for (const alias of ALIASES) {
    const match = alias.pattern.exec(message);
    if (match?.index != null) consider(alias.key, match.index, match[0]);
  }
  for (const offer of bookable) {
    const name = offer.name?.trim();
    if (name && name.length >= 3) {
      const index = message.toLowerCase().indexOf(name.toLowerCase());
      if (index >= 0) consider(offer.key, index, name);
    }
    const keyIndex = message.toLowerCase().indexOf(offer.key.toLowerCase());
    if (keyIndex >= 0) consider(offer.key, keyIndex, offer.key);
  }
  if (/\bs-?class\b/i.test(message) && !allowed.has("mercedes_s_class")) unavailable.push("S-Class");

  return { picks: fleetPicks(picks), unavailable };
}

/** Keys that are not in the current bookable list. "advise" is allowed only while a car can be booked. */
export function keysOutsideBookable(keys: readonly string[], bookable: readonly string[]): string[] {
  const allowed = new Set(bookable.flatMap((key) => [key, normalizeVehicleKey(key) ?? key]));
  return keys.filter((key) => {
    if (!key || key === "advise") return false;
    const normalized = normalizeVehicleKey(key) ?? key;
    return !allowed.has(key) && !allowed.has(normalized);
  });
}

/** The car step stays closed, and stale picks are dropped, when nothing is bookable. */
export function conciergeCarStep<T extends Record<string, unknown>>(
  bookable: readonly { key: string }[],
  draft: T,
): { chooseCar: boolean; draft: T } {
  if (bookable.length === 0) return { chooseCar: false, draft: clearVehicleSelection(draft) };
  return { chooseCar: true, draft };
}

/** Recommend only from the bookable list. An empty list returns null and no ids. */
export function recommendBookableVehicle(
  bookable: readonly { key: string; seats?: number | null; bags?: number | null }[],
  need: { pax: number; bags: number },
): { key: string; recommendedVehicleIds: string[] } | null {
  if (bookable.length === 0) return null;
  const seats = (offer: { seats?: number | null }) => offer.seats ?? 0;
  const bags = (offer: { bags?: number | null }) => offer.bags ?? 0;
  const fitting = bookable.filter((offer) => seats(offer) >= need.pax);
  const pool = fitting.length > 0 ? fitting : [...bookable];
  const roomy = pool.filter((offer) => bags(offer) >= need.bags);
  const candidates = roomy.length > 0 ? roomy : pool;
  const pick = [...candidates].sort((a, b) => seats(a) - seats(b) || bags(b) - bags(a))[0];
  if (!pick) return null;
  return { key: pick.key, recommendedVehicleIds: [pick.key] };
}
