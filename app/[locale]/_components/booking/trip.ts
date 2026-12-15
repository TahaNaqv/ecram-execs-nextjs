import { hourlyDurations, type Service } from "@/lib/quotes/constants";
import { MAX_STOPS, asWait } from "@/lib/quotes/stops";
import { bagCapacity, carsTowTrailer, FLEET, LARGEST_CAR_SEATS, MAX_CARS, normalizeVehicleKey, vehicleByKey, VEHICLE_CHOICES, type OfferedVehicle } from "@/lib/fleet/vehicles";
import {
  closeProtectionPackageTitle,
  closeProtectionRateCents,
  normalizeCloseProtectionTier,
  type CloseProtectionTierKey,
} from "@/lib/pricing/close-protection";
import { curatedKind } from "@/lib/places/curated";
import { isAirportKind, PLACE_KINDS, type PlaceKind } from "@/lib/places/types";
import { cleanExtras, type ExtraPick, TRAILER_KEY } from "@/lib/pricing/extras";
import { wallMinutes } from "@/lib/fleet/schedule";
import { isBeforeLead, isBeyondHorizon } from "@/lib/time/amsterdam";

/**
 * The journey being booked, as the booking flow holds it between steps. The hero bar sends it to /book in the URL (so it
 * also works without JavaScript, and Back returns to a filled bar); the last step posts it with the visitor's details.
 */
export type Place = { text: string; id: string | null; kind: PlaceKind | null };
export type Stop = { place: string; wait: number };
export type Trip = {
  mode: "oneway" | "hourly";
  from: Place;
  to: Place;
  stops: Stop[];
  /** Hours booked for an hourly trip, or "" when not chosen yet */
  hours: number | "";
  /** Wall-clock "YYYY-MM-DDTHH:mm" in the Netherlands, or "" */
  at: string;
  pax: number;
  /** Large suitcases. Checked against the chosen car's boot. */
  bags: number;
  /** Hand luggage and backpacks. Cabin items, not part of the boot check. */
  small: number;
  /** Whether the visitor has chosen the guests and bags: until then the bar shows a prompt, not a count (QA round 3, bug 7) */
  guestsSet: boolean;
  flight: string;
  /** A fleet key, "advise" for no preference, or "" when not chosen yet. */
  vehicle: string;
  /** The cars the visitor chose, with how many of each. Empty when they have not chosen, or when they ask us to choose. */
  cars: { key: string; count: number }[];
  /** The add-ons chosen on the step after the car (lib/pricing/extras.ts) */
  extras: ExtraPick[];
  /** Selected Close Protection service tier on the add-ons/details step (lib/pricing/close-protection.ts) */
  closeProtectionTier?: CloseProtectionTierKey | null;
  /** Mirrors whether an active Close Protection tier other than None is chosen */
  closeProtection?: boolean;
};

/** One-car forms never take more passengers than the largest car seats. */
export const MAX_PASSENGERS = LARGEST_CAR_SEATS;
/** Large suitcases those one-car forms take, before the chosen car's boot is checked. */
export const MAX_BAGS = 6;
/** Hand luggage and backpacks. They ride in the cabin, so the boot does not cap them. */
export const MAX_SMALL_BAGS = 8;
/** How many of one model the booking flow takes. Other models can be added alongside (the client, 7 Nov 2026). */
export const MAX_PER_CAR = MAX_CARS;
/** The booking flow books several cars, so its party can fill `MAX_CARS` of the largest car. */
export const MAX_GROUP = LARGEST_CAR_SEATS * MAX_CARS;
/** Large suitcases the booking flow takes for its party, before the chosen cars' boots are checked. */
export const MAX_GROUP_BAGS = MAX_BAGS * MAX_CARS;

/** Pickup and drop-off, ignoring case and extra spaces. Empty text never matches. */
export function samePlace(a: string, b: string): boolean {
  const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const left = norm(a);
  const right = norm(b);
  return left.length > 0 && left === right;
}

/** One place in travelling order: where from, each stop on the way, then where to. */
export type RoutePoint = { kind: "from" } | { kind: "to" } | { kind: "stop"; index: number };

