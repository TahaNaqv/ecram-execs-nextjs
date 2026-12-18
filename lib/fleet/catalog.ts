import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { galleryImages } from "@/lib/fleet/gallery-images";
import { canonicalVehicleKey, readCanonicalVehicles, type CanonicalVehicleRow } from "@/lib/fleet/repository";
import { bagCapacity, displayVehicleName, FLEET, isTrailerVehicle, normalizeVehicleKey, offerIsSoon, vehicleByKey, vehicleModel, type OfferedVehicle } from "@/lib/fleet/vehicles";
import {
  cleanComingSoon as cleanComingSoonValue,
  fleetSoonModels,
  MAX_EXPECTED_LENGTH as SOON_MAX,
  TRAILER_SOON_KEY,
  type ComingSoon as ComingSoonMap,
  type SoonModel,
} from "@/lib/fleet/coming-soon";
import { TRAILER_GALLERY } from "@/lib/pricing/extras";
import { extraKmRate, hourlyRate, kmPerHour, RATE_OVERRIDES_KEY, type DayKind, type RateOverrides } from "@/lib/pricing/rates";

/** Retained tag identifier for invalidation compatibility. */
export const FLEET_CACHE_TAG = "fleet";

export type { OfferedVehicle };

export type CustomRates = Record<string, Partial<Record<DayKind, number>>>;

type CatalogRow = CanonicalVehicleRow;

function ratesOf(row: Pick<CatalogRow, "rateWeekday" | "rateSaturday" | "rateSunday">): OfferedVehicle["rates"] {
  if (row.rateWeekday == null && row.rateSaturday == null && row.rateSunday == null) return null;
  const weekday = row.rateWeekday ?? row.rateSaturday ?? row.rateSunday ?? 0;
  return {
    weekday,
    saturday: row.rateSaturday ?? weekday,
    sunday: row.rateSunday ?? weekday,
  };
}

/** Live uncached query so edits made in Fleet Overview reflect immediately in user booking & pricing flows. */
async function readAllVehicleCatalogRows(): Promise<CatalogRow[]> {
  return readCanonicalVehicles();
}

/** Every registered vehicle, including rows that were previously hidden by the listed flag. */
async function registeredRows(): Promise<CatalogRow[]> {
  try {
    return await readAllVehicleCatalogRows();
  } catch (error) {
    console.error("[fleet] vehicles could not be read", error);
    return [];
  }
}

export async function liveRateOverrides(): Promise<RateOverrides> {
  try {
    const [settingRows, rows] = await Promise.all([
      db
        .select({ value: schema.appSettings.value })
        .from(schema.appSettings)
        .where(eq(schema.appSettings.key, RATE_OVERRIDES_KEY))
        .limit(1)
        .catch(() => [] as { value: unknown }[]),
      readAllVehicleCatalogRows().catch(() => [] as CatalogRow[]),
    ]);

    const overrides: RateOverrides =
      settingRows[0]?.value && typeof settingRows[0].value === "object"
        ? structuredClone(settingRows[0].value as RateOverrides)
        : {};

    // Overlay live public rates saved directly on vehicle rows (preferring available rows first, ordered newest updated first)
    const sorted = [...rows].sort((a, b) => Number(b.status === "available") - Number(a.status === "available"));
    const seen = new Set<string>();
    for (const row of sorted) {
      if (!row.id) continue;
      const key = vehicleModel(row) ?? row.id;
      if (seen.has(key)) continue;
      seen.add(key);

      const pubPatch: Partial<Record<DayKind, number>> = { ...(overrides[key]?.public ?? {}) };
      if (row.rateWeekday != null) pubPatch.weekday = row.rateWeekday;
      if (row.rateSaturday != null) pubPatch.saturday = row.rateSaturday;
      if (row.rateSunday != null) pubPatch.sunday = row.rateSunday;
      const next = { ...(overrides[key] ?? {}) };
      if (Object.keys(pubPatch).length > 0) {
        next.public = pubPatch;
      }
      if (!isTrailerVehicle(row) && row.includedKmPerHour != null) next.includedKmPerHour = row.includedKmPerHour;
      if (row.corporateRatePerKm != null) next.corporateRatePerKm = row.corporateRatePerKm;
      if (row.publicRatePerKm != null) next.publicRatePerKm = row.publicRatePerKm;
      if (Object.keys(next).length > 0) {
        overrides[key] = next;
      }
    }

    return overrides;
  } catch (error) {
    console.error("[fleet] rate overrides could not be read", error);
    return {};
  }
}

