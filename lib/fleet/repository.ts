import "server-only";
import { asc, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db/vehicle-km-columns";

/** One row from the canonical `vehicles` table. Every admin, overview, booking, and concierge list starts here. */
export type RegisteredVehicleRow = {
  id: string;
  modelKey: string | null;
  name: string;
  vin: string | null;
  licensePlate: string | null;
  color: string | null;
  status: string;
  batterySoC: number;
  apkExpiry: string | Date | null;
  insuranceExpiry: string | Date | null;
  iltPermitStatus: string;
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
  comingSoon: boolean;
  comingSoonExpected: string | null;
  canTowTrailer: boolean;
  updatedAt: Date;
};

export type CanonicalVehicleRow = RegisteredVehicleRow;

const vehicleRegisterColumns = {
  id: schema.vehicles.id,
  modelKey: schema.vehicles.modelKey,
  name: schema.vehicles.name,
  vin: schema.vehicles.vin,
  licensePlate: schema.vehicles.licensePlate,
  color: schema.vehicles.color,
  status: schema.vehicles.status,
  batterySoC: schema.vehicles.batterySoC,
  apkExpiry: schema.vehicles.apkExpiry,
  insuranceExpiry: schema.vehicles.insuranceExpiry,
  iltPermitStatus: schema.vehicles.iltPermitStatus,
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

const blankKm = {
  includedKmPerHour: null as number | null,
  corporateRatePerKm: null as number | null,
  publicRatePerKm: null as number | null,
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

const availabilityColumns = {
  comingSoon: sql<boolean>`coalesce("coming_soon", false)`,
  comingSoonExpected: sql<string | null>`"coming_soon_expected"`,
  canTowTrailer: sql<boolean>`coalesce("can_tow_trailer", true)`,
};

const blankAvailability = {
  comingSoon: false,
  comingSoonExpected: null as string | null,
  canTowTrailer: true,
};

function withAvailability<T extends Record<string, unknown>>(row: T) {
  return {
    ...row,
    comingSoon: Boolean(row.comingSoon),
    comingSoonExpected: typeof row.comingSoonExpected === "string" ? row.comingSoonExpected : null,
    canTowTrailer: row.canTowTrailer !== false,
  };
}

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

function imageList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/** Read every vehicle row. No printed catalogue, seed list, or upcoming model is merged in. */
export async function readRegisteredVehicles(): Promise<RegisteredVehicleRow[]> {
  const amenities = sql<string[]>`"amenities"`;
  try {
    const rows = await db
      .select({
        ...vehicleRegisterColumns,
        includedKmPerHour: schema.vehicles.includedKmPerHour,
        corporateRatePerKm: schema.vehicles.corporateRatePerKm,
        publicRatePerKm: schema.vehicles.publicRatePerKm,
        ...modalColumns,
        ...availabilityColumns,
        amenities,
      })
      .from(schema.vehicles)
      .orderBy(asc(schema.vehicles.name));
    return rows.map((row) => withAvailability({ ...row, images: imageList(row.images), amenities: amenityList(row.amenities) }));
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    try {
      const rows = await db
        .select({
          ...vehicleRegisterColumns,
          includedKmPerHour: schema.vehicles.includedKmPerHour,
          corporateRatePerKm: schema.vehicles.corporateRatePerKm,
          publicRatePerKm: schema.vehicles.publicRatePerKm,
          ...modalColumns,
          amenities,
        })
        .from(schema.vehicles)
        .orderBy(asc(schema.vehicles.name));
      return rows.map((row) =>
        withAvailability({
          ...row,
          ...blankAvailability,
          images: imageList(row.images),
          amenities: amenityList(row.amenities),
        }),
      );
    } catch (inner) {
      if (!isMissingColumnError(inner)) throw inner;
      try {
        const rows = await db
          .select({ ...vehicleRegisterColumns, ...modalColumns, amenities })
          .from(schema.vehicles)
          .orderBy(asc(schema.vehicles.name));
        return rows.map((row) =>
          withAvailability({
            ...row,
            ...blankKm,
            ...blankAvailability,
            images: imageList(row.images),
            amenities: amenityList(row.amenities),
          }),
        );
      } catch (missing) {
        if (!isMissingColumnError(missing)) throw missing;
        const rows = await db.select(vehicleRegisterColumns).from(schema.vehicles).orderBy(asc(schema.vehicles.name));
        return rows.map((row) =>
          withAvailability({
            ...row,
            ...blankKm,
            ...blankModal,
            ...blankAvailability,
            images: imageList(row.images),
            amenities: [],
          }),
        );
      }
    }
  }
}

/** Same register read used by booking, concierge, and Fleet Overview. */
export async function readCanonicalVehicles(): Promise<CanonicalVehicleRow[]> {
  return readRegisteredVehicles();
}

/** Public list key for a registered row: the model key when the car belongs to a model, otherwise the row id. */
export function canonicalVehicleKey(row: { id: string; modelKey?: string | null }): string {
  return row.modelKey?.trim() || row.id;
}
