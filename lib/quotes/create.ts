import "server-only";
import { db, schema } from "@/lib/db";
import type { QuoteRequest } from "@/lib/db/schema";
import { isUniqueViolation, makeReference } from "@/lib/request-meta";
import { clashingReference, fleetSlotFree, lockFleet } from "@/lib/fleet/availability";
import { routeHold } from "@/lib/fleet/route";
import { storedQuoteEuros } from "@/lib/pricing/rates";

/** A booking was saved as confirmed for a car that another confirmed booking already holds at that time. */
export class CarClashError extends Error {
  constructor(readonly reference: string) {
    super(`The car is already booked on ${reference}`);
  }
}

/** Every car of the requested class is already held for this pickup, including by bookings that are not confirmed yet. */
export class NoVehicleError extends Error {
  constructor() {
    super("No vehicles available for this time slot.");
  }
}

type NewQuoteRequest = Omit<typeof schema.quoteRequests.$inferInsert, "id" | "reference">;
type NewEvent = Omit<typeof schema.requestEvents.$inferInsert, "id" | "requestId">;

/**
 * Saves a request with a fresh reference and its first timeline events (by default "received"), together: a request
 * never exists without its history. The website, the portal and the team's own booking form all save through here.
 *
 * A booking saved as confirmed holds its car, so it is refused (CarClashError) when another confirmed booking already
 * holds that car at that time. The look and the save happen together under the fleet lock. A confirmed booking also gets
 * its trip length from the route (asked before the lock is taken, and only ever an improvement on the estimate).
 *
 * References are random, so two can collide; the whole transaction is then retried with a new one (a failed insert
 * cannot be retried inside the transaction it broke). Any other error is thrown for the caller to log and report.
 */
export async function createQuoteRequest(input: NewQuoteRequest, events: NewEvent[] = [{ event: "received" }]): Promise<QuoteRequest> {
  // The amount is the rate-card total from this request, and later status updates leave it alone.
  // A quote the team typed on their own form is kept as they typed it.
  // On-Request custom security bookings stay unquoted (`quotedAmount: null`) until Admin sets the security fare.
  const seeded =
    input.quotedAmount == null
      ? { ...input, quotedAmount: input.priceEstimate?.onRequest ? null : storedQuoteEuros(input.priceEstimate) }
      : input;
  const hold = seeded.status === "confirmed" ? await routeHold(seeded) : null;
  const values = hold
    ? { ...seeded, blockMinutes: seeded.blockMinutes ?? hold.blockMinutes, driveBackMinutes: seeded.driveBackMinutes ?? hold.driveBackMinutes }
    : seeded;
  for (let attempt = 1; ; attempt++) {
    try {
      const request = await db.transaction(async (tx) => {
        await lockFleet(tx);
        // A request that is not confirmed yet is always accepted. A car or add-on clash is settled on the admin schedule,
        // not by refusing the visitor's checkout.
        if (values.status === "confirmed" && !(await fleetSlotFree(tx, values))) throw new NoVehicleError();
        if (values.status === "confirmed") {
          const clash = await clashingReference(tx, {
            vehicle: values.vehicle ?? null,
            vehicles: values.vehicles ?? null,
            extras: values.extras ?? null,
            pickupAt: values.pickupAt ?? null,
            returnAt: values.returnAt ?? null,
            service: values.service,
            durationHours: values.durationHours ?? null,
            blockMinutes: values.blockMinutes ?? null,
            driveBackMinutes: values.driveBackMinutes ?? null,
          });
          if (clash) throw new CarClashError(clash);
        }
        // Payment standing starts OPEN (pending): only Mollie webhook sync or an admin marks PAID.
        const [request] = await tx
          .insert(schema.quoteRequests)
          .values({ ...values, reference: makeReference("EE"), paymentStatus: "OPEN" })
          .returning();
        if (events.length > 0) await tx.insert(schema.requestEvents).values(events.map((e) => ({ ...e, requestId: request.id })));
        return request;
      });
      if (request.status === "confirmed" || request.status === "completed") {
        const { allocateAddons } = await import("@/app/(admin)/admin/(app)/addons/actions");
        await allocateAddons(request.extras).catch((err) => console.error("[addons] allocate", err));
      }
      return request;
    } catch (err) {
      if (!isUniqueViolation(err) || attempt === 3) throw err;
    }
  }
}