/**
 * Models shown but not yet bookable, with when they are expected ("Q2 2027"), the client 27 Nov 2026: the booking form shows
 * them greyed out and the server refuses them. The team switches a model between "coming soon" and bookable on the
 * vehicles page (app_settings "coming_soon"). Persisted settings are the source of truth for fleet and upcoming models.
 */
export type ComingSoon = ComingSoonMap;
export const COMING_SOON_KEY = "coming_soon";
export const MAX_EXPECTED_LENGTH = SOON_MAX;
export { fleetSoonModels, TRAILER_SOON_KEY };
export type { SoonModel };

/** Coming soon is only what the team saved. Printed and upcoming models are not added. */
export const PRINTED_COMING_SOON: ComingSoon = {};

/** Stored coming-soon map. Keys are model keys, vehicle ids, or "trailer". An empty value still means coming soon. */
export function cleanComingSoon(value: unknown): ComingSoon {
  return cleanComingSoonValue(value);
}

/** Models shown on the Coming Soon admin card: registered vehicles only, including the luggage trailer. */
export function catalogSoonModels(
  soon: ComingSoon,
  rows: { id: string; name: string; modelKey?: string | null }[] = [],
): SoonModel[] {
  return fleetSoonModels(rows, soon);
}

/** The luggage trailer is a fleet row so its coming-soon and availability survive reloads. */
export async function ensureTrailerVehicle(): Promise<void> {
  await db
    .insert(schema.vehicles)
    .values({
      id: TRAILER_SOON_KEY,
      name: "Luggage trailer",
      modelKey: TRAILER_SOON_KEY,
      status: "available",
      listed: true,
      images: [...TRAILER_GALLERY],
      seats: 0,
      luggage: 15,
    })
    .onConflictDoNothing({ target: schema.vehicles.id });
}

async function readComingSoon(): Promise<ComingSoon> {
  const [row] = await db.select({ value: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, COMING_SOON_KEY)).limit(1);
  return row ? cleanComingSoon(row.value) : {};
}

function soonWindow(soon: ComingSoon, ...keys: (string | null | undefined)[]): { soon: boolean; expected: string | null } {
  for (const key of keys) {
    if (key && key in soon) return { soon: true, expected: soon[key] || null };
  }
  return { soon: false, expected: null };
}

/** The models not bookable yet. Driven by app_settings (fleet + announced upcoming). */
export async function comingSoon(): Promise<ComingSoon> {
  try {
    return await readComingSoon();
  } catch (error) {
    console.error("[fleet] coming-soon models could not be read", error);
    throw error;
  }
}

/** Keys currently marked coming soon (for counts, badges, and booking capacity). */
export async function comingSoonKeys(): Promise<ReadonlySet<string>> {
  return new Set(Object.keys(await comingSoon()));
}

/** A registered unit counts as available only when switched on and its model is not coming soon. */
export function unitIsAvailable(
  row: { id: string; modelKey?: string | null; status?: string; available?: boolean },
  soon: ReadonlySet<string>,
): boolean {
  const on = row.available ?? row.status === "available";
  if (!on) return false;
  const model = vehicleModel(row);
  if (!model) return true;
  return !soon.has(model);
}

