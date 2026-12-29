import "server-only";
import {
  capacityProblem,
  tripFields,
  emptyTrip,
  MAX_BAGS,
  MAX_PASSENGERS,
  MAX_SMALL_BAGS,
  normalizeTrip,
  type Trip,
} from "@/app/[locale]/_components/booking/trip";
import { db } from "@/lib/db";
import { vehicles } from "@/lib/db/schema";
import { VEHICLE_CHOICES, fleetPicks, normalizeVehicleKey, switchedOffKeys, type FleetPick } from "@/lib/fleet/vehicles";
import { draftVehiclePicks, recommendBookableVehicle, towBarFlags, withoutUnsupportedTrailer } from "@/lib/fleet/bookable";
import { comingSoon } from "@/lib/fleet/catalog";
import type { Locale } from "@/lib/i18n/config";
import { cleanPhoneInput } from "@/lib/phone";
import { plain } from "./plain";
import { PLACE_KINDS, type PlaceKind } from "@/lib/places/types";
import { cleanExtras, extrasLine, type ExtraNames, type ExtraPick } from "@/lib/pricing/extras";
import { normalizeConciergeDraft } from "@/lib/concierge/draft-choices";
import {
  closeProtectionPackageTitle,
  closeProtectionRateCents,
  formatCloseProtectionBadgeEuro,
  normalizeCloseProtectionTier,
  CLOSE_PROTECTION_TIERS,
  type CloseProtectionTierKey,
} from "@/lib/pricing/close-protection";
import { COUNTRY_CODES, hourlyDurations } from "@/lib/quotes/constants";
import { MAX_STOPS, asWait } from "@/lib/quotes/stops";
import { MIN_HOURS } from "@/lib/pricing/rates";
import { amsterdamNow, quoteSchema, type QuoteMessages } from "@/lib/quotes/validation";

export type Draft = {
  mode?: "oneway" | "hourly";
  from?: string;
  to?: string;
  fromKind?: PlaceKind;
  toKind?: PlaceKind;
  /** Place id from the verified location selector, when the visitor picked one. */
  fromId?: string;
  toId?: string;
  fromLat?: number;
  fromLng?: number;
  toLat?: number;
  toLng?: number;
  stops?: { place: string; wait: number }[];
  hours?: number;
  at?: string;
  ret?: string;
  passengers?: number;
  bags?: number;
  small?: number;
  flight?: string;
  vehicle?: string;
  /** Cars chosen for this booking, each with a quantity. The same shape the website booking form stores. */
  vehicles?: FleetPick[];
  who?: "me" | "other";
  purpose?: "business" | "private";
  company?: string;
  kvk?: string;
  name?: string;
  email?: string;
  phone?: string;
  passengerName?: string;
  passengerPhone?: string;
  notes?: string;
  extras?: ExtraPick[];
  /** A close-protection package, or "none" once the visitor has declined. */
  closeProtection?: CloseProtectionTierKey | "none";
};
export type DraftKey = keyof Draft;

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const coord = (v: unknown, min: number, max: number) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const text = (max: number) => (v: unknown) => {
  const clean = typeof v === "string" ? plain(v).trim().replace(/[ \t]+/g, " ").slice(0, max) : "";
  return clean || undefined;
};
const whole = (min: number, max: number) => (v: unknown) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
const clampedWhole = (min: number, max: number) => (v: unknown) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : undefined;
};
const oneOf = <T extends string>(options: readonly T[]) => (v: unknown) =>
  typeof v === "string" && (options as readonly string[]).includes(v) ? (v as T) : undefined;