/** From, then stops, then to. Hourly trips have no route of places. Blank stops stay, so neighbours can be found around them. */
export function routeSequence(trip: Trip): { point: RoutePoint; text: string }[] {
  if (trip.mode !== "oneway") return [];
  return [
    { point: { kind: "from" }, text: trip.from.text },
    ...trip.stops.map((stop, index) => ({ point: { kind: "stop" as const, index }, text: stop.place })),
    { point: { kind: "to" }, text: trip.to.text },
  ];
}

/**
 * True when two successive non-empty places are the same. A blank is not a place, so it does not separate its
 * neighbours: Home, (empty stop), Home is still a consecutive duplicate. Home, Office, Home is not.
 */
export function hasConsecutivePlaces(places: readonly string[]): boolean {
  let previous = "";
  for (const place of places) {
    if (!place.trim()) continue;
    if (previous && samePlace(previous, place)) return true;
    previous = place;
  }
  return false;
}

/** Which route fields match the place immediately before or after them. */
export function consecutiveRouteFlags(trip: Trip): { from: boolean; to: boolean; stops: boolean[] } {
  const flags = { from: false, to: false, stops: trip.stops.map(() => false) };
  const filled = routeSequence(trip).filter((item) => item.text.trim());
  const mark = (point: RoutePoint) => {
    if (point.kind === "from") flags.from = true;
    else if (point.kind === "to") flags.to = true;
    else flags.stops[point.index] = true;
  };
  for (let i = 1; i < filled.length; i++) {
    if (!samePlace(filled[i - 1].text, filled[i].text)) continue;
    mark(filled[i - 1].point);
    mark(filled[i].point);
  }
  return flags;
}

/** The non-empty place before this field and the one after it, in travelling order. A stop's list hides both. */
export function adjacentPlaceTexts(trip: Trip, point: RoutePoint): string[] {
  const seq = routeSequence(trip);
  const at = seq.findIndex((item) =>
    point.kind === "stop" ? item.point.kind === "stop" && item.point.index === point.index : item.point.kind === point.kind,
  );
  if (at < 0) return [];
  const texts: string[] = [];
  for (let i = at - 1; i >= 0; i--) {
    if (seq[i].text.trim()) {
      texts.push(seq[i].text);
      break;
    }
  }
  for (let i = at + 1; i < seq.length; i++) {
    if (seq[i].text.trim()) {
      texts.push(seq[i].text);
      break;
    }
  }
  return texts;
}

/** Whether the chosen car can seat this party and take these large suitcases. Hand luggage is not part of this. "advise" is not a car yet. */
export function capacityProblem(vehicleKey: string | null | undefined, pax: number, bags: number | null): { passengers: boolean; luggage: boolean } {
  if (!vehicleKey || vehicleKey === "advise") return { passengers: false, luggage: false };
  const car = vehicleByKey(vehicleKey);
  if (!car) return { passengers: false, luggage: false };
  return {
    passengers: pax > (car.specs?.passengers ?? 0),
    luggage: bags != null && bags > bagCapacity(car),
  };
}

/** Whether the chosen cars together seat the party and take its large suitcases. No cars (we choose) is no problem. */
export function carsCapacityProblem(
  cars: readonly { key: string; count: number }[],
  pax: number,
  bags: number | null,
  offered?: readonly OfferedVehicle[],
): { passengers: boolean; luggage: boolean } {
  let seats = 0;
  let boots = 0;
  let any = false;
  for (const pick of cars) {
    const car = vehicleByKey(pick.key);
    const live = offered?.find((o) => o.key === pick.key || (normalizeVehicleKey(o.key) && normalizeVehicleKey(o.key) === normalizeVehicleKey(pick.key)));
    const seatCap = live?.seats ?? car?.specs?.passengers ?? 0;
    const bagCap = live?.bags ?? (car ? bagCapacity(car) : 0);
    if ((!car && !live) || !Number.isInteger(pick.count) || pick.count < 1) continue;
    any = true;
    seats += seatCap * pick.count;
    boots += bagCap * pick.count;
  }
  if (!any) return { passengers: false, luggage: false };
  return { passengers: pax > seats, luggage: bags != null && bags > boots };
}

