import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { readAddonOffers, trailerFromOffers } from "@/lib/addons/offers";
import { galleryImages } from "@/lib/fleet/gallery-images";
import { readCanonicalVehicles, type CanonicalVehicleRow } from "@/lib/fleet/repository";
import { bagCapacity, displayVehicleName, FLEET, fleetModelKey, isTrailerVehicle, normalizeVehicleKey, offerIsSoon, vehicleByKey, vehicleModel, type OfferedVehicle } from "@/lib/fleet/vehicles";
import {
  cleanComingSoon as cleanComingSoonValue,
  compareFleetOffers,
  comingSoonFromRows,
  fleetSoonModels,
  MAX_EXPECTED_LENGTH as SOON_MAX,
  TRAILER_SOON_KEY,
  type ComingSoon as ComingSoonMap,
  type SoonModel,
} from "@/lib/fleet/coming-soon";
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
    saturday: row.rateSaturday != null && row.rateSaturday > 0 ? row.rateSaturday : weekday,
    sunday: row.rateSunday != null && row.rateSunday > 0 ? row.rateSunday : weekday,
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
      const key = fleetModelKey(row);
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
 * Models shown but not yet bookable, with when they are expected ("Q2 2027"). The booking form shows
 * them greyed out and the server refuses them. The team switches a vehicle between "coming soon" and bookable
 * on the vehicles page; the flag is stored on the vehicles row.
 */
export type ComingSoon = ComingSoonMap;
export const COMING_SOON_KEY = "coming_soon";
export const MAX_EXPECTED_LENGTH = SOON_MAX;
export { fleetSoonModels, TRAILER_SOON_KEY };
export type { SoonModel };

/** Coming soon is only what the team saved. Printed and upcoming models are not added. */
export const PRINTED_COMING_SOON: ComingSoon = {};

/** Stored coming-soon map. Keys are vehicle ids and model keys. An empty value still means coming soon. */
export function cleanComingSoon(value: unknown): ComingSoon {
  return cleanComingSoonValue(value);
}

/** Models shown on the Coming Soon admin card: the same passenger-vehicle rows as the fleet table. */
export function catalogSoonModels(
  _soon: ComingSoon,
  rows: { id: string; name: string; modelKey?: string | null; comingSoon?: boolean | null; comingSoonExpected?: string | null }[] = [],
): SoonModel[] {
  return fleetSoonModels(rows);
}

async function readComingSoon(): Promise<ComingSoon> {
  return comingSoonFromRows(await registeredRows());
}

/** The models not bookable yet. Driven by the vehicles table. */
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
  row: { id: string; modelKey?: string | null; status?: string; available?: boolean; comingSoon?: boolean | null },
  soon: ReadonlySet<string>,
): boolean {
  const on = row.available ?? row.status === "available";
  if (!on) return false;
  if ("comingSoon" in row && row.comingSoon) return false;
  const model = fleetModelKey(row);
  if (soon.has(row.id) || (row.modelKey && soon.has(row.modelKey)) || soon.has(model)) return false;
  return true;
}

function rowRank(row: CatalogRow): number {
  const on = row.status === "available" ? 2 : 0;
  const bookable = on && !row.comingSoon ? 1 : 0;
  return on + bookable;
}