const CLEAN: { [K in DraftKey]-?: (v: unknown) => Draft[K] | undefined } = {
  mode: oneOf(["oneway", "hourly"] as const),
  from: text(200),
  to: text(200),
  fromKind: oneOf(PLACE_KINDS),
  toKind: oneOf(PLACE_KINDS),
  fromId: text(300),
  toId: text(300),
  fromLat: (v) => coord(v, -90, 90),
  fromLng: (v) => coord(v, -180, 180),
  toLat: (v) => coord(v, -90, 90),
  toLng: (v) => coord(v, -180, 180),
  stops: (v) => {
    if (!Array.isArray(v)) return undefined;
    return v
      .map((s) =>
        s && typeof s === "object"
          ? { place: text(200)((s as { place?: unknown }).place), wait: asWait((s as { wait?: unknown }).wait) }
          : null,
      )
      .filter((s): s is { place: string; wait: number } => Boolean(s?.place))
      .slice(0, MAX_STOPS);
  },
  hours: (v) => {
    const h = whole(1, 24)(v);
    return h !== undefined && hourlyDurations(1).includes(h) ? h : undefined;
  },
  at: (v) => (typeof v === "string" && WALL_CLOCK.test(v.trim()) ? v.trim() : undefined),
  ret: () => undefined,
  passengers: clampedWhole(1, MAX_PASSENGERS),
  bags: clampedWhole(0, MAX_BAGS),
  small: clampedWhole(0, MAX_SMALL_BAGS),
  flight: text(12),
  vehicle: (v) => {
    if (typeof v !== "string") return undefined;
    const trimmed = v.trim();
    if (!trimmed) return undefined;
    const key = normalizeVehicleKey(trimmed) ?? trimmed;
    if ((VEHICLE_CHOICES as readonly string[]).includes(key)) return key;
    if (/^[a-z0-9][a-z0-9_-]{0,80}$/i.test(key)) return key;
    return undefined;
  },
  vehicles: (v) => {
    const source = Array.isArray(v) ? v : v == null ? [] : [v];
    const picks = fleetPicks(
      source.map((item) => {
        if (typeof item === "string") return { key: item, count: 1 };
        if (!item || typeof item !== "object") return item;
        const record = item as Record<string, unknown>;
        const count = record.count ?? record.quantity ?? record.qty ?? 1;
        return { key: record.key ?? record.id, count: typeof count === "string" ? Number(count) : count };
      }),
    );
    return picks.length > 0 ? picks : undefined;
  },
  who: oneOf(["me", "other"] as const),
  purpose: oneOf(["business", "private"] as const),
  company: text(160),
  kvk: text(24),
  name: text(120),
  email: (v) => (typeof v === "string" && plain(v).trim() ? plain(v).trim().toLowerCase().slice(0, 200) : undefined),
  phone: text(30),
  passengerName: text(120),
  passengerPhone: text(30),
  notes: text(2000),
  closeProtection: (v) => {
    if (v === "none") return "none";
    return normalizeCloseProtectionTier(v) ?? undefined;
  },
  extras: (v) => {
    if (!Array.isArray(v)) return undefined;
    if (v.length === 0) return [];
    const picks = cleanExtras(
      v.map((item) => {
        if (typeof item === "string") return { key: item, count: 1 };
        if (!item || typeof item !== "object") return item;
        const record = item as Record<string, unknown>;
        const count = record.count ?? record.quantity ?? record.qty;
        return {
          key: record.key ?? record.id,
          option: record.option,
          count: typeof count === "string" ? Number(count) : count,
        };
      }),
    );
    return picks.length > 0 ? picks : undefined;
  },
};
const KEYS = Object.keys(CLEAN) as DraftKey[];

export function cleanDraft(raw: unknown): Draft {
  const out: Record<string, unknown> = {};
  const source = normalizeConciergeDraft(raw);
  if (raw && typeof raw === "object") {
    for (const key of KEYS) {
      const value = CLEAN[key](source[key]);
      if (value !== undefined) out[key] = value;
    }
  }
  return out as Draft;
}