/** Cars from the vehicle register. Printed catalogue fills a field only when the saved row left it empty. */
export async function bookableFleet(): Promise<OfferedVehicle[]> {
  await ensureTrailerVehicle().catch((error) => console.error("[fleet] trailer row could not be ensured", error));
  const [soon, rows, overrides] = await Promise.all([comingSoon(), registeredRows(), liveRateOverrides()]);
  const offers: OfferedVehicle[] = [];
  const sortedRows = [...rows]
    .filter((row) => !isTrailerVehicle(row))
    .sort((a, b) => Number(b.status === "available") - Number(a.status === "available"));
  const appliedModels = new Set<string>();

  for (const row of sortedRows) {
    const known = vehicleModel(row);
    if (known) {
      if (appliedModels.has(known)) continue;
      appliedModels.add(known);
      const printed = vehicleByKey(known) ?? FLEET.find((vehicle) => vehicle.key === known);
      const photos = galleryImages(row.images);
      const flag = soonWindow(soon, known, row.id);
      offers.push({
        key: known,
        name: displayVehicleName(row.name.trim() || printed?.name || known),
        images: photos.length > 0 ? photos : (printed?.images ?? []),
        seats: row.seats ?? printed?.specs?.passengers ?? null,
        bags: row.luggage ?? (printed ? bagCapacity(printed) : null),
        rangeKm: row.evRangeKm ?? printed?.specs?.rangeKm ?? null,
        rates: {
          weekday: row.rateWeekday ?? hourlyRate(known, "public", "weekday", overrides)!,
          saturday: row.rateSaturday ?? hourlyRate(known, "public", "saturday", overrides)!,
          sunday: row.rateSunday ?? hourlyRate(known, "public", "sunday", overrides)!,
        },
        corporateRates: {
          weekday: hourlyRate(known, "corporate", "weekday", overrides)!,
          saturday: hourlyRate(known, "corporate", "saturday", overrides)!,
          sunday: hourlyRate(known, "corporate", "sunday", overrides)!,
        },
        includedKmPerHour: row.includedKmPerHour ?? kmPerHour(known, overrides),
        corporateRatePerKm: row.corporateRatePerKm ?? extraKmRate("corporate", known, overrides),
        publicRatePerKm: row.publicRatePerKm ?? extraKmRate("public", known, overrides),
        electricRange: row.electricRange,
        minBookingHours: row.minBookingHours,
        maxBookingHours: row.maxBookingHours,
        luxuryFeatures: row.luxuryFeatures,
        luggageDescription: row.luggageDescription,
        amenities: row.amenities,
        soon: flag.soon,
        expected: flag.expected,
      });
      continue;
    }

    const rates = ratesOf(row);
    const corpOv = overrides[row.id]?.corporate;
    const flag = soonWindow(soon, row.modelKey, row.id);
    offers.push({
      key: row.id,
      name: displayVehicleName(row.name),
      images: galleryImages(row.images),
      seats: row.seats,
      bags: row.luggage,
      rangeKm: row.evRangeKm,
      electricRange: row.electricRange,
      minBookingHours: row.minBookingHours,
      maxBookingHours: row.maxBookingHours,
      luxuryFeatures: row.luxuryFeatures,
      luggageDescription: row.luggageDescription,
      amenities: row.amenities ?? [],
      rates,
      corporateRates:
        corpOv?.weekday != null
          ? {
              weekday: corpOv.weekday,
              saturday: corpOv.saturday ?? corpOv.weekday,
              sunday: corpOv.sunday ?? corpOv.weekday,
            }
          : null,
      includedKmPerHour: row.includedKmPerHour ?? overrides[row.id]?.includedKmPerHour ?? 40,
      corporateRatePerKm: row.corporateRatePerKm ?? overrides[row.id]?.corporateRatePerKm ?? extraKmRate("corporate", row.id, overrides),
      publicRatePerKm: row.publicRatePerKm ?? overrides[row.id]?.publicRatePerKm ?? extraKmRate("public", row.id, overrides),
      soon: flag.soon,
      expected: flag.expected,
    });
  }

  offers.sort((a, b) => a.name.localeCompare(b.name));
  return offers;
}

/** Live offers a visitor may be priced or booked for: listed, switched on, and not coming soon. */
export async function pricingFleet(): Promise<OfferedVehicle[]> {
  const [offers, keys] = await Promise.all([bookableFleet(), bookableVehicleKeys()]);
  const allowed = new Set(keys);
  return offers.filter((offer) => allowed.has(offer.key) || allowed.has(normalizeVehicleKey(offer.key) ?? offer.key));
}

