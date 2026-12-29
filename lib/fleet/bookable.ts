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
  canTowTrailer?: boolean;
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

/** Cars badged as a fit on the booking form and in the concierge. Pricing still uses the first one. */
export const RECOMMENDED_VEHICLE_COUNT = 2;

export type VehicleRecommendation<T extends BookableOffer = BookableOffer> = {
  /** Best single car. "Let us choose" and the price use this car. */
  key: string;
  name?: string;
  /** Up to two live cars to badge, best first. */
  recommendedVehicleIds: string[];
  vehicles: T[];
};

function rankBookableOffers<T extends { key: string; seats?: number | null; bags?: number | null }>(
  bookable: readonly T[],
  need: { pax: number; bags: number },
): T[] {
  const seats = (offer: T) => offer.seats ?? 0;
  const bags = (offer: T) => offer.bags ?? 0;
  const fitting = bookable.filter((offer) => seats(offer) >= need.pax);
  const pool = fitting.length > 0 ? fitting : [...bookable];
  const roomy = pool.filter((offer) => bags(offer) >= need.bags);
  const candidates = roomy.length > 0 ? roomy : pool;
  return [...candidates].sort((a, b) => seats(a) - seats(b) || bags(b) - bags(a));
}

/** A single available car that seats the whole party and holds the luggage. Null when only a convoy will do. */
export function fittingBookableVehicle<T extends BookableOffer>(
  offers: readonly T[],
  need: { pax: number; bags: number },
  unavailable: ReadonlySet<string> = new Set(),
): T | null {
  const fitting = bookableVehicles(offers, unavailable).filter(
    (offer) => (offer.seats ?? 0) >= need.pax && (offer.bags ?? 0) >= need.bags,
  );
  return rankBookableOffers(fitting, need)[0] ?? null;
}

/**
 * Recommend from the live fleet. Coming soon, unavailable, archived, and trailers are left out.
 * Returns up to two cars. An empty bookable list returns null.
 */
export function recommendBookableVehicles<T extends BookableOffer>(
  offers: readonly T[],
  need: { pax: number; bags: number },
  unavailable: ReadonlySet<string> = new Set(),
): VehicleRecommendation<T> | null {
  const ranked = rankBookableOffers(bookableVehicles(offers, unavailable), need);
  const vehicles = ranked.slice(0, RECOMMENDED_VEHICLE_COUNT);
  const first = vehicles[0];
  if (!first) return null;
  return {
    key: first.key,
    name: first.name,
    recommendedVehicleIds: vehicles.map((offer) => offer.key),
    vehicles,
  };
}

/** Live tow-bar flags. Only an explicit true lets that car pull the luggage trailer. */
export function towBarFlags(offers: readonly { key: string; canTowTrailer?: boolean }[]): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const offer of offers) {
    const on = offer.canTowTrailer === true;
    flags[offer.key] = on;
    const normalized = normalizeVehicleKey(offer.key);
    if (normalized) flags[normalized] = on;
  }
  return flags;
}

function selectedCarKeys(draft: { vehicle?: string; vehicles?: unknown }): string[] {
  const picks = draftVehiclePicks(draft);
  if (picks.length > 0) return picks.map((pick) => pick.key);
  if (draft.vehicle && draft.vehicle !== "advise") return [draft.vehicle];
  return [];
}

/** True when the chosen cars, or "let us choose", can pull the luggage trailer. */
export function selectionCanTowTrailer(
  draft: { vehicle?: string; vehicles?: unknown },
  offers: readonly { key: string; canTowTrailer?: boolean }[],
): boolean {
  const flags = towBarFlags(offers);
  const keys = selectedCarKeys(draft);
  if (keys.length === 0) {
    if (draft.vehicle === "advise") return offers.some((offer) => offer.canTowTrailer === true);
    return false;
  }
  return keys.some((key) => flags[key] === true || flags[normalizeVehicleKey(key) ?? key] === true);
}

/** Drop the luggage trailer when the chosen cars cannot tow it. */
export function withoutUnsupportedTrailer<T extends { vehicle?: string; vehicles?: unknown; extras?: { key: string }[] }>(
  draft: T,
  offers: readonly { key: string; canTowTrailer?: boolean }[],
): T {
  if (!draft.extras?.some((extra) => extra.key === "trailer")) return draft;
  if (selectionCanTowTrailer(draft, offers)) return draft;
  return { ...draft, extras: draft.extras.filter((extra) => extra.key !== "trailer") };
}

/** Add-on keys the visitor may still see. The trailer drops out when the chosen cars cannot tow it. */
export function addonKeysForDraft(
  openKeys: ReadonlySet<string>,
  draft: { vehicle?: string; vehicles?: unknown },
  offers: readonly { key: string; canTowTrailer?: boolean }[],
): Set<string> {
  const next = new Set(openKeys);
  if (!next.has("trailer")) return next;
  const keys = selectedCarKeys(draft);
  const choosing = keys.length > 0 || draft.vehicle === "advise";
  if (choosing && !selectionCanTowTrailer(draft, offers)) next.delete("trailer");
  else if (!choosing && !offers.some((offer) => offer.canTowTrailer === true)) next.delete("trailer");
  return next;
}

/** Recommend only from the bookable list. An empty list returns null and no ids. */
export function recommendBookableVehicle(
  bookable: readonly { key: string; name?: string; seats?: number | null; bags?: number | null; soon?: boolean; expected?: string | null }[],
  need: { pax: number; bags: number },
): { key: string; recommendedVehicleIds: string[] } | null {
  const recommended = recommendBookableVehicles(bookable, need);
  if (!recommended) return null;
  return { key: recommended.key, recommendedVehicleIds: recommended.recommendedVehicleIds };
}
