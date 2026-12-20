import "server-only";
import { and, asc, inArray, or, sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { driverPairByVehicle } from "@/lib/admin/driver-board";
import { heldKeys } from "@/lib/fleet/availability";
import { TRAILER_KEY } from "@/lib/pricing/extras";

/** The trailer's column on the day schedule (the admin is in English). */
const TRAILER_COLUMN_NAME = "Luggage trailer";
import type { RoutedBooking } from "@/lib/fleet/route";
import { blocksOf, overlaps, wallMinutes } from "@/lib/fleet/schedule";
import { ROUTED_SERVICES } from "@/lib/fleet/trip";
import { comingSoonKeys, unitIsAvailable } from "@/lib/fleet/catalog";
import { fleetModelKey, vehicleByKey } from "@/lib/fleet/vehicles";
import type { RequestStatus } from "@/lib/quotes/constants";

const { vehicles: v, quoteRequests: q } = schema;

/** One booking's stretch of a car's day, in minutes from midnight (clipped to the day). */
export type DayBlock = {
  id: string;
  reference: string;
  leg: "outward" | "return";
  status: Exclude<RequestStatus, "cancelled">;
  /** Minutes from midnight at which the trip starts and ends (the car stays held for the buffer after it) */
  start: number;
  tripEnd: number;
  end: number;
  clipsStart: boolean;
  clipsEnd: boolean;
  from: string | null;
  to: string | null;
  name: string;
  entity: string | null;
  passengers: number | null;
  luggage: number | null;
  /** airport_transfer, hourly, and the other service keys */
  service: string;
  /** Another confirmed booking holds this car at the same time (only old data can do this) */
  clash: boolean;
};

export type DayColumn = {
  /** The fleet key, or "unassigned" for confirmed bookings that have no particular car yet */
  key: string;
  name: string;
  /** available | unavailable | maintenance, or null for a car with no row in the fleet table */
  state: string | null;
  blocks: DayBlock[];
  /** "Driver → vehicle" when a driver is linked to this car on this day. */
  driverLabel: string | null;
};

/** A confirmed trip of the day that has a route to draw, with what Google needs to find it */
export type DayTrip = {
  id: string;
  reference: string;
  name: string;
  /** The car's column key (UNASSIGNED when it has none yet) */
  car: string;
  carName: string;
  /** Minutes from midnight at which it starts on this day */
  start: number;
  route: RoutedBooking;
};

export type DaySchedule = { date: string; columns: DayColumn[]; jobs: number; carsAvailable: number; carsTotal: number; trips: DayTrip[] };

export const UNASSIGNED = "unassigned";

/** Today in the Netherlands as "YYYY-MM-DD". */
export function amsterdamToday() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** Moves a "YYYY-MM-DD" by whole days. */
export function shiftDay(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Everything still on the books. A cancelled request is no longer a job for that day. */
const SHOWN = ["new", "contacted", "quoted", "confirmed", "paid", "completed"] as const;

/** The cars and every booking of one day, as the schedule draws them: a column per car, a block per booking. */
export async function daySchedule(date: string): Promise<DaySchedule> {
  await requireAdmin();
  const dayStart = wallMinutes(`${date}T00:00`)!;
  const dayEnd = dayStart + 24 * 60;
  // A trip and its drive home can run past midnight into the next day or two, so the two days before are read too, then clipped to this day
  const from = shiftDay(date, -2);

  const [cars, rows, pairs, soon] = await Promise.all([
    db.select({ id: v.id, name: v.name, status: v.status, plate: v.licensePlate, modelKey: v.modelKey, comingSoon: v.comingSoon }).from(v).orderBy(asc(v.name)),
    db
      .select({
        id: q.id,
        reference: q.reference,
        status: q.status,
        vehicle: q.vehicle,
        vehicles: q.vehicles,
        extras: q.extras,
        service: q.service,
        // Wall clock as stored. Reading the timestamp through the driver can shift it off this day.
        pickupAt: sql<string | null>`to_char(${q.pickupAt}, 'YYYY-MM-DD HH24:MI:SS')`,
        returnAt: sql<string | null>`to_char(${q.returnAt}, 'YYYY-MM-DD HH24:MI:SS')`,
        durationHours: q.durationHours,
        blockMinutes: q.blockMinutes,
        driveBackMinutes: q.driveBackMinutes,
        collection: q.collection,
        destination: q.destination,
        destinations: q.destinations,
        pickupPlaceId: q.pickupPlaceId,
        destinationPlaceId: q.destinationPlaceId,
        passengers: q.passengers,
        luggage: q.luggage,
        name: q.name,
        entity: q.entity,
      })
      .from(q)
      .where(
        and(
          inArray(q.status, [...SHOWN]),
          or(
            sql`${q.pickupAt} is not null and ${q.pickupAt}::date between ${from}::date and ${date}::date`,
            sql`${q.returnAt} is not null and ${q.returnAt}::date between ${from}::date and ${date}::date`,
          ),
        ),
      ),
    driverPairByVehicle(date),
    comingSoonKeys(),
  ]);

  // One column per car in the fleet table (a switched-off / coming-soon car stays, greyed), then any car a booking names that the table
  // does not have, then the bookings with no particular car
  const columns = new Map<string, DayColumn>();
  for (const car of cars) {
    // Bookings hold a model, not a unit: the units of one model (a duplicate too) share its column, available when any one is
    const key = fleetModelKey(car);
    const label = [vehicleByKey(key)?.name ?? car.name, car.plate].filter(Boolean).join(" · ");
    // Coming-soon models are not counted as available even when the unit toggle is on.
    const state = unitIsAvailable(car, soon) ? "available" : car.status === "available" ? "unavailable" : car.status;
    const have = columns.get(key);
    if (!have) columns.set(key, { key, name: label, state, blocks: [], driverLabel: pairs.get(car.id) ?? pairs.get(key) ?? null });
    else if (state === "available" && have.state !== "available") columns.set(key, { ...have, state });
  }
  const unassigned: DayColumn = { key: UNASSIGNED, name: "", state: null, blocks: [], driverLabel: null };

  let jobs = 0;
  const trips: DayTrip[] = [];
  for (const row of rows) {
    // A booking for several cars is drawn in each of their columns; its first car leads (the day map follows that one)
    const columnFor = (key: string, name: string) => {
      const column = columns.get(key) ?? { key, name, state: null, blocks: [], driverLabel: pairs.get(key) ?? null };
      columns.set(key, column);
      return column;
    };
    const keys = [...heldKeys(row)];
    // The cars decide where the booking is filed (a "let us choose" booking stays unassigned); the luggage trailer gets a
    // column of its own as well, so two bookings wanting it at once show as a clash there (26 Nov 2026)
    const carColumns = keys.filter((key) => key !== TRAILER_KEY).map((key) => columnFor(key, vehicleByKey(key)?.name ?? key));
    const column = carColumns[0] ?? unassigned;
    const held = [...(carColumns.length > 0 ? carColumns : [unassigned]), ...(keys.includes(TRAILER_KEY) ? [columnFor(TRAILER_KEY, TRAILER_COLUMN_NAME)] : [])];
    const status = row.status as (typeof SHOWN)[number];
    let onThisDay = false;
    let firstStart: number | null = null;
    let outwardToday = false;
    for (const block of blocksOf(row)) {
      if (!overlaps(block, { start: dayStart, end: dayEnd })) continue;
      onThisDay = true;
      firstStart = Math.min(firstStart ?? Infinity, Math.max(block.start, dayStart) - dayStart);
      const outward = block.leg === "outward";
      if (outward) outwardToday = true;
      // Confirmed and paid bookings hold the car through the turnaround. The others are shown, and nothing more.
      const heldUntil = status === "confirmed" || status === "paid" ? block.end : block.tripEnd;
      const drawn: DayBlock = {
        id: row.id,
        reference: row.reference,
        leg: block.leg,
        status,
        start: Math.max(block.start, dayStart) - dayStart,
        tripEnd: Math.min(block.tripEnd, dayEnd) - dayStart,
        end: Math.min(heldUntil, dayEnd) - dayStart,
        clipsStart: block.start < dayStart,
        clipsEnd: block.end > dayEnd,
        // The return journey runs the other way
        from: outward ? row.collection : (row.destination ?? row.collection),
        to: outward ? row.destination : row.destination ? row.collection : null,
        name: row.name,
        entity: row.entity,
        passengers: row.passengers,
        luggage: row.luggage,
        service: row.service,
        clash: false,
      };
      // Each column gets its own copy: a clash is marked per car
      for (const target of held) target.blocks.push({ ...drawn });
    }
    if (onThisDay) jobs++;
    // Confirmed and paid trips with somewhere to go are drawn on the day map
    if (onThisDay && (status === "confirmed" || status === "paid") && firstStart !== null && ROUTED_SERVICES.has(row.service) && row.collection && row.destination) {
      // A trip that is only on this day for its return journey runs the other way
      const back = !outwardToday;
      trips.push({
        id: row.id,
        reference: row.reference,
        name: row.name,
        car: column.key,
        carName: column.name,
        start: firstStart,
        route: back
          ? {
              service: row.service,
              collection: row.destination,
              destination: row.collection,
              destinations: [...(row.destinations ?? [])].reverse(),
              pickupAt: row.returnAt,
              pickupPlaceId: row.destinationPlaceId,
              destinationPlaceId: row.pickupPlaceId,
            }
          : {
              service: row.service,
              collection: row.collection,
              destination: row.destination,
              destinations: row.destinations,
              pickupAt: row.pickupAt,
              pickupPlaceId: row.pickupPlaceId,
              destinationPlaceId: row.destinationPlaceId,
            },
      });
    }
  }

  // Two confirmed/paid bookings in one car at the same time: only old data (from before the schedule) can do this. Mark both.
  for (const column of [...columns.values()]) {
    const held = column.blocks.filter((b) => b.status === "confirmed" || b.status === "paid");
    for (const a of held) {
      if (held.some((b) => b !== a && overlaps(a, b))) a.clash = true;
    }
  }

  const all = [...columns.values()].sort((a, b) => (a.state === null ? 1 : 0) - (b.state === null ? 1 : 0) || a.name.localeCompare(b.name));
  for (const column of all) column.blocks.sort((a, b) => a.start - b.start);
  unassigned.blocks.sort((a, b) => a.start - b.start);
  const carsAvailable = all.filter((c) => c.state === "available").length;
  return { date, columns: unassigned.blocks.length > 0 ? [...all, unassigned] : all, jobs, carsAvailable, carsTotal: cars.length, trips };
}
