"use server";

import { db } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db/vehicle-km-columns";
import { quoteRequests, vehicles, vehicleServices } from "@/lib/db/schema";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { heldKeys } from "@/lib/fleet/held";
import { displayVehicleName, fleetModelKey, isTrailerKey, isTrailerVehicle, UPCOMING, vehicleModel, VEHICLE_KEYS } from "@/lib/fleet/vehicles";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { revalidatePath } from "next/cache";
import { refresh } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { galleryImages, fleetImageSlot } from "@/lib/fleet/gallery-images";
import { parseGalleryOrder } from "@/lib/fleet/gallery-order";
import { MAX_VEHICLE_PHOTOS } from "@/lib/fleet/photo-rules";
import { adoptFleetImages, pruneFleetImages, removeFleetImages, saveFleetImages } from "@/lib/fleet/image-store";
import {
  applyOverallRateAdjustment,
  type DayKind,
  type Segment,
} from "@/lib/pricing/rates";
import {
  applyVehicleKmPatch,
  applyVehicleRatePatch,
  persistVehicleKmOverrides,
  publishFleetRevalidation,
  readStoredRateOverrides,
  writeStoredRateOverrides,
  type KmRatePatch,
} from "@/lib/admin/vehicle-rates";

const REGISTERABLE_MODEL_KEYS = new Set<string>([...VEHICLE_KEYS, ...UPCOMING.map((car) => car.key)]);

function publishFleetChange() {
  publishFleetRevalidation(true);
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

function missingColumnName(error: unknown, depth = 0): string | null {
  if (!error || typeof error !== "object" || depth > 5) return null;
  const e = error as { message?: string; cause?: unknown };
  const match = typeof e.message === "string"
    ? /column "([^"]+)"(?: of relation "[^"]+")? does not exist/i.exec(e.message)
    : null;
  if (match) return match[1];
  return missingColumnName(e.cause, depth + 1);
}

function constraintName(error: unknown, depth = 0): string | null {
  if (!error || typeof error !== "object" || depth > 5) return null;
  const e = error as { code?: string; constraint?: string; message?: string; cause?: unknown };
  if (typeof e.constraint === "string" && e.constraint) return e.constraint;
  const match = typeof e.message === "string" ? /constraint "([^"]+)"/i.exec(e.message) : null;
  if (e.code === "23514" && match) return match[1];
  return constraintName(e.cause, depth + 1);
}

function isNotNullViolation(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 5) return false;
  const e = error as { code?: string; message?: string; cause?: unknown };
  if (e.code === "23502") return true;
  if (typeof e.message === "string" && /not-null constraint/i.test(e.message)) return true;
  return isNotNullViolation(e.cause, depth + 1);
}

/** One luxury feature per line, as typed on the registration form. */
function amenityLines(formData: FormData): string[] {
  const raw = formData.get("luxuryFeatures") ?? formData.get("amenities");
  if (typeof raw !== "string") return [];
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const part of raw.split(/[\r\n,]+/)) {
    const line = part.trim().replace(/\s+/g, " ").slice(0, 120);
    if (!line) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
    if (lines.length >= 24) break;
  }
  return lines;
}