/** The cars chosen, each model once with its count (1 to MAX_PER_CAR), in fleet order. */
export function cleanCars(cars: readonly { key: string; count: number }[]): Trip["cars"] {
  const counts = new Map<string, number>();
  for (const pick of cars) {
    const raw = pick.key.trim();
    const key = normalizeVehicleKey(raw) ?? raw.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const n = Number(pick.count);
    if (!/^[a-z0-9_]{1,64}$/.test(key) || !Number.isInteger(n) || n < 1) continue;
    counts.set(key, Math.min(MAX_PER_CAR, (counts.get(key) ?? 0) + n));
  }
  const extras = [...counts.keys()].filter((key) => !FLEET.some((vehicle) => vehicle.key === key));
  return [
    ...FLEET.filter((vehicle) => counts.has(vehicle.key)).map((vehicle) => ({ key: vehicle.key, count: counts.get(vehicle.key)! })),
    ...extras.map((key) => ({ key, count: counts.get(key)! })),
  ];
}

const bounded = (n: number, min: number, max: number) => {
  const value = Number.isFinite(n) ? Math.trunc(n) : min;
  return Math.min(max, Math.max(min, value));
};

/**
 * The chosen cars, and a party inside the flow's own limits. Cars that cannot take the party stay selected:
 * the form then explains that, instead of quietly switching the cars or the counts.
 */
export function normalizeTrip(trip: Trip): Trip {
  const pax = bounded(trip.pax, 1, MAX_GROUP);
  const bags = bounded(trip.bags, 0, MAX_GROUP_BAGS);
  const small = bounded(trip.small, 0, MAX_SMALL_BAGS);
  // A trip saved before add-ons existed has none. The trailer only travels behind a car that can tow it (not the Audi
  // e-tron GT), or one the team chooses
  const chosen = cleanCars(trip.cars);
  const carKeys = chosen.length > 0 ? chosen.map((c) => c.key) : trip.vehicle && vehicleByKey(trip.vehicle) ? [trip.vehicle] : [];
  const withCar = carsTowTrailer(carKeys, trip.vehicle === "advise" && chosen.length === 0);
  const extras = cleanExtras(trip.extras ?? []).filter((e) => withCar || e.key !== TRAILER_KEY);
  const closeProtectionTier = normalizeCloseProtectionTier(trip.closeProtectionTier);
  const closeProtection = Boolean(closeProtectionTier);
  if (chosen.length > 0) return { ...trip, pax, bags, small, extras, closeProtectionTier, closeProtection, cars: chosen, vehicle: chosen[0].key };
  const named = trip.vehicle && trip.vehicle !== "advise" ? vehicleByKey(trip.vehicle) : undefined;
  if (named) return { ...trip, pax, bags, small, extras, closeProtectionTier, closeProtection, cars: [{ key: named.key, count: 1 }], vehicle: named.key };
  return { ...trip, pax, bags, small, extras, closeProtectionTier, closeProtection, cars: [], vehicle: trip.vehicle === "advise" ? "advise" : "" };
}
export const emptyPlace = (): Place => ({ text: "", id: null, kind: null });
export const emptyTrip = (): Trip => ({
  mode: "oneway",
  from: emptyPlace(),
  to: emptyPlace(),
  stops: [],
  hours: "",
  at: "",
  pax: 1,
  bags: 0,
  small: 0,
  guestsSet: false,
  flight: "",
  vehicle: "",
  cars: [],
  extras: [],
  closeProtectionTier: null,
  closeProtection: false,
});

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
// What the server accepts as a flight (lib/quotes/validation.ts): an airline flight or an aircraft's registration
const FLIGHT = /^[A-Z0-9][A-Z0-9 -]{1,11}$/;
const clampInt = (raw: string | null, min: number, max: number, fallback: number) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const kindOf = (raw: string | null): PlaceKind | null => ((PLACE_KINDS as readonly string[]).includes(raw ?? "") ? (raw as PlaceKind) : null);
const text = (raw: string | null, max = 200) => (raw ?? "").trim().slice(0, max);

/** The kind of a place: what the suggestion said, else what we can tell from its name ("Schiphol"). */
export const placeKind = (p: Place): PlaceKind | null => p.kind ?? (p.text ? curatedKind(p.text) : null);
export const involvesAirport = (trip: Trip) =>
  isAirportKind(placeKind(trip.from)) || (trip.mode === "oneway" && isAirportKind(placeKind(trip.to)));
export const pickupAtAirport = (trip: Trip) => isAirportKind(placeKind(trip.from));

/**
 * The service the team sees. Not asked of the visitor: an hourly booking is hourly, a trip to or from an airport is an
 * airport transfer, and anything else is business travel unless the visitor says it is a private occasion.
 */
