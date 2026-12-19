import "server-only";
import { db } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db/vehicle-km-columns";
import { appSettings, vehicles } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { FLEET_CACHE_TAG } from "@/lib/fleet/catalog";
import { isTrailerKey, isTrailerVehicle, normalizeVehicleKey } from "@/lib/fleet/vehicles";
import { LOCALES } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import {
  RATE_OVERRIDES_KEY,
  setRateOverrides,
  type DayKind,
  type RateOverrides,
  type Segment,
  type VehicleRateOverride,
} from "@/lib/pricing/rates";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

export type KmRatePatch = {
  key: string;
  includedKmPerHour: number | null;
  corporateRatePerKm: number | null;
  publicRatePerKm: number | null;
};

export function publishFleetRevalidation(fromServerAction = false) {
  revalidatePath("/[locale]/admin", "layout");
  revalidatePath("/[locale]/fleet", "page");
  revalidatePath("/[locale]/book", "page");
  revalidatePath("/[locale]/corporate-partner/account/new-booking", "page");
  revalidatePath("/admin/vehicles");
  revalidatePath("/admin/addons");
  revalidatePath("/admin");
  revalidatePath("/api/vehicles/rates");
  revalidatePath("/api/vehicles/unavailable");
  revalidatePath("/api/concierge");
  revalidateTag(FLEET_CACHE_TAG, "max");
  if (fromServerAction) updateTag(FLEET_CACHE_TAG);
  for (const locale of LOCALES) {
    revalidatePath(localizedPath("/fleet", locale), "page");
    revalidatePath(localizedPath("/book", locale), "page");
    revalidatePath(localizedPath("/corporate-partner/account/new-booking", locale), "page");
    revalidatePath(`/${locale}`);
    revalidatePath(`/${locale}/fleet`);
    revalidatePath(`/${locale}/book`);
  }
}

export async function readStoredRateOverrides(): Promise<RateOverrides> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, RATE_OVERRIDES_KEY))
    .limit(1);
  if (!row?.value || typeof row.value !== "object") return {};
  return structuredClone(row.value as RateOverrides);
}

export async function writeStoredRateOverrides(adminId: string, overrides: RateOverrides): Promise<void> {
  await db
    .insert(appSettings)
    .values({ key: RATE_OVERRIDES_KEY, value: overrides, updatedBy: adminId })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: overrides, updatedBy: adminId, updatedAt: sql`now()` },
    });
  setRateOverrides(overrides);
}

export function applyVehicleRatePatch(
  overrides: RateOverrides,
  vehicleKey: string,
  segment: Segment,
  patch: Partial<Record<DayKind, number | null>>,
): void {
  const existingSeg = { ...(overrides[vehicleKey]?.[segment] ?? {}) };
  for (const day of ["weekday", "saturday", "sunday"] as const) {
    if (!(day in patch)) continue;
    const val = patch[day];
    if (val == null) {
      delete existingSeg[day];
    } else {
      existingSeg[day] = val;
    }
  }
  const nextSeg = Object.keys(existingSeg).length > 0 ? existingSeg : undefined;
  const nextVehicle: VehicleRateOverride = {
    ...(overrides[vehicleKey] ?? {}),
  };
  if (nextSeg) nextVehicle[segment] = nextSeg;
  else delete nextVehicle[segment];

  if (Object.keys(nextVehicle).length > 0) {
    overrides[vehicleKey] = nextVehicle;
  } else {
    delete overrides[vehicleKey];
  }
}

export function applyVehicleKmPatch(
  overrides: RateOverrides,
  vehicleKey: string,
  patch: {
    includedKmPerHour?: number | null;
    corporateRatePerKm?: number | null;
    publicRatePerKm?: number | null;
  },
): void {
  const nextVehicle: VehicleRateOverride = { ...(overrides[vehicleKey] ?? {}) };
  if ("includedKmPerHour" in patch) {
    if (patch.includedKmPerHour == null || isTrailerKey(vehicleKey)) delete nextVehicle.includedKmPerHour;
    else nextVehicle.includedKmPerHour = patch.includedKmPerHour;
  }
  if ("corporateRatePerKm" in patch) {
    if (patch.corporateRatePerKm == null) delete nextVehicle.corporateRatePerKm;
    else nextVehicle.corporateRatePerKm = patch.corporateRatePerKm;
  }
  if ("publicRatePerKm" in patch) {
    if (patch.publicRatePerKm == null) delete nextVehicle.publicRatePerKm;
    else nextVehicle.publicRatePerKm = patch.publicRatePerKm;
  }
  if (Object.keys(nextVehicle).length > 0) {
    overrides[vehicleKey] = nextVehicle;
  } else {
    delete overrides[vehicleKey];
  }
}

export function resolveVehicleOverrideKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (isTrailerKey(trimmed)) return "trailer";
  return normalizeVehicleKey(trimmed) ?? trimmed;
}

export async function persistVehicleKmOverrides(
  adminId: string,
  patches: readonly KmRatePatch[],
  options?: { fromServerAction?: boolean },
): Promise<void> {
  const overrides = await readStoredRateOverrides();
  const allVehicles = await db
    .select({ id: vehicles.id, modelKey: vehicles.modelKey, name: vehicles.name })
    .from(vehicles);

  for (const patch of patches) {
    const targetKey = resolveVehicleOverrideKey(patch.key);
    const trailer = isTrailerKey(targetKey);
    const cleanPatch = {
      includedKmPerHour: trailer ? null : patch.includedKmPerHour,
      corporateRatePerKm: patch.corporateRatePerKm,
      publicRatePerKm: patch.publicRatePerKm,
    };
    applyVehicleKmPatch(overrides, targetKey, cleanPatch);
    if (trailer && targetKey !== "luggage_trailer") {
      delete overrides.luggage_trailer;
    }

    for (const row of allVehicles) {
      const rowKey = isTrailerVehicle(row)
        ? "trailer"
        : (normalizeVehicleKey(row.modelKey ?? row.id) ?? row.id);
      if (rowKey !== targetKey && row.id !== patch.key) continue;
      try {
        await db
          .update(vehicles)
          .set({
            includedKmPerHour: cleanPatch.includedKmPerHour,
            corporateRatePerKm: cleanPatch.corporateRatePerKm,
            publicRatePerKm: cleanPatch.publicRatePerKm,
            updatedAt: new Date(),
          })
          .where(eq(vehicles.id, row.id));
      } catch (error) {
        if (!isMissingColumnError(error)) throw error;
      }
    }
  }

  await writeStoredRateOverrides(adminId, overrides);
  publishFleetRevalidation(options?.fromServerAction ?? false);
}