function optionalInt(formData: FormData, key: string, min: number, max: number): number | null {
  const raw = optionalText(formData, key);
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

function optionalCents(formData: FormData, key: string, allowZero = false): number | null {
  const raw = optionalText(formData, key)?.replace(",", ".");
  if (!raw) return null;
  const euros = Number(raw);
  if (!Number.isFinite(euros) || euros < 0 || euros > 10000) return null;
  if (euros === 0) return allowZero ? 0 : null;
  const cents = Math.round(euros * 100);
  return cents > 0 ? cents : allowZero ? 0 : null;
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

/**
 * The model a saved car may carry: a printed or upcoming model, or (Duplicate, the client 20 Dec 2026) the id of a car of its
 * own it is one more unit of. That car must be a first car itself (not a copy, not the trailer) and not this car; a copy
 * keeps its model when the first car was deleted since. Null: no model (this car's own id). Undefined: refused.
 */
async function acceptedModelKey(modelText: string, existingId: string | null): Promise<string | null | undefined> {
  if (REGISTERABLE_MODEL_KEYS.has(modelText)) return modelText;
  if (modelText === existingId) return null;
  if (isTrailerKey(modelText)) return undefined;
  if (existingId) {
    const [self] = await db.select({ modelKey: vehicles.modelKey }).from(vehicles).where(eq(vehicles.id, existingId)).limit(1);
    if (self?.modelKey === modelText) return modelText;
  }
  const [first] = await db
    .select({ id: vehicles.id, modelKey: vehicles.modelKey, name: vehicles.name })
    .from(vehicles)
    .where(eq(vehicles.id, modelText))
    .limit(1);
  if (!first || isTrailerVehicle(first) || vehicleModel(first) || fleetModelKey(first) !== first.id) return undefined;
  return modelText;
}

function imageFiles(formData: FormData): File[] {
  return formData.getAll("images").filter((value): value is File => value instanceof File);
}

export async function addVehicle(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const admin = await requireArea("/admin/vehicles");

  const enteredName = optionalText(formData, "name");
  const existingId = optionalText(formData, "id");
  if (!enteredName) return { ok: false, error: "name" };
  const name = displayVehicleName(enteredName);
  const amenities = amenityLines(formData);
  const electricRange = optionalText(formData, "electricRange")?.replace(/\s+/g, " ").slice(0, 400) ?? null;
  const luxuryFeatures = optionalText(formData, "luxuryFeatures")?.replace(/\s+/g, " ").slice(0, 800) ?? null;
  const luggageDescription = optionalText(formData, "luggageDescription")?.replace(/\s+/g, " ").slice(0, 400) ?? null;
  const minBookingHours = optionalInt(formData, "minBookingHours", 1, 72);
  const maxBookingHours = optionalInt(formData, "maxBookingHours", 1, 72);
  if (optionalText(formData, "minBookingHours") && minBookingHours == null) return { ok: false, error: "hours" };
  if (optionalText(formData, "maxBookingHours") && maxBookingHours == null) return { ok: false, error: "hours" };
  if (minBookingHours != null && maxBookingHours != null && minBookingHours > maxBookingHours) return { ok: false, error: "hours" };

  const seats = optionalInt(formData, "seats", 1, 16);
  const luggage = optionalInt(formData, "luggage", 0, 30);
  const rateWeekday = optionalCents(formData, "rateWeekday");
  const rateSaturday = optionalCents(formData, "rateSaturday", true);
  const rateSunday = optionalCents(formData, "rateSunday", true);
  const corpRateWeekday = optionalCents(formData, "corpRateWeekday");
  const corpRateSaturday = optionalCents(formData, "corpRateSaturday", true);
  const corpRateSunday = optionalCents(formData, "corpRateSunday", true);

  const modelText = optionalText(formData, "modelKey");
  const modelKey = modelText ? await acceptedModelKey(modelText, existingId) : null;
  if (modelText && modelKey === undefined) return { ok: false, error: "model" };
  const trailer = isTrailerVehicle({ id: existingId, modelKey, name });
  if (trailer) return { ok: false, error: "name" };
  // Tow bars are set on the luggage trailer card. A vehicle save leaves an existing flag alone.
  const rawAllowance = optionalText(formData, "includedKmPerHour");
  const includedKmPerHour = trailer || rawAllowance === "—" ? null : optionalInt(formData, "includedKmPerHour", 0, 10000);
  const rawCorpKm = optionalText(formData, "corporateRatePerKm");
  const rawPubKm = optionalText(formData, "publicRatePerKm");
  const corporateRatePerKm = rawCorpKm === "—" ? null : optionalCents(formData, "corporateRatePerKm");
  const publicRatePerKm = rawPubKm === "—" ? null : optionalCents(formData, "publicRatePerKm");

  const evRangeKm = optionalInt(formData, "evRangeKm", 0, 2000);
  if (optionalText(formData, "evRangeKm") && evRangeKm == null) return { ok: false, error: "range" };
  const editing = Boolean(existingId);
  const invalidFilled = (key: string, parsed: number | null) => Boolean(optionalText(formData, key)) && parsed == null;
  if (!editing && seats == null) return { ok: false, error: "seats" };
  if (editing && invalidFilled("seats", seats)) return { ok: false, error: "seats" };
  if (!editing && luggage == null) return { ok: false, error: "luggage" };
  if (editing && invalidFilled("luggage", luggage)) return { ok: false, error: "luggage" };
  if (!editing && (rateWeekday == null || rateSaturday == null || rateSunday == null || corpRateWeekday == null || corpRateSaturday == null || corpRateSunday == null)) {
    return { ok: false, error: "rate" };
  }
  if (
    editing &&
    (invalidFilled("rateWeekday", rateWeekday) ||
      invalidFilled("rateSaturday", rateSaturday) ||
      invalidFilled("rateSunday", rateSunday) ||
      invalidFilled("corpRateWeekday", corpRateWeekday) ||
      invalidFilled("corpRateSaturday", corpRateSaturday) ||
      invalidFilled("corpRateSunday", corpRateSunday))
  ) {
    return { ok: false, error: "rate" };
  }
  if (!editing && !trailer && includedKmPerHour == null) return { ok: false, error: "kmAllowance" };
  if (editing && !trailer && rawAllowance && rawAllowance !== "—" && includedKmPerHour == null) return { ok: false, error: "kmAllowance" };
  if (!editing && !trailer && (corporateRatePerKm == null || publicRatePerKm == null)) return { ok: false, error: "kmRate" };
  if (rawCorpKm && rawCorpKm !== "—" && corporateRatePerKm == null) return { ok: false, error: "kmRate" };
  if (rawPubKm && rawPubKm !== "—" && publicRatePerKm == null) return { ok: false, error: "kmRate" };

  const today = amsterdamToday();
  let before:
    | {
        apkExpiry: string | null;
        insuranceExpiry: string | null;
        listed: boolean;
        images: string[];
        includedKmPerHour: number | null;
        corporateRatePerKm: number | null;
        publicRatePerKm: number | null;
      }
    | undefined;
  if (existingId) {
    try {
      const [row] = await db
        .select({
          apkExpiry: vehicles.apkExpiry,
          insuranceExpiry: vehicles.insuranceExpiry,
          listed: vehicles.listed,
          images: vehicles.images,
          includedKmPerHour: vehicles.includedKmPerHour,
          corporateRatePerKm: vehicles.corporateRatePerKm,
          publicRatePerKm: vehicles.publicRatePerKm,
        })
        .from(vehicles)
        .where(eq(vehicles.id, existingId))
        .limit(1);
      before = row;
    } catch (error) {
      if (!isMissingColumnError(error)) {
        console.error("Error reading the vehicle before save:", error);
        return { ok: false, error: "save" };
      }
      const [row] = await db
        .select({
          apkExpiry: vehicles.apkExpiry,
          insuranceExpiry: vehicles.insuranceExpiry,
          listed: vehicles.listed,
          images: vehicles.images,
        })
        .from(vehicles)
        .where(eq(vehicles.id, existingId))
        .limit(1);
      before = row
        ? { ...row, includedKmPerHour: null, corporateRatePerKm: null, publicRatePerKm: null }
        : undefined;
    }
  }
  const apk = optionalIsoDate(formData, "apkExpiry");
  const insurance = optionalIsoDate(formData, "insuranceExpiry");
  if (apk && apk < today && apk !== before?.apkExpiry) return { ok: false, error: "apk-past" };
  if (insurance && insurance < today && insurance !== before?.insuranceExpiry) return { ok: false, error: "insurance-past" };

  const files = imageFiles(formData).filter((file) => file.size > 0);
  const replacementFiles = formData.getAll("replacements").filter((value): value is File => value instanceof File && value.size > 0);
  const order = parseGalleryOrder(formData.getAll("galleryOrder").map(String));
  const replaced = new Set(formData.getAll("replacedImageUrls").map(String));
  let kept = galleryImages(
    order
      ? order.flatMap((token) => (token.kind === "keep" ? [token.url] : []))
      : formData.getAll("existingImages").map(String).filter((url) => !replaced.has(url)),
  );
  const uploadCount = order
    ? order.filter((token) => token.kind === "replace" || token.kind === "new").length
    : files.length;
  if (order && (order.filter((token) => token.kind === "new").length !== files.length || order.filter((token) => token.kind === "replace").length !== replacementFiles.length)) {
    return { ok: false, error: "count" };
  }
  const photoCount = order ? order.length : kept.length + files.length;
  const hadPhotos = (before?.images?.length ?? 0) > 0;
  if (photoCount < 1 && (!existingId || hadPhotos)) return { ok: false, error: "photo" };
  if (photoCount > MAX_VEHICLE_PHOTOS) return { ok: false, error: "count" };
  let id = existingId && slug(existingId) === existingId ? existingId : slug(name);
  if (!id) return { ok: false, error: "name" };

  if (!existingId) {
    const taken = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, id)).limit(1);
    if (taken.length > 0) id = `${id.slice(0, 60)}_${Date.now().toString(36)}`.slice(0, 64);
  }

  // A duplicated car arrives with the original's photos: it gets copies of its own
  const adopted = await adoptFleetImages(id, kept);
  if (!adopted.ok) {
    if (!existingId) await removeFleetImages(id);
    return { ok: false, error: adopted.error };
  }
  const adoptedByOriginal = new Map(Object.entries(adopted.fromOriginal));
  kept = adopted.urls;
  const keptSlots = kept.map((url) => fleetImageSlot(id, url)).filter((slot): slot is number => slot != null);
  const uploads = order
    ? order.flatMap((token) => {
        if (token.kind === "replace") {
          const file = replacementFiles.shift();
          return file ? [file] : [];
        }
        if (token.kind === "new") {
          const file = files.shift();
          return file ? [file] : [];
        }
        return [];
      })
    : files;
  const saved = await saveFleetImages(id, uploads, { replace: keptSlots.length === 0, reserved: keptSlots });
  if (!saved.ok) {
    if (!existingId) await removeFleetImages(id);
    return { ok: false, error: saved.error };
  }
  const savedUrls = [...saved.urls];
  const images = galleryImages(
    order
      ? order.map((token) => {
          if (token.kind === "keep") return adoptedByOriginal.get(token.url) ?? "";
          return savedUrls.shift() ?? "";
        })
      : [...kept, ...saved.urls],
  );
  if (images.length < 1 && (!existingId || hadPhotos)) return { ok: false, error: "photo" };

  const allowanceProvided = !trailer && rawAllowance != null && rawAllowance !== "—";
  const corpKmProvided = rawCorpKm != null && rawCorpKm !== "—";
  const pubKmProvided = rawPubKm != null && rawPubKm !== "—";

  // When updating an existing vehicle, preserve any existing KM settings if the field was omitted or left blank.
  const effectiveIncludedKm = trailer
    ? null
    : allowanceProvided
      ? includedKmPerHour
      : existingId
        ? (before?.includedKmPerHour ?? null)
        : includedKmPerHour;
  const effectiveCorpKm = corpKmProvided
    ? corporateRatePerKm
    : existingId
      ? (before?.corporateRatePerKm ?? null)
      : corporateRatePerKm;
  const effectivePubKm = pubKmProvided
    ? publicRatePerKm
    : existingId
      ? (before?.publicRatePerKm ?? null)
      : publicRatePerKm;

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
    effectiveIncludedKm != null ||
    effectiveCorpKm != null ||
    effectivePubKm != null ||
    modelKey != null;

  const baseCatalog = {
    name,
    licensePlate: optionalText(formData, "licensePlate"),
    color: optionalText(formData, "color"),
    apkExpiry: apk,
    insuranceExpiry: insurance,
    modelKey,
    seats,
    luggage,
    evRangeKm,
    rateWeekday,
    rateSaturday,
    rateSunday,
    listed: true,
    updatedAt: new Date(),
    images,
  };

  const catalog = {
    ...baseCatalog,
    includedKmPerHour: effectiveIncludedKm,
    corporateRatePerKm: effectiveCorpKm,
    publicRatePerKm: effectivePubKm,
    electricRange,
    minBookingHours,
    maxBookingHours,
    luxuryFeatures,
    luggageDescription,
    amenities,
  };

  // Duplicate (admin Fleet page): the new car starts switched off and keeps the original's coming-soon state, so a model that
  // is not bookable yet does not become bookable through its copy (review of 20 Dec 2026)
  const copyFromId = existingId ? null : optionalText(formData, "copyFrom");
  const [copySourceRow] = copyFromId
    ? await db
        .select({
          comingSoon: vehicles.comingSoon,
          comingSoonExpected: vehicles.comingSoonExpected,
          canTowTrailer: vehicles.canTowTrailer,
        })
        .from(vehicles)
        .where(eq(vehicles.id, copyFromId))
        .limit(1)
    : [];
  const copySource = copySourceRow
    ? {
        comingSoon: copySourceRow.comingSoon,
        comingSoonExpected: copySourceRow.comingSoonExpected,
        canTowTrailer: copySourceRow.canTowTrailer,
      }
    : null;

  const writeVehicleRow = async (rowValues: Partial<typeof catalog> & Pick<typeof catalog, "name">) => {
    if (existingId) {
      await db.transaction(async (tx) => {
        await tx.update(vehicles).set(rowValues).where(eq(vehicles.id, existingId));
        // Bookings hold the model key the booking form offers (fleetModelKey), so only a change of that moves them
        const group = fleetModelKey({ id: existingId, modelKey });
        if (group !== existingId) await rekeyBookings(tx, existingId, group);
      });
    } else {
      await db.insert(vehicles).values({
        id,
        status: modelKey && !copySource ? "available" : "unavailable",
        canTowTrailer: false,
        ...copySource,
        ...rowValues,
      });
    }
  };

  try {
    let row: Partial<typeof catalog> & Pick<typeof catalog, "name"> = catalog;
    let wrote = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        await writeVehicleRow(row);
        wrote = true;
        break;
      } catch (error) {
        const missing = missingColumnName(error);
        if (
          missing != null &&
          ["electric_range", "min_booking_hours", "max_booking_hours", "luxury_features", "luggage_description"].includes(missing) &&
          ("electricRange" in row || "luxuryFeatures" in row || "luggageDescription" in row)
        ) {
          const {
            electricRange: _rangeText,
            minBookingHours: _minHours,
            maxBookingHours: _maxHours,
            luxuryFeatures: _luxury,
            luggageDescription: _luggageText,
            ...rest
          } = row;
          row = rest;
          continue;
        }
        if (missing === "amenities" && "amenities" in row) {
          const { amenities: _amenities, ...rest } = row;
          row = rest;
          continue;
        }
        if (
          missing != null &&
          ["included_km_per_hour", "corporate_rate_per_km", "public_rate_per_km"].includes(missing) &&
          ("includedKmPerHour" in row || "corporateRatePerKm" in row || "publicRatePerKm" in row)
        ) {
          const { includedKmPerHour: _km, corporateRatePerKm: _corp, publicRatePerKm: _pub, ...rest } = row;
          row = rest;
          continue;
        }
        if (isNotNullViolation(error) && "evRangeKm" in row && row.evRangeKm == null) {
          const { evRangeKm: _range, ...rest } = row;
          row = rest;
          continue;
        }
        if (missing === "can_tow_trailer" && "canTowTrailer" in row) {
          const { canTowTrailer: _tow, ...rest } = row;
          row = rest;
          continue;
        }
        if (isMissingColumnError(error)) {
          if ("canTowTrailer" in row) {
            const { canTowTrailer: _tow, ...rest } = row;
            row = rest;
            continue;
          }
          if ("includedKmPerHour" in row || "corporateRatePerKm" in row || "publicRatePerKm" in row) {
            const { includedKmPerHour: _km, corporateRatePerKm: _corp, publicRatePerKm: _pub, ...rest } = row;
            row = rest;
            continue;
          }
          if (
            "electricRange" in row ||
            "minBookingHours" in row ||
            "maxBookingHours" in row ||
            "luxuryFeatures" in row ||
            "luggageDescription" in row
          ) {
            const {
              electricRange: _rangeText,
              minBookingHours: _minHours,
              maxBookingHours: _maxHours,
              luxuryFeatures: _luxury,
              luggageDescription: _luggageText,
              ...rest
            } = row;
            row = rest;
            continue;
          }
          if ("amenities" in row) {
            const { amenities: _amenities, ...rest } = row;
            row = rest;
            continue;
          }
        }
        const checkName = constraintName(error);
        if (checkName === "vehicles_booking_hours") return { ok: false, error: "hours" };
        console.error("Error saving vehicle:", error);
        return { ok: false, error: "save" };
      }
    }
    if (!wrote) return { ok: false, error: "save" };

    const rateTargetKey = trailer ? "trailer" : fleetModelKey({ id, modelKey });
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
    // Preserve model-level KM settings in app_settings unless explicitly provided on the form.
    const kmOverridePatch: {
      includedKmPerHour?: number | null;
      corporateRatePerKm?: number | null;
      publicRatePerKm?: number | null;
    } = {};
    if (trailer) kmOverridePatch.includedKmPerHour = null;
    else if (allowanceProvided) kmOverridePatch.includedKmPerHour = includedKmPerHour;
    if (corpKmProvided) kmOverridePatch.corporateRatePerKm = corporateRatePerKm;
    if (pubKmProvided) kmOverridePatch.publicRatePerKm = publicRatePerKm;
    if (Object.keys(kmOverridePatch).length > 0) {
      applyVehicleKmPatch(overrides, rateTargetKey, kmOverridePatch);
    }
    await writeStoredRateOverrides(admin.id, overrides);
  } catch (error) {
    console.error("Error saving vehicle:", error);
    if (!existingId) await removeFleetImages(id);
    return { ok: false, error: "save" };
  }

  // The units of one model share its rates (the booking form offers one price per model): the model's other cars take the
  // public hourly and km rates just saved, so the price does not depend on which unit is listed first (20 Dec 2026). Best
  // effort: the car itself is saved, a failed sync must not undo it.
  if (!trailer) {
    const shared = {
      ...(rateWeekday != null ? { rateWeekday } : {}),
      ...(rateSaturday != null ? { rateSaturday } : {}),
      ...(rateSunday != null ? { rateSunday } : {}),
      ...(allowanceProvided ? { includedKmPerHour: effectiveIncludedKm } : {}),
      ...(corpKmProvided ? { corporateRatePerKm: effectiveCorpKm } : {}),
      ...(pubKmProvided ? { publicRatePerKm: effectivePubKm } : {}),
    };
    try {
      const group = fleetModelKey({ id, modelKey });
      const siblings = (await db.select({ id: vehicles.id, modelKey: vehicles.modelKey }).from(vehicles))
        .filter((car) => car.id !== id && fleetModelKey(car) === group)
        .map((car) => car.id);
      if (siblings.length > 0 && Object.keys(shared).length > 0) {
        await db.update(vehicles).set({ ...shared, updatedAt: new Date() }).where(inArray(vehicles.id, siblings));
      }
    } catch (error) {
      console.error("Error sharing the rates with the model's other cars:", error);
    }
  }

  const keepSlots = new Set(
    images.flatMap((url) => {
      const slot = fleetImageSlot(id, url);
      return slot == null ? [] : [slot];
    }),
  );
  await pruneFleetImages(id, keepSlots).catch((error) => console.error("Error pruning vehicle photos:", error));

  publishFleetChange();
  return { ok: true };
}

