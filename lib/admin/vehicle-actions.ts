"use server";

import { db } from "@/lib/db";
import { appSettings, quoteRequests, vehicles, vehicleServices } from "@/lib/db/schema";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { heldKeys } from "@/lib/fleet/held";
import { normalizeVehicleKey, UPCOMING, vehicleModel, VEHICLE_KEYS } from "@/lib/fleet/vehicles";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { revalidatePath, revalidateTag } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { FLEET_CACHE_TAG } from "@/lib/fleet/catalog";
import { removeFleetImages, saveFleetImages } from "@/lib/fleet/image-store";
import { LOCALES } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import {
  applyOverallRateAdjustment,
  RATE_OVERRIDES_KEY,
  setRateOverrides,
  type DayKind,
  type RateOverrides,
  type Segment,
} from "@/lib/pricing/rates";

const REGISTERABLE_MODEL_KEYS = new Set<string>([...VEHICLE_KEYS, ...UPCOMING.map((car) => car.key)]);

function publishFleetChange() {
  revalidatePath("/[locale]/admin", "layout");
  revalidatePath("/[locale]/book", "page");
  revalidatePath("/admin/vehicles");
  revalidatePath("/admin");
  revalidateTag(FLEET_CACHE_TAG, "max");
  for (const locale of LOCALES) {
    revalidatePath(localizedPath("/fleet", locale), "page");
    revalidatePath(localizedPath("/book", locale), "page");
    revalidatePath(localizedPath("/corporate-partner/account/new-booking", locale), "page");
  }
}

function optionalText(formData: FormData, key: string): string | null {
  const value = formData.get(key);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function optionalIsoDate(formData: FormData, key: string): string | null {
  const value = optionalText(formData, key);
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

function slug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
}

function optionalInt(formData: FormData, key: string, min: number, max: number): number | null {
  const raw = optionalText(formData, key);
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

function optionalCents(formData: FormData, key: string): number | null {
  const raw = optionalText(formData, key)?.replace(",", ".");
  if (!raw) return null;
  const euros = Number(raw);
  if (!Number.isFinite(euros) || euros < 0 || euros > 10000) return null;
  return Math.round(euros * 100);
}

async function rekeyBookings(tx: Pick<typeof db, "execute">, from: string, to: string) {
  await tx.execute(sql`update quote_requests set vehicle = ${to} where vehicle = ${from}`);
  await tx.execute(sql`
    update quote_requests set vehicles = (
      select jsonb_agg(case when e->>'key' = ${from} then jsonb_set(e, '{key}', to_jsonb(${to}::text)) else e end order by ord)
      from jsonb_array_elements(vehicles) with ordinality as x(e, ord)
    )
    where jsonb_typeof(vehicles) = 'array' and vehicles @> ${JSON.stringify([{ key: from }])}::jsonb`);
}

function imageFiles(formData: FormData): File[] {
  return formData.getAll("images").filter((value): value is File => value instanceof File);
}

async function readStoredRateOverrides(): Promise<RateOverrides> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, RATE_OVERRIDES_KEY))
    .limit(1);
  if (!row?.value || typeof row.value !== "object") return {};
  return structuredClone(row.value as RateOverrides);
}

async function writeStoredRateOverrides(adminId: string, overrides: RateOverrides): Promise<void> {
  await db
    .insert(appSettings)
    .values({ key: RATE_OVERRIDES_KEY, value: overrides, updatedBy: adminId })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: overrides, updatedBy: adminId, updatedAt: sql`now()` },
    });
  setRateOverrides(overrides);
}