export function applyPatch(draft: Draft, patch: unknown): { draft: Draft; rejected: string[] } {
  const next: Record<string, unknown> = { ...draft };
  const rejected: string[] = [];
  if (!patch || typeof patch !== "object") {
    return { draft: cleanDraft(next), rejected: ["(the changes were not an object)"] };
  }
  for (const [key, raw] of Object.entries(patch as Record<string, unknown>)) {
    if (!(KEYS as string[]).includes(key)) {
      rejected.push(key);
      continue;
    }
    if (raw === null || (typeof raw === "string" && raw.trim() === "")) {
      const sticky = key === "from" || key === "to" || key === "at" || key === "name" || key === "email" || key === "phone" || key === "vehicle" || key === "passengerName" || key === "company" || key === "kvk";
      if (sticky && next[key] != null && next[key] !== "") {
        rejected.push(key);
        continue;
      }
      delete next[key];
      continue;
    }
    if (key === "ret") {
      rejected.push("ret (return journeys are not offered: tell the visitor each ride is booked separately)");
      continue;
    }
    const value = CLEAN[key as DraftKey](raw);
    if (value === undefined) rejected.push(key);
    else next[key] = value;
  }
  return { draft: cleanDraft(next), rejected };
}

export function splitPhone(raw: string): { country: string; number: string } {
  const typed = raw.trim();
  const international = /^(\+|00)/.test(typed);
  if (international) {
    const digits = typed.replace(/^(\+|00)/, "").replace(/\D/g, "");
    const code = COUNTRY_CODES.map(([c]) => c as string)
      .filter((c) => digits.startsWith(c))
      .sort((a, b) => b.length - a.length)[0];
    if (code) return { country: code, number: cleanPhoneInput(digits.slice(code.length), code) };
    return { country: "", number: typed };
  }
  return { country: "31", number: cleanPhoneInput(typed, "31") };
}

const FIELD_OF: Record<string, DraftKey> = {
  collection: "from",
  destination: "to",
  pickupAt: "at",
  durationHours: "hours",
  passengers: "passengers",
  luggage: "bags",
  handLuggage: "small",
  flightNumber: "flight",
  name: "name",
  email: "email",
  phoneCountry: "phone",
  phone: "phone",
  passengerName: "passengerName",
  passengerPhone: "passengerPhone",
  passengerPhoneCountry: "passengerPhone",
  notes: "notes",
  vehicle: "vehicle",
  service: "mode",
};

export function tripOf(draft: Draft, canTowByKey?: Record<string, boolean>): Trip {
  const trip = emptyTrip();
  trip.mode = draft.mode ?? "oneway";
  trip.from = { text: draft.from ?? "", id: draft.fromId ?? null, kind: draft.fromKind ?? null };
  trip.to = { text: trip.mode === "oneway" ? (draft.to ?? "") : "", id: trip.mode === "oneway" ? (draft.toId ?? null) : null, kind: draft.toKind ?? null };
  trip.stops = trip.mode === "oneway" ? (draft.stops ?? []) : [];
  trip.hours = trip.mode === "hourly" ? (draft.hours ?? "") : "";
  trip.at = draft.at ?? "";
  trip.pax = draft.passengers ?? 1;
  trip.bags = draft.bags ?? 0;
  trip.small = draft.small ?? 0;
  trip.guestsSet = draft.passengers !== undefined;
  trip.flight = draft.flight ?? "";
  trip.vehicle = (draft.vehicle as Trip["vehicle"] | undefined) ?? "advise";
  trip.extras = draft.extras ?? [];
  const protection = draft.closeProtection && draft.closeProtection !== "none" ? draft.closeProtection : null;
  trip.closeProtectionTier = protection;
  trip.closeProtection = Boolean(protection);
  const picks = draftVehiclePicks(draft);
  if (picks.length > 0) {
    trip.cars = picks;
    trip.vehicle = picks[0].key;
  } else {
    const chosen = trip.vehicle !== "advise" ? normalizeVehicleKey(trip.vehicle) : undefined;
    if (chosen) trip.cars = [{ key: chosen, count: 1 }];
  }
  return normalizeTrip(trip, canTowByKey);
}