export async function saveKmRateCard(formData: FormData): Promise<{ ok?: boolean; error?: string }> {
  const admin = await requireArea("/admin/vehicles");
  const t = (await adminDictionary()).admin.vehicles;
  const keys = formData
    .getAll("key")
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  if (keys.length === 0) return { error: t.formError };

  const patches: KmRatePatch[] = [];
  for (const key of keys) {
    const trailer = isTrailerKey(key);
    const rawAllowance = optionalText(formData, `includedKmPerHour:${key}`);
    const includedKmPerHour =
      trailer || rawAllowance === "—" ? null : optionalInt(formData, `includedKmPerHour:${key}`, 0, 10000);
    if (!trailer && rawAllowance && rawAllowance !== "—" && includedKmPerHour == null) {
      return { error: t.kmAllowanceInvalid };
    }

    const rawCorp = optionalText(formData, `corporateRatePerKm:${key}`);
    const corporateRatePerKm = rawCorp === "—" ? null : optionalCents(formData, `corporateRatePerKm:${key}`);
    if (rawCorp && rawCorp !== "—" && corporateRatePerKm == null) {
      return { error: t.kmRateInvalid };
    }

    const rawPub = optionalText(formData, `publicRatePerKm:${key}`);
    const publicRatePerKm = rawPub === "—" ? null : optionalCents(formData, `publicRatePerKm:${key}`);
    if (rawPub && rawPub !== "—" && publicRatePerKm == null) {
      return { error: t.kmRateInvalid };
    }

    patches.push({ key, includedKmPerHour, corporateRatePerKm, publicRatePerKm });
  }

  try {
    await persistVehicleKmOverrides(admin.id, patches, { fromServerAction: true });
    refresh();
    return { ok: true };
  } catch (error) {
    console.error("Error saving km rate card:", error);
    return { error: t.formError };
  }
}