function applyVehicleRatePatch(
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
  const nextVehicle: Partial<Record<Segment, Partial<Record<DayKind, number>>>> = {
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

export async function addVehicle(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const admin = await requireArea("/admin/vehicles");

  const name = optionalText(formData, "name");
  const existingId = optionalText(formData, "id");
  if (!name) return { ok: false, error: "name" };

  const seats = optionalInt(formData, "seats", 1, 16);
  const luggage = optionalInt(formData, "luggage", 0, 30);
  const rateWeekday = optionalCents(formData, "rateWeekday");
  const rateSaturday = optionalCents(formData, "rateSaturday");
  const rateSunday = optionalCents(formData, "rateSunday");
  const corpRateWeekday = optionalCents(formData, "corpRateWeekday");
  const corpRateSaturday = optionalCents(formData, "corpRateSaturday");
  const corpRateSunday = optionalCents(formData, "corpRateSunday");

  const modelText = optionalText(formData, "modelKey");
  const modelKey = modelText && REGISTERABLE_MODEL_KEYS.has(modelText) ? modelText : null;
  if (modelText && !modelKey) return { ok: false, error: "model" };
  const evRangeKm = optionalInt(formData, "evRangeKm", 0, 2000);
  if (optionalText(formData, "evRangeKm") && evRangeKm == null) return { ok: false, error: "range" };
  if (optionalText(formData, "seats") && seats == null) return { ok: false, error: "seats" };
  if (optionalText(formData, "luggage") && luggage == null) return { ok: false, error: "luggage" };
  if (optionalText(formData, "rateWeekday") && rateWeekday == null) return { ok: false, error: "rate" };
  if (optionalText(formData, "rateSaturday") && rateSaturday == null) return { ok: false, error: "rate" };
  if (optionalText(formData, "rateSunday") && rateSunday == null) return { ok: false, error: "rate" };
  if (optionalText(formData, "corpRateWeekday") && corpRateWeekday == null) return { ok: false, error: "rate" };
  if (optionalText(formData, "corpRateSaturday") && corpRateSaturday == null) return { ok: false, error: "rate" };
  if (optionalText(formData, "corpRateSunday") && corpRateSunday == null) return { ok: false, error: "rate" };

  const today = amsterdamToday();
  const before = existingId
    ? (
        await db
          .select({
            apkExpiry: vehicles.apkExpiry,
            insuranceExpiry: vehicles.insuranceExpiry,
            listed: vehicles.listed,
            images: vehicles.images,
          })
          .from(vehicles)
          .where(eq(vehicles.id, existingId))
          .limit(1)
      )[0]
    : undefined;
  const apk = optionalIsoDate(formData, "apkExpiry");
  const insurance = optionalIsoDate(formData, "insuranceExpiry");
  if (apk && apk < today && apk !== before?.apkExpiry) return { ok: false, error: "apk-past" };
  if (insurance && insurance < today && insurance !== before?.insuranceExpiry) return { ok: false, error: "insurance-past" };

  const files = imageFiles(formData);
  let id = existingId && slug(existingId) === existingId ? existingId : slug(name);
  if (!id) return { ok: false, error: "name" };

  if (!existingId) {
    const taken = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, id)).limit(1);
    if (taken.length > 0) id = `${id.slice(0, 60)}_${Date.now().toString(36)}`.slice(0, 64);
  }

  const saved = await saveFleetImages(id, files);
  if (!saved.ok) return { ok: false, error: saved.error };

  const hasAnyOverrideOrSpec =
    saved.urls.length > 0 ||
    (before?.images?.length ?? 0) > 0 ||
    Boolean(before?.listed) ||
    seats != null ||
    luggage != null ||
    rateWeekday != null ||
    rateSaturday != null ||
    rateSunday != null ||
    corpRateWeekday != null ||
    corpRateSaturday != null ||
    corpRateSunday != null ||
    modelKey != null;

  const catalog = {
    name,
    licensePlate: optionalText(formData, "licensePlate"),
    color: optionalText(formData, "color"),
    apkExpiry: apk,
    insuranceExpiry: insurance,
    modelKey,
    seats,
    luggage,
    ...(evRangeKm != null ? { evRangeKm } : {}),
    rateWeekday,
    rateSaturday,
    rateSunday,
    listed: existingId ? hasAnyOverrideOrSpec : modelKey != null || rateWeekday != null,
    updatedAt: new Date(),
    ...(saved.urls.length > 0 ? { images: saved.urls } : {}),
  };

  try {
    if (existingId) {
      await db.transaction(async (tx) => {
        await tx.update(vehicles).set(catalog).where(eq(vehicles.id, existingId));
        if (modelKey && modelKey !== existingId) await rekeyBookings(tx, existingId, modelKey);
      });
    } else {
      await db.insert(vehicles).values({ id, status: modelKey ? "available" : "unavailable", ...catalog });
    }

    const rateTargetKey = normalizeVehicleKey(modelKey ?? id) ?? id;
    const overrides = await readStoredRateOverrides();
    applyVehicleRatePatch(overrides, rateTargetKey, "public", {
      weekday: rateWeekday,
      saturday: rateSaturday,
      sunday: rateSunday,
    });
    applyVehicleRatePatch(overrides, rateTargetKey, "corporate", {
      weekday: corpRateWeekday,
      saturday: corpRateSaturday,
      sunday: corpRateSunday,
    });
    await writeStoredRateOverrides(admin.id, overrides);
  } catch (error) {
    console.error("Error saving vehicle:", error);
    if (!existingId) await removeFleetImages(id);
    return { ok: false, error: "save" };
  }

  publishFleetChange();
  return { ok: true };
}

