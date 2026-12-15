import "server-only";

import { and, asc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { displayVehicleName } from "@/lib/fleet/vehicles";
import { amsterdamWallToUtc } from "@/lib/drivers/time";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { viewFromRow } from "./vehicle-financials";
import {
  allocateBookingRevenue,
  currentMonthKey,
  monthBounds,
  monthlyBalance,
  recognizedPaidEur,
  type MonthBalanceStatus,
} from "./month-balance";

const q = schema.quoteRequests;
const pay = schema.payments;
const cars = schema.vehicles;
const links = schema.driverAssignments;
const drivers = schema.drivers;

export type MonthCostRow = {
  vehicleId: string;
  name: string;
  plate: string | null;
  /** Saved target for this month. Null uses the fixed running cost. */
  startingOverride: number | null;
  fallbackStarting: number;
  /** Saved driver payout. Null means nothing has been entered. */
  driverCost: number | null;
  drivers: string[];
  paidCount: number;
  paidEur: number;
  balanceEur: number;
  status: MonthBalanceStatus;
};

export type MonthBoard = {
  month: string;
  rows: MonthCostRow[];
  loadError: boolean;
};

const num = (value: string | null | undefined) => {
  const parsed = Number(value ?? "");
  return Number.isFinite(parsed) ? parsed : null;
};

export async function loadMonthBoard(requested: string | undefined): Promise<MonthBoard> {
  await requireAdmin();
  const month = monthBounds(requested ?? "") ? requested! : currentMonthKey();
  const bounds = monthBounds(month)!;
  try {
    const [fleet, financials, saved, assignments] = await Promise.all([
      db
        .select({ id: cars.id, name: cars.name, licensePlate: cars.licensePlate, modelKey: cars.modelKey })
        .from(cars)
        .orderBy(asc(cars.name)),
      db.select().from(schema.vehicleFinancials),
      loadSavedMonth(bounds.month),
      db
        .select({ vehicleId: links.vehicleId, driverName: drivers.name })
        .from(links)
        .innerJoin(drivers, eq(drivers.id, links.driverId))
        .where(and(lt(links.startTime, amsterdamWallToUtc(bounds.end, "00:00")!), gt(links.endTime, amsterdamWallToUtc(bounds.start, "00:00")!))),
    ]);

    const bookings = await db
      .select({
        id: q.id,
        vehicle: q.vehicle,
        vehicles: q.vehicles,
        extras: q.extras,
        quotedAmount: q.quotedAmount,
        priceEstimate: q.priceEstimate,
        paymentStatus: q.paymentStatus,
        status: q.status,
      })
      .from(q)
      .where(
        and(
          sql`coalesce(${q.pickupAt}::timestamp, (${q.createdAt} at time zone 'Europe/Amsterdam')) >= ${bounds.start}::timestamp`,
          sql`coalesce(${q.pickupAt}::timestamp, (${q.createdAt} at time zone 'Europe/Amsterdam')) < ${bounds.end}::timestamp`,
          or(
            eq(q.paymentStatus, "PAID"),
            eq(q.paymentStatus, "PARTIAL"),
            eq(q.status, "paid"),
            sql`exists (
              select 1 from ${pay}
              where ${pay.requestId} = ${q.id}
                and ${pay.status} = 'paid'
                and ${pay.amountCents} > ${pay.refundedCents} + ${pay.chargedBackCents}
            )`,
          ),
        ),
      );

    const received = new Map<string, number>();
    if (bookings.length > 0) {
      const nets = await db
        .select({
          requestId: pay.requestId,
          cents: sql<number>`sum(${pay.amountCents} - ${pay.refundedCents} - ${pay.chargedBackCents})`.mapWith(Number),
        })
        .from(pay)
        .where(
          and(
            inArray(pay.requestId, bookings.map((row) => row.id)),
            eq(pay.status, "paid"),
          ),
        )
        .groupBy(pay.requestId);
      for (const row of nets) {
        if (row.requestId) received.set(row.requestId, row.cents);
      }
    }

    const fleetRefs = fleet.map((car) => ({ id: car.id, modelKey: car.modelKey }));
    const paidByCar = new Map<string, { count: number; eur: number }>();
    for (const booking of bookings) {
      const total = Number(bookingTotalEuros(booking) ?? 0);
      const eur = recognizedPaidEur({
        totalEur: total,
        receivedCents: received.get(booking.id) ?? 0,
        paymentStatus: booking.paymentStatus,
        status: booking.status,
      });
      if (eur <= 0) continue;
      const shares = allocateBookingRevenue(eur, booking, fleetRefs);
      for (const [vehicleId, share] of shares) {
        const current = paidByCar.get(vehicleId) ?? { count: 0, eur: 0 };
        paidByCar.set(vehicleId, { count: current.count + 1, eur: Math.round((current.eur + share) * 100) / 100 });
      }
    }

    const financeById = new Map(financials.map((row) => [row.vehicleId, row]));
    const savedById = new Map(saved.map((row) => [row.vehicleId, row]));
    const driversByCar = new Map<string, string[]>();
    for (const link of assignments) {
      const names = driversByCar.get(link.vehicleId) ?? [];
      if (!names.includes(link.driverName)) names.push(link.driverName);
      driversByCar.set(link.vehicleId, names);
    }

    const rows: MonthCostRow[] = fleet
      .filter((car) => !car.id.startsWith("catalog:"))
      .map((car) => {
      const fallbackStarting = viewFromRow(financeById.get(car.id) ?? null, car.id).metrics.fixedMonthlyOpex;
      const stored = savedById.get(car.id);
      const startingOverride = num(stored?.startingCost);
      const driverCost = num(stored?.driverCost);
      const paid = paidByCar.get(car.id) ?? { count: 0, eur: 0 };
      const balance = monthlyBalance({
        startingCostEur: startingOverride ?? fallbackStarting,
        driverCostEur: driverCost ?? 0,
        paidRevenueEur: paid.eur,
      });
      return {
        vehicleId: car.id,
        name: displayVehicleName(car.name),
        plate: car.licensePlate,
        startingOverride,
        fallbackStarting: Math.round(fallbackStarting * 100) / 100,
        driverCost,
        drivers: (driversByCar.get(car.id) ?? []).sort((a, b) => a.localeCompare(b, "nl")),
        paidCount: paid.count,
        paidEur: paid.eur,
        balanceEur: balance.balanceEur,
        status: balance.status,
      };
    });

    return { month, rows, loadError: false };
  } catch (error) {
    console.error("[vehicle-month] could not load", error);
    return { month, rows: [], loadError: true };
  }
}

/** Saved overrides for one month. A missing table must not hide the rest of the fleet. */
async function loadSavedMonth(month: string) {
  try {
    return await db.select().from(schema.vehicleMonthCosts).where(eq(schema.vehicleMonthCosts.month, month));
  } catch (error) {
    if (!missingRelation(error)) throw error;
    console.error("[vehicle-month] vehicle_month_costs is missing; showing fixed monthly costs until the table exists", error);
    return [];
  }
}

function missingRelation(error: unknown): boolean {
  const seen = new Set<unknown>();
  const queue = [error];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === "42P01") return true;
    if (record.cause) queue.push(record.cause);
  }
  return false;
}