export function serviceFor(trip: Trip, purpose: "business" | "private"): Service {
  if (trip.mode === "hourly") return "hourly";
  if (involvesAirport(trip)) return "airport_transfer";
  return purpose === "private" ? "private_occasion" : "business_travel";
}

/** Reads a trip from /book's query string, ignoring anything malformed (it is typed in by whoever has the link). */
export function tripFromParams(params: URLSearchParams): Trip {
  const trip = emptyTrip();
  trip.mode = params.get("mode") === "hourly" ? "hourly" : "oneway";
  trip.from = { text: text(params.get("from")), id: text(params.get("fromId"), 300) || null, kind: kindOf(params.get("fromKind")) };
  trip.to = { text: text(params.get("to")), id: text(params.get("toId"), 300) || null, kind: kindOf(params.get("toKind")) };
  const waits = params.getAll("wait");
  trip.stops = params
    .getAll("stop")
    .map((place, i) => ({ place: text(place), wait: asWait(waits[i]) }))
    .filter((s) => s.place)
    .slice(0, MAX_STOPS);
  const hours = clampInt(params.get("hours"), 1, 24, 0);
  // Accept any offered duration; the live Settings minimum is enforced when the visitor picks hours.
  trip.hours = hourlyDurations(1).includes(hours) ? hours : "";
  trip.at = WALL_CLOCK.test(params.get("at") ?? "") ? params.get("at")! : "";
  const pax = Number(params.get("pax"));
  if (Number.isInteger(pax)) trip.pax = pax;
  const bags = Number(params.get("bags"));
  if (Number.isInteger(bags)) trip.bags = bags;
  const small = Number(params.get("small"));
  if (Number.isInteger(small)) trip.small = small;
  trip.guestsSet = params.has("pax");
  trip.flight = text(params.get("flight"), 12);
  const vehicle = normalizeVehicleKey(params.get("vehicle")) ?? params.get("vehicle") ?? "";
  const vehicleSlug = vehicle.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  trip.vehicle = (VEHICLE_CHOICES as readonly string[]).includes(vehicle) || /^[a-z0-9_]{1,64}$/.test(vehicleSlug) ? (normalizeVehicleKey(vehicle) ?? vehicleSlug) : "";
  trip.cars = carsFromParam(params.get("cars"));
  // "champagne:1|chocolates.dairy_free:2": the add-ons, kept when the visitor goes back to the bar to change the journey
  trip.extras = cleanExtras(
    (params.get("extras") ?? "").split("|").filter(Boolean).map((part) => {
      const [item, count] = part.split(":");
      const [key, option] = item.split(".");
      return { key, option, count: Number(count) };
    }),
  );
  trip.closeProtectionTier = normalizeCloseProtectionTier(params.get("cp"));
  if (trip.cars.length === 0 && trip.vehicle && trip.vehicle !== "advise") {
    const key = normalizeVehicleKey(trip.vehicle) ?? trip.vehicle;
    if (/^[a-z0-9_]{1,64}$/.test(key)) trip.cars = [{ key, count: 1 }];
  }
  return normalizeTrip(trip);
}

// "audi:2|cadillac_escalade:1"
const carsFromParam = (raw: string | null): Trip["cars"] =>
  cleanCars(
    (raw ?? "").split("|").filter(Boolean).map((part) => {
      const [key, count] = part.split(":");
      return { key, count: Number(count) };
    }),
  );

/** The trip as query parameters for /book: only what is set, so links stay short. */
export function tripToParams(trip: Trip): URLSearchParams {
  const p = new URLSearchParams();
  if (trip.mode === "hourly") p.set("mode", "hourly");
  const place = (key: string, v: Place) => {
    if (!v.text) return;
    p.set(key, v.text);
    if (v.id) p.set(`${key}Id`, v.id);
    if (v.kind) p.set(`${key}Kind`, v.kind);
  };
  place("from", trip.from);
  if (trip.mode === "oneway") {
    place("to", trip.to);
    for (const s of trip.stops.filter((s) => s.place.trim())) {
      p.append("stop", s.place.trim());
      p.append("wait", String(s.wait));
    }
  } else p.set("hours", String(trip.hours));
  if (trip.at) p.set("at", trip.at);
  if (trip.guestsSet) {
    p.set("pax", String(trip.pax));
    p.set("bags", String(trip.bags));
    p.set("small", String(trip.small));
  }
  if (trip.flight.trim() && pickupAtAirport(trip)) p.set("flight", trip.flight.trim());
  if (trip.vehicle) p.set("vehicle", trip.vehicle);
  if (trip.cars.length > 0) p.set("cars", trip.cars.map((c) => `${c.key}:${c.count}`).join("|"));
  if (trip.extras.length > 0) p.set("extras", trip.extras.map((e) => `${e.key}${e.option ? `.${e.option}` : ""}:${e.count}`).join("|"));
  if (trip.closeProtectionTier) p.set("cp", trip.closeProtectionTier);
  return p;
}

