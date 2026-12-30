"use server";

import { balanceChargesCents, repricedAmount } from "@/lib/admin/charges";
import { and, eq, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { cleanCars } from "@/app/[locale]/_components/booking/trip";
import type { RequestEventChange } from "@/lib/admin/events";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { fleetCanTowTrailer } from "@/lib/fleet/catalog";
import { allocationFor, fleetPicks } from "@/lib/fleet/vehicles";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { priceForRequest } from "@/lib/pricing/quote";
import { applyCustomCloseProtectionRate, storedQuoteEuros, type Price } from "@/lib/pricing/rates";
import { hasTrailer, TRAILER_KEY } from "@/lib/pricing/extras";
import { refreshCorporateInvoiceForRequest } from "@/lib/corporate/mollie-invoice";

export type CarsState = { ok?: boolean; error?: string };

const q = schema.quoteRequests;

/** A booking's cars as one comparable line: "audi:2|range_rover:1", in fleet order. */
const carsKey = (cars: readonly { key: string; count: number }[]) => cars.map((c) => `${c.key}:${c.count}`).join("|");

function preserveCloseProtectionOnReprice(before: { priceEstimate?: Price | null }, next: Price | null): Price | null {
  if (!next) return null;
  const prev = before.priceEstimate;
  if (!prev) return next;
  let result = next;
  if (prev.purpose) result = { ...result, purpose: prev.purpose };
  if (typeof prev.customSecurityCents === "number" && prev.customSecurityCents > 0) {
    result = applyCustomCloseProtectionRate(result, prev.customSecurityCents, {
      tier: prev.closeProtectionTier,
      label: prev.closeProtectionLabel,
      closeProtection: prev.closeProtection,
    });
  } else if (prev.closeProtectionLabel) {
    result = { ...result, closeProtectionLabel: prev.closeProtectionLabel };
  }
  return result;
}

/**
 * The booking manager changes a booking's cars while reviewing it (the client, 8 Nov 2026): "we can't give you five VLEs,
 * but three, and two of another car". Only before it is approved (an approved booking holds its cars, and the car card below
 * changes those under the fleet lock), and only if the booking is still in the status the manager saw. The booking is priced
 * again at its own rates; an amount that came from the rate card follows the new price, one the team typed is kept.
 */
export async function updateCars(_prev: CarsState, formData: FormData): Promise<CarsState> {
  const admin = await requireAdmin();
  const t = (await adminDictionary()).admin.review;
  const input = z.object({ requestId: z.uuid(), seenStatus: z.string(), cars: z.string().max(2000) }).safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: t.failed };

  const fromRows = [...formData.entries()].flatMap(([name, raw]) => {
    if (!name.startsWith("qty:") || typeof raw !== "string") return [];
    return [{ key: name.slice(4), quantity: Number(raw) }];
  });
  const asked =
    fromRows.length > 0
      ? fromRows
      : input.data.cars.split("|").flatMap((part) => {
          const split = part.lastIndexOf(":");
          if (split < 1) return [];
          return [{ key: part.slice(0, split), quantity: Number(part.slice(split + 1)) }];
        });
  const totalCars = asked.reduce((sum, item) => sum + (Number.isFinite(item.quantity) ? item.quantity : 0), 0);
  const cars = cleanCars(asked.map((item) => ({ key: item.key, count: item.quantity })));
  if (totalCars <= 0 || cars.reduce((sum, car) => sum + car.count, 0) <= 0) return { error: t.carsNone };

  const [before] = await db.select().from(q).where(eq(q.id, input.data.requestId)).limit(1);
  if (!before || before.status !== input.data.seenStatus) return { error: t.stale };
  if (before.status !== "new" && before.status !== "contacted" && before.status !== "quoted") return { error: t.carsLocked };
  // The luggage trailer needs a car that can tow it: the Audi e-tron GT cannot (the client, 26 Nov 2026)
  if (hasTrailer(before.extras) && !(await fleetCanTowTrailer(cars.map((c) => c.key)))) return { error: t.carsNoTow };

  const fleet = allocationFor({ passengers: before.passengers, vehicle: cars[0].key, vehicles: cars });
  // Priced outside the transaction (the drive time may be looked up), at the rates the booking was made at
  const segment = before.priceEstimate?.segment ?? (before.corporateContactId ? "corporate" : "public");
  const rawPrice = await priceForRequest(
    { ...before, vehicle: fleet.vehicle ?? null, vehicles: fleet.vehicles, closeProtectionTier: before.priceEstimate?.closeProtectionTier },
    segment,
  );
  const price = preserveCloseProtectionOnReprice(before, rawPrice);
  // The rate card's own total follows the new price (with any close protection added on top); a typed total is kept
  const quotedAmount = repricedAmount({ quotedAmount: before.quotedAmount, snapshotEuros: storedQuoteEuros(before.priceEstimate) }, storedQuoteEuros(price), await balanceChargesCents(before.id));

  const from = carsKey(fleetPicks(before.vehicles).length > 0 ? fleetPicks(before.vehicles) : before.vehicle && before.vehicle !== "advise" ? [{ key: before.vehicle, count: before.vehicleCount }] : []);
  const to = carsKey(cars);
  if (from === to) return { ok: true };

  const saved = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(q)
      .set({ vehicle: fleet.vehicle ?? null, vehicleCount: fleet.vehicleCount, vehicles: fleet.vehicles, priceEstimate: price, quotedAmount, updatedAt: sql`now()` })
      .where(and(eq(q.id, before.id), eq(q.status, before.status)))
      .returning({ id: q.id });
    if (!row) return false;
    const changes: RequestEventChange[] = [{ kind: "cars", from, to }];
    if ((before.quotedAmount ?? null) !== (quotedAmount ?? null)) changes.push({ kind: "quote", from: before.quotedAmount, to: quotedAmount });
    await tx.insert(schema.requestEvents).values({ requestId: before.id, adminId: admin.id, event: "changes", params: { changes } });
    return true;
  });
  if (!saved) return { error: t.stale };
  await refreshCorporateInvoiceForRequest(before.id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  refresh();
  return { ok: true };
}

