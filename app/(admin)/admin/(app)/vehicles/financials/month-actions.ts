"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { monthBounds, parseEuroInput } from "@/lib/financials/month-balance";

export async function saveVehicleMonthCost(input: {
  vehicleId: string;
  month: string;
  startingCost: string;
  driverCost: string;
}): Promise<{ ok: true } | { error: string }> {
  await requireArea("/admin/vehicles/financials");
  const { admin } = await adminDictionary();
  const copy = admin.vehicles.month;
  const bounds = monthBounds(input.month);
  const vehicleId = input.vehicleId.trim();
  if (!bounds || !vehicleId) return { error: copy.saveFailed };

  const startingText = input.startingCost.trim();
  const driverText = input.driverCost.trim();
  const starting = startingText ? parseEuroInput(startingText) : null;
  const driver = driverText ? parseEuroInput(driverText) : null;
  if ((startingText && starting == null) || (driverText && driver == null)) return { error: copy.invalidAmount };

  const [car] = await db.select({ id: schema.vehicles.id }).from(schema.vehicles).where(eq(schema.vehicles.id, vehicleId)).limit(1);
  if (!car) return { error: copy.saveFailed };

  try {
    if (starting == null && driver == null) {
      await db
        .delete(schema.vehicleMonthCosts)
        .where(and(eq(schema.vehicleMonthCosts.vehicleId, vehicleId), eq(schema.vehicleMonthCosts.month, bounds.month)));
    } else {
      const values = {
        vehicleId,
        month: bounds.month,
        startingCost: starting == null ? null : starting.toFixed(2),
        driverCost: driver == null ? null : driver.toFixed(2),
        updatedAt: new Date(),
      };
      await db
        .insert(schema.vehicleMonthCosts)
        .values(values)
        .onConflictDoUpdate({
          target: [schema.vehicleMonthCosts.vehicleId, schema.vehicleMonthCosts.month],
          set: {
            startingCost: values.startingCost,
            driverCost: values.driverCost,
            updatedAt: values.updatedAt,
          },
        });
    }
  } catch (error) {
    console.error("[vehicle-month] save failed", error);
    return { error: copy.saveFailed };
  }

  revalidatePath("/admin/vehicles/financials");
  return { ok: true };
}