export type Summary = {
  mode: "oneway" | "hourly";
  from: string;
  to: string;
  stops: { place: string; wait: number }[];
  hours: number | null;
  when: string;
  returning: string | null;
  passengers: number;
  bags: number;
  small: number;
  car: string | null;
  flight: string | null;
  name: string;
  email: string;
  phone: string;
  passengerName: string | null;
  passengerPhone: string | null;
  notes: string | null;
  extras?: string | null;
  company?: string | null;
  kvk?: string | null;
  closeProtection?: string | null;
};

export type Assessment = {
  missing: DraftKey[];
  errors: Partial<Record<DraftKey, string>>;
  ready: boolean;
  form?: [string, string][];
  summary?: Summary;
};

export function whenLabel(wallClock: string, locale: Locale) {
  if (!WALL_CLOCK.test(wallClock)) return wallClock;
  const date = new Date(`${wallClock}:00Z`);
  if (Number.isNaN(date.getTime())) return wallClock;
  return new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

export function todayLabel() {
  try {
    const now = amsterdamNow();
    return `${whenLabel(now, "en")} (Netherlands time, ${now.replace("T", " ")})`;
  } catch {
    return new Date().toISOString().slice(0, 16).replace("T", " ");
  }
}

export async function switchedOffVehicleKeys(): Promise<ReadonlySet<string>> {
  try {
    const rows = await db.select({ id: vehicles.id, modelKey: vehicles.modelKey, status: vehicles.status }).from(vehicles);
    return new Set(switchedOffKeys(rows));
  } catch (error) {
    console.error("Failed to read vehicle availability:", error);
    return new Set();
  }
}

export async function unavailableVehicleKeys(): Promise<ReadonlySet<string>> {
  let soon: string[] = [];
  try {
    soon = Object.keys(await comingSoon());
  } catch (error) {
    console.error("Failed to read coming soon vehicles:", error);
  }
  try {
    const rows = await db.select({ id: vehicles.id, modelKey: vehicles.modelKey, status: vehicles.status }).from(vehicles);
    return new Set([...switchedOffKeys(rows), ...soon]);
  } catch (error) {
    console.error("Failed to read vehicle availability:", error);
    return new Set(soon);
  }
}

export const forModel = (draft: Draft): Record<string, unknown> =>
  Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, typeof v === "string" && v.length > 300 ? `${v.slice(0, 300)}…` : v]));

