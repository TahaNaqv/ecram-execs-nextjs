import { heldKeys } from "@/lib/fleet/held";
import { normalizeVehicleKey } from "@/lib/fleet/vehicles";
import { TRAILER_KEY } from "@/lib/pricing/extras";
import { amsterdamToday } from "@/lib/drivers/time";

/**
 * Monthly result for one car.
 *
 *   balance = paid revenue − starting cost − driver cost
 *
 * Starting cost and driver cost are positive amounts to cover. The screen shows
 * the starting cost as a negative opening balance (−€ 5.000,00). Paid bookings
 * in the month reduce that burden. Below zero is still to cover, zero is
 * break-even, above zero is profit.
 *
 * A paid booking that names a model is shared evenly across the registered cars
 * of that model. A booking that names a specific car id stays on that car.
 * The luggage trailer is not a car in this split.
 */

export type MonthBalanceStatus = "cost" | "even" | "profit";

export type FleetCarRef = { id: string; modelKey: string | null };

const round2 = (value: number) => Math.round(value * 100) / 100;

export function currentMonthKey(now = new Date()): string {
  return amsterdamToday(now).slice(0, 7);
}

/** `YYYY-MM` → the first day and the exclusive next month, as calendar dates. */
export function monthBounds(key: string): { month: string; start: string; end: string } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) return null;
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  const start = `${key}-01`;
  const end = month === 12 ? `${year + 1}-01-01` : `${key.slice(0, 5)}${String(month + 1).padStart(2, "0")}-01`;
  return { month: start, start, end };
}

export function shiftMonth(key: string, delta: number): string {
  const bounds = monthBounds(key) ?? monthBounds(currentMonthKey());
  const [year, month] = (bounds?.month ?? `${currentMonthKey()}-01`).split("-").map(Number);
  const cursor = new Date(Date.UTC(year, month - 1 + delta, 1));
  const y = cursor.getUTCFullYear();
  const m = String(cursor.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * Euro typed by an admin. Empty is null.
 * Accepts a plain amount (`5000`, `8900.50`) and Dutch `nl-NL` (`8.900`, `8.778`, `8.900,00`).
 * A dot that groups thousands is not a decimal point. Rejects negatives and amounts over 10 million.
 */
export function parseEuroInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/€/g, "").replace(/[\s\u00a0\u202f]/g, "");
  if (!trimmed || !/^[\d.,]+$/.test(trimmed)) return null;

  let normalized: string;
  if (trimmed.includes(",")) {
    const parts = trimmed.split(",");
    if (parts.length !== 2) return null;
    const [whole, frac] = parts;
    if (frac.length > 2) return null;
    if (whole.includes(".") && !/^\d{1,3}(\.\d{3})*$/.test(whole)) return null;
    const digits = whole.replace(/\./g, "");
    if (!/^\d+$/.test(digits)) return null;
    normalized = frac.length ? `${digits}.${frac}` : digits;
  } else if (/^\d{1,3}(\.\d{3})+$/.test(trimmed)) {
    normalized = trimmed.replace(/\./g, "");
  } else if (/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    normalized = trimmed;
  } else {
    return null;
  }

  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 10_000_000) return null;
  return round2(value);
}

export function monthlyBalance(input: { startingCostEur: number; driverCostEur: number; paidRevenueEur: number }): {
  balanceEur: number;
  status: MonthBalanceStatus;
} {
  const starting = round2(Math.max(0, input.startingCostEur));
  const driver = round2(Math.max(0, input.driverCostEur));
  const paid = round2(Math.max(0, input.paidRevenueEur));
  const balanceEur = round2(paid - starting - driver);
  const status: MonthBalanceStatus = balanceEur < 0 ? "cost" : balanceEur > 0 ? "profit" : "even";
  return { balanceEur, status };
}

function carMatchesKey(car: FleetCarRef, key: string): boolean {
  if (car.id === key || car.modelKey === key) return true;
  const wanted = normalizeVehicleKey(key);
  if (!wanted) return false;
  return normalizeVehicleKey(car.modelKey) === wanted || normalizeVehicleKey(car.id) === wanted || car.modelKey === wanted;
}

/**
 * Split one booking's recognised revenue across the cars it holds.
 * Each held model (or car id) gets an equal share, then that share is split
 * across the physical cars registered for it.
 */
export function allocateBookingRevenue(totalEur: number, booking: { vehicle: string | null; vehicles?: unknown; extras?: unknown }, fleet: readonly FleetCarRef[]): Map<string, number> {
  const out = new Map<string, number>();
  const amount = round2(totalEur);
  if (amount <= 0) return out;
  const groups: FleetCarRef[][] = [];
  for (const key of heldKeys(booking)) {
    if (key === TRAILER_KEY) continue;
    const cars = fleet.filter((car) => carMatchesKey(car, key));
    if (cars.length > 0) groups.push(cars);
  }
  if (groups.length === 0) return out;
  const perKey = amount / groups.length;
  for (const group of groups) {
    const each = perKey / group.length;
    for (const car of group) out.set(car.id, round2((out.get(car.id) ?? 0) + each));
  }
  return out;
}

/**
 * Euros that count against the month. A booking marked paid contributes its total
 * (invoice and card payments are not always both stored). Anything else contributes
 * only the net card receipts, and never more than the booking total.
 */
export function recognizedPaidEur(input: { totalEur: number; receivedCents: number; paymentStatus: string | null; status: string }): number {
  const total = round2(Math.max(0, input.totalEur));
  const received = round2(Math.max(0, input.receivedCents) / 100);
  if (input.paymentStatus === "PAID" || input.status === "paid") return total > 0 ? total : received;
  if (received <= 0) return 0;
  return total > 0 ? Math.min(received, total) : received;
}