export async function adjustOverallPricing(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const admin = await requireArea("/admin/vehicles");

  const rawSegment = optionalText(formData, "segment");
  const segment: Segment | "all" =
    rawSegment === "corporate" || rawSegment === "public" || rawSegment === "all" ? rawSegment : "all";
  const mode: "percent" | "euro" = optionalText(formData, "mode") === "euro" ? "euro" : "percent";
  const rawDelta = optionalText(formData, "delta")?.replace(",", ".");
  const delta = rawDelta ? Number(rawDelta) : NaN;
  if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 500) {
    return { ok: false, error: "delta" };
  }

  const rawDays = formData.getAll("days").filter((v): v is string => typeof v === "string");
  const days = rawDays.filter((d): d is DayKind => d === "weekday" || d === "saturday" || d === "sunday");

  try {
    const current = await readStoredRateOverrides();
    const updated = applyOverallRateAdjustment(current, {
      segment,
      mode,
      delta,
      days: days.length > 0 ? days : undefined,
    });
    await writeStoredRateOverrides(admin.id, updated);

    if (segment === "public" || segment === "all") {
      const allCars = await db.select({ id: vehicles.id, modelKey: vehicles.modelKey }).from(vehicles);
      for (const car of allCars) {
        const key = normalizeVehicleKey(car.modelKey ?? car.id);
        if (!key || !updated[key]?.public) continue;
        const wk = updated[key]!.public!.weekday ?? null;
        const sat = updated[key]!.public!.saturday ?? wk;
        const sun = updated[key]!.public!.sunday ?? wk;
        await db
          .update(vehicles)
          .set({
            ...(wk != null ? { rateWeekday: wk } : {}),
            ...(sat != null ? { rateSaturday: sat } : {}),
            ...(sun != null ? { rateSunday: sun } : {}),
            updatedAt: new Date(),
          })
          .where(eq(vehicles.id, car.id));
      }
    }
  } catch (error) {
    console.error("Error adjusting overall pricing:", error);
    return { ok: false, error: "save" };
  }

  publishFleetChange();
  return { ok: true };
}

export async function updateVehicleName(formData: FormData) {
  await requireArea("/admin/vehicles");

  const id = formData.get("id") as string;
  const name = (formData.get("name") as string)?.trim();

  if (!id || !name) {
    console.error("❌ Update vehicle name failed: Missing ID or name");
    return;
  }

  try {
    await db
      .update(vehicles)
      .set({ name, updatedAt: new Date() })
      .where(eq(vehicles.id, id));
    console.log(`✏️ Successfully updated vehicle ${id} name to: ${name}`);
  } catch (error) {
    console.error("❌ Error updating vehicle name:", error);
    return;
  }

  publishFleetChange();
}

