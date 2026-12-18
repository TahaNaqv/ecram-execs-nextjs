import "server-only";
import { desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db/vehicle-km-columns";
import { galleryImages } from "@/lib/fleet/gallery-images";
import { bagCapacity, displayVehicleName, FLEET, isTrailerVehicle, normalizeVehicleKey, UPCOMING, VEHICLE_KEYS, vehicleModel, type OfferedVehicle } from "@/lib/fleet/vehicles";
import { extraKmRate, hourlyRate, kmPerHour, RATE_OVERRIDES_KEY, type DayKind, type RateOverrides } from "@/lib/pricing/rates";

/** Printed website models the admin can mark coming soon (bookable fleet + announced upcoming). */
export const CATALOG_SOON_KEYS = [...VEHICLE_KEYS, ...UPCOMING.map((car) => car.key)] as const;

/** Retained tag identifier for invalidation compatibility. */
export const FLEET_CACHE_TAG = "fleet";

export type { OfferedVehicle };

export type CustomRates = Record<string, Partial<Record<DayKind, number>>>;

type CatalogRow = {
  id: string;
  modelKey: string | null;
  name: string;
  status: string;
  images: string[] | null;
  seats: number | null;
  luggage: number | null;
  rateWeekday: number | null;
  rateSaturday: number | null;
  rateSunday: number | null;
  includedKmPerHour: number | null;
  corporateRatePerKm: number | null;
  publicRatePerKm: number | null;
  evRangeKm: number | null;
  electricRange: string | null;
  minBookingHours: number | null;
  maxBookingHours: number | null;
  luxuryFeatures: string | null;
  luggageDescription: string | null;
  amenities: string[];
  listed: boolean;
  updatedAt: Date;
};

function ratesOf(row: Pick<CatalogRow, "rateWeekday" | "rateSaturday" | "rateSunday">): OfferedVehicle["rates"] {
  if (row.rateWeekday == null && row.rateSaturday == null && row.rateSunday == null) return null;
  const weekday = row.rateWeekday ?? row.rateSaturday ?? row.rateSunday ?? 0;
  return {
    weekday,
    saturday: row.rateSaturday ?? weekday,
    sunday: row.rateSunday ?? weekday,
  };
}

const vehicleCatalogColumns = {
  id: schema.vehicles.id,
  modelKey: schema.vehicles.modelKey,
  name: schema.vehicles.name,
  status: schema.vehicles.status,
  images: schema.vehicles.images,
  seats: schema.vehicles.seats,
  luggage: schema.vehicles.luggage,
  rateWeekday: schema.vehicles.rateWeekday,
  rateSaturday: schema.vehicles.rateSaturday,
  rateSunday: schema.vehicles.rateSunday,
  evRangeKm: schema.vehicles.evRangeKm,
  listed: schema.vehicles.listed,
  updatedAt: schema.vehicles.updatedAt,
};

const blankModal = {
  electricRange: null as string | null,
  minBookingHours: null as number | null,
  maxBookingHours: null as number | null,
  luxuryFeatures: null as string | null,
  luggageDescription: null as string | null,
};

const modalColumns = {
  electricRange: sql<string | null>`"electric_range"`,
  minBookingHours: sql<number | null>`"min_booking_hours"`,
  maxBookingHours: sql<number | null>`"max_booking_hours"`,
  luxuryFeatures: sql<string | null>`"luxury_features"`,
  luggageDescription: sql<string | null>`"luggage_description"`,
};

function amenityList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  if (typeof value === "string") {
    try {
      return amenityList(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return [];
}

/** Live uncached query so edits made in Fleet Overview reflect immediately in user booking & pricing flows. */
async function readAllVehicleCatalogRows(): Promise<CatalogRow[]> {
  const amenities = sql<string[]>`"amenities"`;
  try {
    return await db
      .select({
        ...vehicleCatalogColumns,
        includedKmPerHour: schema.vehicles.includedKmPerHour,
        corporateRatePerKm: schema.vehicles.corporateRatePerKm,
        publicRatePerKm: schema.vehicles.publicRatePerKm,
        ...modalColumns,
        amenities,
      })
      .from(schema.vehicles)
      .orderBy(desc(schema.vehicles.updatedAt))
      .then((rows) => rows.map((row) => ({ ...row, amenities: amenityList(row.amenities) })));
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    try {
      const rows = await db
        .select({ ...vehicleCatalogColumns, ...modalColumns, amenities })
        .from(schema.vehicles)
        .orderBy(desc(schema.vehicles.updatedAt));
      return rows.map((row) => ({
        ...row,
        includedKmPerHour: null,
        corporateRatePerKm: null,
        publicRatePerKm: null,
        amenities: amenityList(row.amenities),
      }));
    } catch (inner) {
      if (!isMissingColumnError(inner)) throw inner;
      const rows = await db.select(vehicleCatalogColumns).from(schema.vehicles).orderBy(desc(schema.vehicles.updatedAt));
      return rows.map((row) => ({
        ...row,
        ...blankModal,
        includedKmPerHour: null,
        corporateRatePerKm: null,
        publicRatePerKm: null,
        amenities: [] as string[],
      }));
    }
  }
}

async function listedRows(): Promise<CatalogRow[]> {
  try {
    const rows = await readAllVehicleCatalogRows();
    return rows.filter((row) => row.listed || Boolean(vehicleModel(row)));
  } catch (error) {
    console.error("[fleet] listed vehicles could not be read", error);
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
      if (!row.listed && !vehicleModel(row)) continue;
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
export type ComingSoon = Record<string, string>;
export const COMING_SOON_KEY = "coming_soon";
export const MAX_EXPECTED_LENGTH = 40;

/** Until the team first saves the switch, printed `expected` values apply (fleet + announced upcoming). */
export const PRINTED_COMING_SOON: ComingSoon = Object.fromEntries([
  ...FLEET.flatMap((vehicle) => (vehicle.expected ? [[vehicle.key, vehicle.expected] as const] : [])),
  ...UPCOMING.map((vehicle) => [vehicle.key, vehicle.expected] as const),
]);

/** Printed models (fleet + upcoming), each with a short wording; anything else stored is ignored. */
export function cleanComingSoon(value: unknown): ComingSoon {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const clean: ComingSoon = {};
  const allowed = new Set<string>(CATALOG_SOON_KEYS);
  for (const [key, expected] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(key) || typeof expected !== "string") continue;
    const text = expected.trim().replace(/\s+/g, " ").slice(0, MAX_EXPECTED_LENGTH);
    if (text) clean[key] = text;
  }
  return clean;
}

/** Models shown on the Coming Soon admin card: bookable printed fleet plus announced upcoming cars. */
export function catalogSoonModels(soon: ComingSoon): { key: string; name: string; expected: string | null; bookable: boolean }[] {
  return [
    ...FLEET.map((vehicle) => ({ key: vehicle.key, name: vehicle.name, expected: soon[vehicle.key] ?? null, bookable: !(vehicle.key in soon) })),
    ...UPCOMING.map((vehicle) => ({
      key: vehicle.key,
      name: vehicle.name,
      expected: soon[vehicle.key] ?? null,
      bookable: !(vehicle.key in soon),
    })),
  ];
}

async function readComingSoon(): Promise<ComingSoon> {
  const [row] = await db.select({ value: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, COMING_SOON_KEY)).limit(1);
  // Once saved, the admin's setting is the source of truth; until then the printed default holds
  return row ? cleanComingSoon(row.value) : PRINTED_COMING_SOON;
}

/** The models not bookable yet. Driven by app_settings (fleet + announced upcoming). */
export async function comingSoon(): Promise<ComingSoon> {
  try {
    return await readComingSoon();
  } catch (error) {
    console.error("[fleet] coming-soon models could not be read", error);
    // On a read failure the printed default holds: an error never opens a car for booking
    return PRINTED_COMING_SOON;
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

/** The printed fleet merged with live database edits (names, seats, luggage, images, and rates), plus custom vehicles. */
export async function bookableFleet(): Promise<OfferedVehicle[]> {
  const [soon, rows, overrides] = await Promise.all([comingSoon(), listedRows(), liveRateOverrides()]);
  const offers: OfferedVehicle[] = FLEET.map((vehicle) => ({
    key: vehicle.key,
    name: vehicle.name,
    images: vehicle.images,
    seats: vehicle.specs?.passengers ?? null,
    bags: bagCapacity(vehicle),
    rates: {
      weekday: hourlyRate(vehicle.key, "public", "weekday", overrides)!,
      saturday: hourlyRate(vehicle.key, "public", "saturday", overrides)!,
      sunday: hourlyRate(vehicle.key, "public", "sunday", overrides)!,
    },
    corporateRates: {
      weekday: hourlyRate(vehicle.key, "corporate", "weekday", overrides)!,
      saturday: hourlyRate(vehicle.key, "corporate", "saturday", overrides)!,
      sunday: hourlyRate(vehicle.key, "corporate", "sunday", overrides)!,
    },
    includedKmPerHour: kmPerHour(vehicle.key, overrides),
    corporateRatePerKm: extraKmRate("corporate", vehicle.key, overrides),
    publicRatePerKm: extraKmRate("public", vehicle.key, overrides),
    expected: soon[vehicle.key] ?? null,
  }));

  const sortedRows = [...rows].sort((a, b) => Number(b.status === "available") - Number(a.status === "available"));
  const appliedModels = new Set<string>();

  for (const row of sortedRows) {
    const known = vehicleModel(row);
    if (known) {
      if (appliedModels.has(known)) continue;
      appliedModels.add(known);

      const offer = offers.find((item) => item.key === known);
      if (!offer) continue;

      if (row.name.trim()) offer.name = displayVehicleName(row.name.trim());
      if (row.seats != null) offer.seats = row.seats;
      if (row.luggage != null) offer.bags = row.luggage;

      const photos = galleryImages(row.images);
      if (photos.length > 0) offer.images = photos;
      if (row.evRangeKm != null && row.evRangeKm > 0) offer.rangeKm = row.evRangeKm;

      offer.rates = {
        weekday: row.rateWeekday ?? hourlyRate(known, "public", "weekday", overrides)!,
        saturday: row.rateSaturday ?? hourlyRate(known, "public", "saturday", overrides)!,
        sunday: row.rateSunday ?? hourlyRate(known, "public", "sunday", overrides)!,
      };
      offer.corporateRates = {
        weekday: hourlyRate(known, "corporate", "weekday", overrides)!,
        saturday: hourlyRate(known, "corporate", "saturday", overrides)!,
        sunday: hourlyRate(known, "corporate", "sunday", overrides)!,
      };
      offer.includedKmPerHour = row.includedKmPerHour ?? kmPerHour(known, overrides);
      offer.corporateRatePerKm = row.corporateRatePerKm ?? extraKmRate("corporate", known, overrides);
      offer.publicRatePerKm = row.publicRatePerKm ?? extraKmRate("public", known, overrides);
      offer.electricRange = row.electricRange;
      offer.minBookingHours = row.minBookingHours;
      offer.maxBookingHours = row.maxBookingHours;
      offer.luxuryFeatures = row.luxuryFeatures;
      offer.luggageDescription = row.luggageDescription;
      if (row.amenities.length > 0) offer.amenities = row.amenities;
      continue;
    }

    if (!row.listed || row.status !== "available") continue;
    const rates = ratesOf(row);
    const corpOv = overrides[row.id]?.corporate;
    const trailer = isTrailerVehicle(row);
    const upcomingKey =
      row.modelKey && UPCOMING.some((u) => u.key === row.modelKey)
        ? row.modelKey
        : UPCOMING.some((u) => u.key === row.id)
          ? row.id
          : null;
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
      includedKmPerHour: trailer ? null : (row.includedKmPerHour ?? overrides[row.id]?.includedKmPerHour ?? 40),
      corporateRatePerKm: row.corporateRatePerKm ?? overrides[row.id]?.corporateRatePerKm ?? extraKmRate("corporate", row.id, overrides),
      publicRatePerKm: row.publicRatePerKm ?? overrides[row.id]?.publicRatePerKm ?? extraKmRate("public", row.id, overrides),
      expected: upcomingKey ? (soon[upcomingKey] ?? null) : null,
    });
  }
  return offers;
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
      available: !offer.expected && !soonKeys.has(key) && !switchedOff,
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
  for (const row of await listedRows()) {
    const priced = ratesOf(row);
    if (vehicleModel(row) || !priced) continue;
    rates[row.id] = priced;
  }
  return rates;
}

/** Keys in a booking that cannot be booked: a custom key that is not a listed, available vehicle, or a model coming soon. */
export async function unknownFleetKeys(keys: string[]): Promise<string[]> {
  const soon = await comingSoon();
  const notYet = keys.filter((key) => key && soon[normalizeVehicleKey(key) ?? key]);
  const custom = keys.filter((key) => key && key !== "advise" && !normalizeVehicleKey(key));
  if (custom.length === 0) return notYet;
  const known = new Set((await listedRows()).filter((row) => row.status === "available").map((row) => row.id));
  return [...notYet, ...custom.filter((key) => !known.has(key))];
}