/**
 * Takes the luggage trailer off a booking that is still being reviewed (26 Nov 2026): the one trailer may already be
 * booked then, and this lets the team approve the rest of the booking. Priced again like a change of cars.
 */
export async function removeTrailer(_prev: CarsState, formData: FormData): Promise<CarsState> {
  const admin = await requireAdmin();
  const t = (await adminDictionary()).admin.review;
  const input = z.object({ requestId: z.uuid(), seenStatus: z.string() }).safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: t.failed };
  const [before] = await db.select().from(q).where(eq(q.id, input.data.requestId)).limit(1);
  if (!before || before.status !== input.data.seenStatus) return { error: t.stale };
  if (before.status !== "new" && before.status !== "contacted" && before.status !== "quoted") return { error: t.carsLocked };
  if (!hasTrailer(before.extras)) return { ok: true };

  const extras = (before.extras ?? []).filter((e) => e.key !== TRAILER_KEY);
  const segment = before.priceEstimate?.segment ?? (before.corporateContactId ? "corporate" : "public");
  const rawPrice = await priceForRequest(
    { ...before, extras, closeProtectionTier: before.priceEstimate?.closeProtectionTier },
    segment,
  );
  const price = preserveCloseProtectionOnReprice(before, rawPrice);
  // The rate card's own total follows the new price (with any close protection added on top); a typed total is kept
  const quotedAmount = repricedAmount({ quotedAmount: before.quotedAmount, snapshotEuros: storedQuoteEuros(before.priceEstimate) }, storedQuoteEuros(price), await balanceChargesCents(before.id));

  const saved = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(q)
      .set({ extras: extras.length > 0 ? extras : null, priceEstimate: price, quotedAmount, updatedAt: sql`now()` })
      .where(and(eq(q.id, before.id), eq(q.status, before.status)))
      .returning({ id: q.id });
    if (!row) return false;
    const changes: RequestEventChange[] = [{ kind: "trailer", to: false }];
    if ((before.quotedAmount ?? null) !== (quotedAmount ?? null)) changes.push({ kind: "quote", from: before.quotedAmount, to: quotedAmount });
    await tx.insert(schema.requestEvents).values({ requestId: before.id, adminId: admin.id, event: "changes", params: { changes } });
    return true;
  });
  if (!saved) return { error: t.stale };
  await refreshCorporateInvoiceForRequest(before.id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  refresh();
  return { ok: true };
}