/** Cars from the vehicle register. Printed catalogue fills a field only when the saved row left it empty. */
export async function bookableFleet(): Promise<OfferedVehicle[]> {
  const [rows, overrides] = await Promise.all([registeredRows(), liveRateOverrides()]);
  const offers: OfferedVehicle[] = [];
  const sortedRows = [...rows]
    .filter((row) => !isTrailerVehicle(row))
    .sort((a, b) => rowRank(b) - rowRank(a));
  const appliedModels = new Set<string>();
  const towByModel = new Map<string, boolean>();
  for (const row of sortedRows) {
    const key = fleetModelKey(row);
    if (row.status === "available" && row.canTowTrailer) towByModel.set(key, true);
    else if (!towByModel.has(key)) towByModel.set(key, false);
  }

  for (const row of sortedRows) {
    const known = vehicleModel(row);
    if (known) {
      if (appliedModels.has(known)) continue;
      appliedModels.add(known);
      const printed = vehicleByKey(known) ?? FLEET.find((vehicle) => vehicle.key === known);
      const photos = galleryImages(row.images);
      const flag = { soon: Boolean(row.comingSoon), expected: row.comingSoon ? row.comingSoonExpected || null : null };
      offers.push({
        key: known,
        name: displayVehicleName(row.name.trim() || printed?.name || known),
        images: photos.length > 0 ? photos : (printed?.images ?? []),
        seats: row.seats ?? printed?.specs?.passengers ?? null,
        bags: row.luggage ?? (printed ? bagCapacity(printed) : null),
        rangeKm: row.evRangeKm ?? printed?.specs?.rangeKm ?? null,
        rates: {
          weekday: row.rateWeekday ?? hourlyRate(known, "public", "weekday", overrides)!,
          saturday: row.rateSaturday != null && row.rateSaturday > 0 ? row.rateSaturday : (row.rateWeekday != null && row.rateWeekday > 0 ? row.rateWeekday : hourlyRate(known, "public", "saturday", overrides)!),
          sunday: row.rateSunday != null && row.rateSunday > 0 ? row.rateSunday : (row.rateWeekday != null && row.rateWeekday > 0 ? row.rateWeekday : hourlyRate(known, "public", "sunday", overrides)!),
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
        canTowTrailer: towByModel.get(known) ?? row.canTowTrailer,
      });
      continue;
    }

    // A car of its own and its duplicates (model_key = the first car's id) are one model: one offer, from the most bookable unit
    const group = fleetModelKey(row);
    if (appliedModels.has(group)) continue;
    appliedModels.add(group);
    const rates = ratesOf(row);
    const corpOv = overrides[group]?.corporate;
    const flag = { soon: Boolean(row.comingSoon), expected: row.comingSoon ? row.comingSoonExpected || null : null };
    offers.push({
      key: group,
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
      includedKmPerHour: row.includedKmPerHour ?? overrides[group]?.includedKmPerHour ?? 40,
      corporateRatePerKm: row.corporateRatePerKm ?? overrides[group]?.corporateRatePerKm ?? extraKmRate("corporate", group, overrides),
      publicRatePerKm: row.publicRatePerKm ?? overrides[group]?.publicRatePerKm ?? extraKmRate("public", group, overrides),
      soon: flag.soon,
      expected: flag.expected,
      canTowTrailer: towByModel.get(group) ?? row.canTowTrailer,
    });
  }

  offers.sort(compareFleetOffers);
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
      .filter((row) => row.status === "available" && !row.comingSoon && !isTrailerVehicle(row))
      .map((row) => fleetModelKey(row)),
  );
  return offers
    .filter((offer) => !offer.soon && offer.expected == null && (open.has(offer.key) || open.has(normalizeVehicleKey(offer.key) ?? offer.key)))
    .map((offer) => offer.key);
}

/** Trailer availability for the booking extras step. The luggage trailer is an add-on, not a fleet vehicle. */
export async function trailerOffer(): Promise<{ name: string; soon: boolean; expected: string | null; available: boolean }> {
  return trailerFromOffers(await readAddonOffers());
}

/** True when at least one chosen car can tow, using the tow-bar flag saved on the vehicle row. */
export async function fleetCanTowTrailer(keys: readonly string[], advise = false): Promise<boolean> {
  if (advise) {
    const rows = await readAllVehicleCatalogRows();
    return rows.some((row) => row.status === "available" && !row.comingSoon && !isTrailerVehicle(row) && row.canTowTrailer);
  }
  if (keys.length === 0) return false;
  const rows = await readAllVehicleCatalogRows();
  return keys.some((key) => {
    const normalized = normalizeVehicleKey(key) ?? key;
    return rows.some((row) => {
      if (isTrailerVehicle(row) || !row.canTowTrailer) return false;
      const rowKey = fleetModelKey(row);
      return row.id === key || rowKey === key || rowKey === normalized || row.modelKey === key;
    });
  });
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
    if (isTrailerVehicle(row)) continue;
    const model = fleetModelKey(row);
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
    if (vehicleModel(row) || isTrailerVehicle(row)) continue;
    const key = fleetModelKey(row);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, {
      key,
      name: displayVehicleName(row.name),
      seats: row.seats,
      available: row.status === "available" && !row.comingSoon && !soonKeys.has(key),
    });
  }

  return [...byKey.values()];
}

/** Hourly rates for listed cars that are not on the printed card. */
export async function customRates(): Promise<CustomRates> {
  const rates: CustomRates = {};
  const rows = [...(await registeredRows())].sort((a, b) => rowRank(b) - rowRank(a));
  for (const row of rows) {
    const priced = ratesOf(row);
    if (vehicleModel(row) || !priced) continue;
    // A duplicate prices under the first car's id, as the booking form offers it (the most bookable unit first)
    const key = fleetModelKey(row);
    if (!(key in rates)) rates[key] = priced;
  }
  return rates;
}

/** Keys in a booking that cannot be booked: missing from the listed register, switched off, or coming soon. */
export async function unknownFleetKeys(keys: string[]): Promise<string[]> {
  const [soon, rows] = await Promise.all([comingSoon(), registeredRows()]);
  const open = rows.filter((row) => row.status === "available" && !isTrailerVehicle(row));
  const models = new Set(open.map((row) => vehicleModel(row)).filter((key) => Boolean(key)));
  const ids = new Set(open.flatMap((row) => [row.id, fleetModelKey(row)]));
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