export async function toggleVehicleStatus(formData: FormData) {
  await requireArea("/admin/vehicles");

  const id = formData.get("id") as string;
  const targetStatus = formData.get("status") as string | null;

  if (!id) {
    console.error("❌ Toggle status failed: Missing vehicle ID");
    return;
  }

  let newStatus: string;
  if (targetStatus === "available" || targetStatus === "unavailable" || targetStatus === "maintenance") {
    newStatus = targetStatus;
  } else {
    const existing = await db.query.vehicles.findFirst({ where: eq(vehicles.id, id) });
    newStatus = existing?.status === "available" ? "unavailable" : "available";
  }

  try {
    await db
      .update(vehicles)
      .set({ status: newStatus, updatedAt: new Date() })
      .where(eq(vehicles.id, id));
    console.log(`✔ Successfully toggled vehicle ${id} to ${newStatus}`);
  } catch (error) {
    console.error("❌ Error updating vehicle status:", error);
    return;
  }

  publishFleetChange();
}

export async function deleteVehicle(formData: FormData) {
  await requireArea("/admin/vehicles");

  const id = formData.get("id") as string;

  if (!id) {
    console.error("❌ Delete vehicle failed: Missing vehicle ID");
    return;
  }

  try {
    await db.delete(vehicles).where(eq(vehicles.id, id));
    await removeFleetImages(id);
    console.log(`🗑 Successfully deleted vehicle: ${id}`);
  } catch (error) {
    console.error("❌ Error deleting vehicle:", error);
    return;
  }

  publishFleetChange();
}

const SERVICE_TYPES = ["apk", "battery", "tyres", "detail"] as const;

export async function scheduleVehicleService(formData: FormData): Promise<{ ok: boolean; error?: string; bookingsThatDay?: number }> {
  const admin = await requireArea("/admin/vehicles");
  const vehicleId = optionalText(formData, "vehicleId");
  const serviceType = optionalText(formData, "serviceType");
  const serviceDate = optionalIsoDate(formData, "serviceDate");
  const notes = optionalText(formData, "notes")?.slice(0, 500) ?? null;
  if (!vehicleId) return { ok: false, error: "vehicle" };
  if (!serviceType || !(SERVICE_TYPES as readonly string[]).includes(serviceType)) return { ok: false, error: "type" };
  if (!serviceDate) return { ok: false, error: "date" };
  if (serviceDate < amsterdamToday()) return { ok: false, error: "date-past" };
  const [car] = await db.select({ id: vehicles.id, modelKey: vehicles.modelKey }).from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
  if (!car) return { ok: false, error: "vehicle" };
  const saved = await db
    .insert(vehicleServices)
    .values({ vehicleId, serviceType, serviceDate, notes, createdBy: admin.id })
    .onConflictDoNothing({ target: [vehicleServices.vehicleId, vehicleServices.serviceDate] })
    .returning({ id: vehicleServices.id });
  if (saved.length === 0) return { ok: false, error: "duplicate" };
  const model = vehicleModel(car) ?? vehicleId;
  const sameDay = await db
    .select({ vehicle: quoteRequests.vehicle, vehicles: quoteRequests.vehicles, extras: quoteRequests.extras })
    .from(quoteRequests)
    .where(
      and(
        inArray(quoteRequests.status, ["new", "contacted", "quoted", "confirmed", "paid"]),
        sql`(${quoteRequests.pickupAt}::date = ${serviceDate}::date or ${quoteRequests.returnAt}::date = ${serviceDate}::date)`,
      ),
    );
  revalidatePath("/admin/vehicles");
  return { ok: true, bookingsThatDay: sameDay.filter((row) => heldKeys(row).has(model)).length };
}

export async function cancelVehicleService(formData: FormData): Promise<{ ok: boolean }> {
  await requireArea("/admin/vehicles");
  const id = optionalText(formData, "id");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return { ok: false };
  const gone = await db
    .delete(vehicleServices)
    .where(and(eq(vehicleServices.id, id), gte(vehicleServices.serviceDate, amsterdamToday())))
    .returning({ id: vehicleServices.id });
  revalidatePath("/admin/vehicles");
  return { ok: gone.length > 0 };
}