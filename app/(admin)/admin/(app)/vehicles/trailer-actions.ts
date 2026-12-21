"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { publishFleetRevalidation, readStoredRateOverrides, writeStoredRateOverrides } from "@/lib/admin/vehicle-rates";
import { MAX_EXPECTED_LENGTH } from "@/lib/fleet/coming-soon";
import { fleetModelKey, isTrailerVehicle } from "@/lib/fleet/vehicles";
import { TRAILER_KEY, TRAILER_RATE_KEY } from "@/lib/pricing/extras";
import { parseTrailerForm } from "./trailer-rules";

/**
 * The luggage trailer in one place on the Fleet page (the client, Dec 2026): whether it can be booked, its hourly rates
 * (VAT included), and which cars have a tow bar. Availability is the add-ons row, the rates go in the rate overrides under
 * "trailer" (read by every price, lib/pricing/extras.ts trailerHourlyRates), the tow bars are the vehicles' own flag.
 */
export async function saveTrailer(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/vehicles");
  const parsed = parseTrailerForm(formData, MAX_EXPECTED_LENGTH);
  if ("error" in parsed) return parsed;

  const rows = await db.select({ id: schema.vehicles.id, modelKey: schema.vehicles.modelKey, name: schema.vehicles.name }).from(schema.vehicles);
  // Only the models the form showed: a model added since the page loaded keeps its own tow-bar setting.
  // Every vehicle row of a shown model takes the same tow-bar flag.
  const shown = new Set(formData.getAll("shown").map(String));
  const cars = rows.filter((row) => !isTrailerVehicle(row) && shown.has(fleetModelKey(row)));
  const shownModels = new Set(cars.map((car) => fleetModelKey(car)));
  const unknown = parsed.tow.filter((id) => !shownModels.has(id));
  if (unknown.length > 0) return { error: "A chosen car is no longer in the fleet. Reload the page and try again." };

  const overrides = await readStoredRateOverrides();
  overrides[TRAILER_RATE_KEY] = { public: { weekday: parsed.publicCents }, corporate: { weekday: parsed.corporateCents } };

  await db.transaction(async (tx) => {
    const [addon] = await tx.select({ key: schema.addons.key }).from(schema.addons).where(eq(schema.addons.key, TRAILER_KEY)).limit(1);
    const values = {
      availability: parsed.availability,
      comingSoonExpected: parsed.availability === "coming_soon" ? parsed.expected || null : null,
      updatedAt: new Date(),
    };
    if (addon) await tx.update(schema.addons).set(values).where(eq(schema.addons.key, TRAILER_KEY));
    else await tx.insert(schema.addons).values({ key: TRAILER_KEY, name: "Luggage trailer", ...values });
    for (const car of cars) {
      await tx.update(schema.vehicles).set({ canTowTrailer: parsed.tow.includes(fleetModelKey(car)) }).where(eq(schema.vehicles.id, car.id));
    }
  });
  await writeStoredRateOverrides(admin.id, overrides);

  publishFleetRevalidation(true);
  refresh();
  return { ok: true };
}