export function assess(
  draft: Draft,
  messages: QuoteMessages,
  locale: Locale,
  unavailable: ReadonlySet<string> = new Set(),
  names?: ExtraNames,
  leadMinutes?: number,
  minHours = MIN_HOURS,
  bookable?: readonly { key: string; name?: string; seats?: number | null; bags?: number | null; canTowTrailer?: boolean }[],
  bookableAddons?: ReadonlySet<string>,
): Assessment {
  draft = withoutUnsupportedTrailer(draft, bookable ?? []);
  const mode = draft.mode ?? "oneway";
  const missing: DraftKey[] = [];
  if (!draft.from) missing.push("from");
  if (mode === "oneway" && !draft.to) missing.push("to");
  if (mode === "hourly" && !draft.hours) missing.push("hours");
  if (!draft.at) missing.push("at");
  if (draft.passengers === undefined) missing.push("passengers");
  if (draft.bags === undefined) missing.push("bags");
  if (!draft.name?.trim()) missing.push("name");
  const emailOk = typeof draft.email === "string" && /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(draft.email.trim());
  if (!emailOk) missing.push("email");
  if (!draft.phone) missing.push("phone");
  if (!draft.purpose) missing.push("purpose");
  if (draft.passengerPhone && !draft.passengerName) missing.push("passengerName");
  if (!draft.vehicle && draftVehiclePicks(draft).length === 0) missing.push("vehicle");
  if (missing.length === 0 && draft.extras === undefined) missing.push("extras");
  // A business trip cannot be confirmed until the company and its 8-digit KVK / CoC are stored.
  // An unset occasion is not treated as business here.
  if (draft.purpose === "business") {
    if (!draft.company?.trim()) missing.push("company");
    const kvkDigits = String(draft.kvk ?? "").replace(/\D/g, "");
    if (kvkDigits.length !== 8) missing.push("kvk");
  }

  const trip = tripOf(draft, towBarFlags(bookable ?? []));
  const phone = draft.phone ? splitPhone(draft.phone) : null;
  const passengerPhone = draft.passengerPhone ? splitPhone(draft.passengerPhone) : null;
  const purpose = draft.purpose ?? "business";
  const form: [string, string][] = [
    ...tripFields(trip, purpose),
    ["name", draft.name ?? ""],
    ["email", draft.email ?? ""],
    ["phoneCountry", phone?.country ?? "31"],
    ["phone", phone?.number ?? ""],
    ["notes", draft.notes ?? ""],
    ["locale", locale],
  ];
  if (draft.passengerName) {
    form.push(["passengerName", draft.passengerName]);
    if (passengerPhone) {
      form.push(["passengerPhoneCountry", passengerPhone.country || phone?.country || "31"], ["passengerPhone", passengerPhone.number]);
    }
  }
  if (purpose === "business") {
    if (draft.company) form.push(["entity", draft.company]);
    const kvk = String(draft.kvk ?? "").replace(/\D/g, "");
    if (kvk.length === 8) form.push(["entityKvk", kvk]);
  }

  const values: Record<string, unknown> = {};
  for (const [k, v] of form) values[k] = v;
  const parsed = quoteSchema(messages, (draft.stops ?? []).map((stop) => stop.place), leadMinutes, minHours).safeParse({
    ...values,
    passengers: values.passengers || undefined,
    vehicle: values.vehicle || undefined,
    notes: values.notes || undefined,
  });
  const errors: Partial<Record<DraftKey, string>> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = FIELD_OF[String(issue.path[0])];
      if (key && draft[key] !== undefined && !(key in errors)) errors[key] = issue.message;
    }
  }
  if (phone && !phone.country && !errors.phone) errors.phone = messages.phoneCountryInvalid;
  const chosenKeys = draftVehiclePicks(draft).map((pick) => pick.key);
  const bookableKeys = bookable
    ? new Set(bookable.flatMap((offer) => [offer.key, normalizeVehicleKey(offer.key) ?? offer.key]))
    : null;
  if (
    chosenKeys.some((key) => {
      const normalized = normalizeVehicleKey(key) ?? key;
      if (unavailable.has(key) || unavailable.has(normalized)) return true;
      return Boolean(bookableKeys && !bookableKeys.has(key) && !bookableKeys.has(normalized));
    })
  ) {
    errors.vehicle = "That car is not available at the moment: offer another, or no preference.";
  }
  if (bookableAddons && (draft.extras ?? []).some((extra) => !bookableAddons.has(extra.key))) {
    errors.extras = "That add-on is not available at the moment. Offer another, or continue without it.";
  }
  if (draft.vehicle && draft.vehicle !== "advise" && !errors.vehicle && chosenKeys.length <= 1) {
    const fit = capacityProblem(draft.vehicle, draft.passengers ?? 1, draft.bags ?? null);
    if (fit.passengers || fit.luggage) {
      errors.vehicle = fit.passengers && fit.luggage ? messages.vehicleBoth : fit.passengers ? messages.vehiclePassengers : messages.vehicleLuggage;
    }
  }

  const ready = missing.length === 0 && parsed.success && Object.keys(errors).length === 0;
  if (!ready) return { missing, errors, ready: false };

  const need = { pax: draft.passengers ?? 1, bags: draft.bags ?? 0 };
  const advicePool = bookable ?? [];
  const suggestedKey = draft.vehicle === "advise" ? recommendBookableVehicle(advicePool, need)?.key : undefined;
  const suggestedOffer = suggestedKey ? advicePool.find((offer) => offer.key === suggestedKey) : undefined;
  const suggestionFits = Boolean(
    suggestedOffer &&
      (suggestedOffer.bags ?? 0) >= need.bags &&
      (suggestedOffer.seats ?? 0) >= need.pax,
  );
  const chosenPicks = draftVehiclePicks(draft);
  const nameOf = (key: string) =>
    bookable?.find((offer) => offer.key === key || normalizeVehicleKey(offer.key) === key)?.name
    ?? key;
  const car = chosenPicks.length > 0
    ? chosenPicks.map((pick) => `${pick.count > 1 ? `${pick.count} × ` : ""}${nameOf(pick.key)}`).join(", ")
    : draft.vehicle && draft.vehicle !== "advise"
      ? nameOf(draft.vehicle)
      : suggestionFits && suggestedOffer
        ? (suggestedOffer.name ?? suggestedOffer.key)
        : null;

  if (chosenPicks.length > 0) {
    const encoded = JSON.stringify(chosenPicks);
    const vehicleAt = form.findIndex(([key]) => key === "vehicle");
    if (vehicleAt >= 0) form[vehicleAt] = ["vehicle", chosenPicks[0].key];
    else form.push(["vehicle", chosenPicks[0].key]);
    const listAt = form.findIndex(([key]) => key === "vehicles");
    if (listAt >= 0) form[listAt] = ["vehicles", encoded];
    else form.push(["vehicles", encoded]);
  } else if (suggestionFits && suggestedOffer) {
    const encoded = JSON.stringify([{ key: suggestedOffer.key, count: 1 }]);
    const vehicleAt = form.findIndex(([key]) => key === "vehicle");
    if (vehicleAt >= 0) form[vehicleAt] = ["vehicle", suggestedOffer.key];
    else form.push(["vehicle", suggestedOffer.key]);
    const listAt = form.findIndex(([key]) => key === "vehicles");
    if (listAt >= 0) form[listAt] = ["vehicles", encoded];
    else form.push(["vehicles", encoded]);
  }

  const national = (p: { country: string; number: string } | null, fallback: string) => (p ? `+${p.country || fallback} ${p.number}` : "");
  return {
    missing,
    errors,
    ready: true,
    form,
    summary: {
      mode,
      from: draft.from!,
      to: mode === "oneway" ? draft.to! : "",
      stops: mode === "oneway" ? (draft.stops ?? []) : [],
      hours: mode === "hourly" ? draft.hours! : null,
      when: whenLabel(draft.at!, locale),
      returning: null,
      passengers: draft.passengers!,
      bags: draft.bags ?? 0,
      small: draft.small ?? 0,
      car,
      flight: draft.flight && form.some(([k, v]) => k === "flightNumber" && v) ? draft.flight : null,
      name: draft.name!,
      email: draft.email!,
      phone: national(phone, "31"),
      passengerName: draft.passengerName ?? null,
      passengerPhone: draft.passengerName && passengerPhone ? national(passengerPhone, phone?.country ?? "31") : null,
      notes: draft.notes ?? null,
      extras: names ? extrasLine(names, withoutUnsupportedTrailer(draft, bookable ?? []).extras ?? []) : null,
      company: draft.company ?? null,
      kvk: draft.kvk ?? null,
      closeProtection: protectionLabel(draft),
    },
  };
}

function protectionLabel(draft: Draft): string | null {
  if (!draft.closeProtection || draft.closeProtection === "none") return null;
  const tier = draft.closeProtection;
  const def = CLOSE_PROTECTION_TIERS[tier];
  const title = closeProtectionPackageTitle(tier);
  if (def.onRequest) return `${title} — On request`;
  const cents = closeProtectionRateCents(tier) ?? 0;
  return `${title} — ${formatCloseProtectionBadgeEuro(cents)} excl. VAT`;
}