/** The trip as the fields the quote actions read (lib/quotes/actions.ts, lib/corporate/portal-actions.ts). */
export function tripFields(trip: Trip, purpose: "business" | "private"): [string, string][] {
  const cpTier = normalizeCloseProtectionTier(trip.closeProtectionTier);
  const cpLabel = cpTier ? closeProtectionPackageTitle(cpTier) : "";
  const cpRateCents = cpTier ? (closeProtectionRateCents(cpTier) ?? 0) : 0;
  const fields: [string, string][] = [
    ["collection", trip.from.text],
    ["pickupPlaceId", trip.from.id ?? ""],
    ["pickupAt", trip.at],
    ["service", serviceFor(trip, purpose)],
    ["tripPurpose", purpose],
    ["passengers", String(trip.pax)],
    ["luggage", String(trip.bags)],
    ["handLuggage", String(trip.small)],
    ["flightNumber", pickupAtAirport(trip) ? trip.flight.trim() : ""],
    ["vehicle", trip.cars[0]?.key ?? trip.vehicle],
    ["vehicles", trip.cars.length > 0 ? JSON.stringify(trip.cars) : ""],
    ["extras", trip.extras.length > 0 ? JSON.stringify(trip.extras) : ""],
    ["closeProtection", cpTier ? "1" : "0"],
    ["closeProtectionSelected", cpTier ? "true" : "false"],
    ["closeProtectionTier", cpTier ?? ""],
    ["closeProtectionLabel", cpLabel],
    ["closeProtectionRateCents", String(cpRateCents)],
  ];
  if (trip.mode === "hourly") fields.push(["durationHours", String(trip.hours)]);
  else {
    fields.push(["destination", trip.to.text], ["destinationPlaceId", trip.to.id ?? ""]);
    for (const s of trip.stops.filter((s) => s.place.trim())) fields.push(["destinations", s.place.trim()], ["destinationWaits", String(s.wait)]);
  }
  return fields;
}

/** Which of the trip's fields are missing or wrong, by the action's field names, so the bar can mark them. */
export type TripField = "collection" | "destination" | "consecutivePlace" | "pickupAt" | "durationHours" | "guests" | "flightNumber";
export function tripProblems(trip: Trip, nowWallClock: string, leadMinutes?: number): TripField[] {
  const problems: TripField[] = [];
  if (!trip.from.text.trim()) problems.push("collection");
  if (trip.mode === "oneway" && !trip.to.text.trim()) problems.push("destination");
  // Home → Office → Home is allowed. Home → Home, or a stop that repeats the place beside it, is not.
  if (trip.mode === "oneway" && hasConsecutivePlaces(routeSequence(trip).map((item) => item.text))) problems.push("consecutivePlace");
  if (trip.mode === "hourly" && trip.hours === "") problems.push("durationHours");
  // Dutch wall-clock minutes, the same scale as the server. Parsing the text with `new Date` would use the browser's zone and reject a time that is still ahead in the Netherlands.
  if (wallMinutes(trip.at) === null || isBeforeLead(trip.at, nowWallClock, leadMinutes) || isBeyondHorizon(trip.at, nowWallClock)) problems.push("pickupAt");
  if (!trip.guestsSet) problems.push("guests");
  if (pickupAtAirport(trip) && trip.flight.trim() && !FLIGHT.test(trip.flight.trim().toUpperCase().replace(/\s+/g, " "))) problems.push("flightNumber");
  return problems;
}

/** "Schiphol → Hotel Des Indes" for the trip chip and summaries. */
export const shortPlace = (p: Place) => p.text.split(",")[0].trim();
export const isTripReady = (trip: Trip, nowWallClock: string, leadMinutes?: number) => tripProblems(trip, nowWallClock, leadMinutes).length === 0;