export async function adjustOverallPricing(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const admin = await requireArea("/admin/vehicles");

  const rawSegment = optionalText(formData, "segment");
  const segment: Segment | "all" =
    rawSegment === "corporate" || rawSegment === "public" || rawSegment === "all" ? rawSegment : "all";
  const mode: "percent" | "euro" = optionalText(formData, "mode") === "euro" ? "euro" : "percent";
  const rawDelta = optionalText(formData, "delta")?.replace(",", ".");
  const delta = rawDelta ? Number(rawDelta) : NaN;
  if (
    !Number.isFinite(delta) ||
    delta === 0 ||
    Math.abs(delta) > 500 ||
    (mode === "percent" && delta <= -100)
  ) {
    return { ok: false, error: "delta" };
  }

  const rawDays = formData.getAll("days").filter((v): v is string => typeof v === "string");
  const days = rawDays.filter((d): d is DayKind => d === "weekday" || d === "saturday" || d === "sunday");

  try {
    const current = await readStoredRateOverrides();
    let updated: ReturnType<typeof applyOverallRateAdjustment>;
    try {
      updated = applyOverallRateAdjustment(current, {
        segment,
        mode,
        delta,
        days: days.length > 0 ? days : undefined,
      });
    } catch (rangeErr) {
      if (rangeErr instanceof RangeError) {
        return { ok: false, error: "Adjustment would result in a zero or negative rate." };
      }
      throw rangeErr;
    }
    await writeStoredRateOverrides(admin.id, updated);

    if (segment === "public" || segment === "all") {
      const allCars = await db.select({ id: vehicles.id, modelKey: vehicles.modelKey }).from(vehicles);
      for (const car of allCars) {
        const key = vehicleModel(car);
        if (!key || !updated[key]?.public) continue;
        const wk = updated[key]!.public!.weekday ?? null;
        const satRaw = updated[key]!.public!.saturday;
        const sunRaw = updated[key]!.public!.sunday;
        const sat = satRaw && satRaw > 0 ? satRaw : wk;
        const sun = sunRaw && sunRaw > 0 ? sunRaw : wk;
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
    const [row] = await db.select({ id: vehicles.id, modelKey: vehicles.modelKey, name: vehicles.name }).from(vehicles).where(eq(vehicles.id, id)).limit(1);
    if (row && isTrailerVehicle(row)) {
      console.error("❌ Delete vehicle failed: the luggage trailer is managed as an add-on");
      return;
    }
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
  const model = fleetModelKey(car);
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