/** Listed, switched-on cars that are not coming soon. Trailers are excluded. */
export async function bookableVehicleKeys(): Promise<string[]> {
  const [offers, rows] = await Promise.all([bookableFleet(), readAllVehicleCatalogRows()]);
  const open = new Set(
    rows
      .filter((row) => row.status === "available" && !isTrailerVehicle(row))
      .map((row) => vehicleModel(row) ?? canonicalVehicleKey(row)),
  );
  return offers
    .filter((offer) => !offer.soon && offer.expected == null && (open.has(offer.key) || open.has(normalizeVehicleKey(offer.key) ?? offer.key)))
    .map((offer) => offer.key);
}

/** Trailer availability for the fleet page and the booking extras step. */
export async function trailerOffer(): Promise<{ name: string; soon: boolean; expected: string | null; available: boolean }> {
  await ensureTrailerVehicle().catch(() => undefined);
  const [soon, rows] = await Promise.all([comingSoon(), readAllVehicleCatalogRows()]);
  const row = rows.find((item) => isTrailerVehicle(item));
  const flag = soonWindow(soon, TRAILER_SOON_KEY, row?.id, row?.modelKey);
  return {
    name: row?.name?.trim() || "Luggage trailer",
    soon: flag.soon,
    expected: flag.expected,
    available: (row?.status ?? "available") === "available" && !flag.soon,
  };
}

export type AssignmentVehicle = {
  key: string;
  name: string;
  seats: number | null;
  available: boolean;
};

/** Every configured car an admin can assign, including ones switched off, with a live availability flag. */
export async function fleetForAssignment(): Promise<AssignmentVehicle[]> {
  const [offers, rows, soon] = await Promise.all([bookableFleet(), readAllVehicleCatalogRows(), comingSoon()]);
  const soonKeys = new Set(Object.keys(soon));
  const availableModels = new Set<string>();
  const seenModels = new Set<string>();
  for (const row of rows) {
    const model = vehicleModel(row);
    if (!model) continue;
    seenModels.add(model);
    if (row.status === "available") availableModels.add(model);
  }

  const byKey = new Map<string, AssignmentVehicle>();
  for (const offer of offers) {
    const key = normalizeVehicleKey(offer.key) ?? offer.key;
    const switchedOff = seenModels.has(key) && !availableModels.has(key);
    byKey.set(key, {
      key,
      name: offer.name,
      seats: offer.seats ?? null,
      available: !offerIsSoon(offer) && !soonKeys.has(key) && !switchedOff,
    });
  }

  for (const row of rows) {
    if (vehicleModel(row)) continue;
    const key = row.id;
    if (!key || byKey.has(key)) continue;
    byKey.set(key, {
      key,
      name: displayVehicleName(row.name),
      seats: row.seats,
      available: row.status === "available" && !soonKeys.has(key),
    });
  }

  return [...byKey.values()];
}

/** Hourly rates for listed cars that are not on the printed card. */
export async function customRates(): Promise<CustomRates> {
  const rates: CustomRates = {};
  for (const row of await registeredRows()) {
    const priced = ratesOf(row);
    if (vehicleModel(row) || !priced) continue;
    rates[row.id] = priced;
  }
  return rates;
}

/** Keys in a booking that cannot be booked: missing from the listed register, switched off, or coming soon. */
export async function unknownFleetKeys(keys: string[]): Promise<string[]> {
  const [soon, rows] = await Promise.all([comingSoon(), registeredRows()]);
  const open = rows.filter((row) => row.status === "available" && !isTrailerVehicle(row));
  const models = new Set(open.map((row) => vehicleModel(row)).filter((key) => Boolean(key)));
  const ids = new Set(open.map((row) => row.id));
  const unknown: string[] = [];
  for (const key of keys) {
    if (!key || key === "advise") continue;
    const normalized = normalizeVehicleKey(key) ?? key;
    if (normalized in soon || key in soon) {
      unknown.push(key);
      continue;
    }
    if (normalizeVehicleKey(key)) {
      if (!models.has(normalizeVehicleKey(key)!)) unknown.push(key);
      continue;
    }
    if (!ids.has(key)) unknown.push(key);
  }
  return unknown;
}
