"use server";

import { hasTrailer } from "@/lib/pricing/extras";
import { eq } from "drizzle-orm";
import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { clashingReference, lockFleet } from "@/lib/fleet/availability";
import { fleetCanTowTrailer } from "@/lib/fleet/catalog";
import { fleetPicks, VEHICLE_CHOICES } from "@/lib/fleet/vehicles";

export type AssignState = { ok?: boolean; error?: string };

const input = z.object({
  id: z.uuid(),
  // "" means no car chosen yet
  vehicle: z.union([z.literal(""), z.enum(VEHICLE_CHOICES)]),
});

/**
 * Gives a booking its car. A confirmed or paid booking holds the car, so the change is refused while another held booking
 * holds that car at that time (the look and the save happen together under the fleet lock). Any other booking keeps the
 * choice until it is confirmed.
 */
export async function assignVehicle(_prev: AssignState, formData: FormData): Promise<AssignState> {
  const admin = await requireAdmin();
  const parsed = input.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Choose one of the cars in the list." };
  const { id } = parsed.data;
  const vehicle = parsed.data.vehicle || null;

  const result = await db.transaction(async (tx) => {
    // Always under the lock: the status read here decides whether the car is held, and a confirmation could be in flight
    await lockFleet(tx);
    const [before] = await tx.select().from(schema.quoteRequests).where(eq(schema.quoteRequests.id, id)).limit(1);
    if (!before) return { error: "Request not found." } as const;
    if ((before.vehicle ?? null) === vehicle) return { ok: true } as const;
    // The luggage trailer needs a car that can tow it: not the Audi e-tron GT on its own (the client, 26 Nov 2026)
    // The assigned car replaces the first of the booking's cars; the others stay (lib/fleet/held.ts)
    if (vehicle && vehicle !== "advise" && hasTrailer(before.extras) && !(await fleetCanTowTrailer([vehicle, ...fleetPicks(before.vehicles).slice(1).map((p) => p.key)]))) {
      return { error: "That car cannot tow the luggage trailer. Choose a car with a tow bar, or remove the trailer first." } as const;
    }
    if (before.status === "confirmed" || before.status === "paid") {
      const clash = await clashingReference(tx, { ...before, vehicle });
      if (clash) return { error: hasTrailer(before.extras) ? `That car, or the luggage trailer, is already booked at that time (${clash}). Choose another car, or remove the trailer.` : `That car is already booked at that time (${clash}). Choose another car.` } as const;
    }
    await tx.update(schema.quoteRequests).set({ vehicle }).where(eq(schema.quoteRequests.id, id));
    await tx.insert(schema.requestEvents).values({
      requestId: id,
      adminId: admin.id,
      event: "changes",
      params: { changes: [{ kind: "vehicle", from: before.vehicle, to: vehicle }] },
    });
    return { ok: true } as const;
  });

  if ("error" in result) return { error: result.error };
  revalidatePath("/admin/requests/schedule");
  revalidatePath("/admin");
  refresh();
  return { ok: true };
}
