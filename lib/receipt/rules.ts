/**
 * The ride receipt's (ritbewijs) formats and the rules that fill what a booking does not record (the client's template of
 * 24 Dec 2026; the rules decided 30 Dec 2026). A booking stores a car MODEL and a planned trip, not the car that drove or
 * the drive itself, so the licence plate, the end time and the distance are worked out here and the team can correct each
 * one on the booking. Kept free of imports so the rules can be tested on their own.
 *
 * Pick-ups are Dutch wall-clock text ("2026-12-27 10:21:00" from the database, "2026-12-27T10:21" from a form): dates and
 * times are read straight from that text, never through a time zone.
 */

export const BLANK = "—";

const WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;

/** Minutes since 1970 of a wall-clock text, or null when it is not one. */
export function wallMinutes(value: string | null | undefined): number | null {
  const m = value ? WALL.exec(value.trim()) : null;
  if (!m) return null;
  const minutes = Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60_000);
  return Number.isFinite(minutes) ? minutes : null;
}

/** "YYYY-MM-DDTHH:mm" of minutes since 1970 (the inverse of wallMinutes). */
export function wallText(minutes: number): string {
  return new Date(minutes * 60_000).toISOString().slice(0, 16);
}

/** "27-12-2026" of a wall-clock text. */
export function receiptDate(value: string | null | undefined): string {
  const m = value ? WALL.exec(value.trim()) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : BLANK;
}

/** "10:21" of a wall-clock text. */
export function receiptTime(value: string | null | undefined): string {
  const m = value ? WALL.exec(value.trim()) : null;
  return m ? `${m[4]}:${m[5]}` : BLANK;
}

/** "57,3 km": one decimal, a comma. */
export function receiptKm(km: number | null | undefined): string {
  if (km == null || !Number.isFinite(km) || km < 0) return BLANK;
  const tenths = Math.round(km * 10);
  return `${Math.floor(tenths / 10)},${tenths % 10} km`;
}

/** The site's amounts ("€ 2.026,91", "From € 900,00") as the receipt prints them: "EUR 2.026,91". */
export function receiptMoney(text: string): string {
  return text.replace(/€[\s\u00a0\u202f]*/g, "EUR ").replace(/[\u00a0\u202f]/g, " ").trim();
}

/** Euro cents as "EUR 2.026,91" (Dutch grouping, as on the invoices). */
export function receiptCents(cents: number): string {
  const value = Math.round(Number.isFinite(cents) ? cents : 0);
  const abs = Math.abs(value);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${value < 0 ? "-" : ""}EUR ${whole},${String(abs % 100).padStart(2, "0")}`;
}

const STATUS: Record<string, string> = {
  new: "BEING REVIEWED",
  contacted: "IN DISCUSSION",
  quoted: "AWAITING CONFIRMATION",
  confirmed: "CONFIRMED",
  paid: "PAID",
  completed: "COMPLETED",
  cancelled: "CANCELLED",
};

/** Whether a booking has a ride receipt for its customer: once the team has accepted it (confirmed, paid or completed). */
export function receiptIssued(status: string | null | undefined): boolean {
  return status === "confirmed" || status === "paid" || status === "completed";
}

/** The booking's status in plain English capitals, for the line under the title. */
export function receiptStatus(status: string | null | undefined): string {
  const key = (status ?? "").trim().toLowerCase();
  return STATUS[key] ?? (key ? key.replace(/_/g, " ").toUpperCase() : BLANK);
}

/** "2 guests | 1 bag (1 large, 0 small)". */
export function receiptParty(passengers: number | null | undefined, large: number | null | undefined, small: number | null | undefined): string {
  if (passengers == null && large == null && small == null) return BLANK;
  const count = (n: number | null | undefined) => (n != null && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  const parts: string[] = [];
  if (passengers != null) {
    const pax = Math.max(1, count(passengers));
    parts.push(`${pax} ${pax === 1 ? "guest" : "guests"}`);
  }
  if (large != null || small != null) {
    const l = count(large);
    const s = count(small);
    parts.push(`${l + s} ${l + s === 1 ? "bag" : "bags"} (${l} large, ${s} small)`);
  }
  return parts.join(" | ");
}

/* ── What the booking does not record ─────────────────────────────────────────────────────────────────────────── */

export type TripFacts = {
  service: string;
  /** Wall-clock pick-up */
  pickupAt: string | null;
  /** Hours of an hourly booking */
  durationHours: number | null;
  /** Minutes the car is held for the trip: the routed drive, the service's allowance and the waits (lib/fleet/trip.ts) */
  blockMinutes: number | null;
  /** The planned route kept on the price */
  distanceMeters: number | null;
  driveSeconds: number | null;
  /** Minutes the chauffeur waits at the stops on the way */
  waitMinutes?: number | null;
  /** Wall-clock pick-up of the return journey, when the booking has one */
  returnAt?: string | null;
  /** How many journeys the price covers: 2 when it has a return leg. The route kept on the price is ONE way. */
  legs?: number | null;
};

const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * How long the planned trip lasts, in minutes, or null when the booking does not say:
 * 1. the booking's own trip length (block_minutes: set from the route when it was booked or approved, or by the team);
 * 2. the hours of an hourly booking;
 * 3. the planned drive kept on the price plus the waits at the stops, to the next whole minute.
 * A service's default length (90 or 120 minutes on the schedule) is a planning guess and is never printed.
 */
export function plannedTripMinutes(trip: TripFacts): number | null {
  if (positive(trip.blockMinutes)) return Math.round(trip.blockMinutes);
  if (trip.service === "hourly" && positive(trip.durationHours)) return Math.round(trip.durationHours * 60);
  if (trip.service !== "hourly" && positive(trip.driveSeconds)) return Math.ceil(trip.driveSeconds / 60) + (positive(trip.waitMinutes) ? Math.round(trip.waitMinutes) : 0);
  return null;
}

/**
 * The planned end of the ride as wall-clock text: the pick-up plus the planned trip length. A booking with a return journey
 * ends when the return journey does (its pick-up plus the same length: the return runs the route back). Null when unknown.
 */
export function plannedEnd(trip: TripFacts): string | null {
  const back = wallMinutes(trip.returnAt);
  const start = back ?? wallMinutes(trip.pickupAt);
  const length = plannedTripMinutes(trip);
  return start === null || length === null ? null : wallText(start + length);
}

/**
 * The planned route's distance in km to one decimal, or null: the route kept on the price. An hourly booking has no route
 * ("as directed"), so it has no distance until the team enters one.
 */
export function plannedKm(trip: TripFacts): number | null {
  if (trip.service === "hourly" || !positive(trip.distanceMeters)) return null;
  // The price keeps the route one way and charges every journey: the receipt's distance is all of them together
  const legs = positive(trip.legs) ? Math.floor(trip.legs) : wallMinutes(trip.returnAt) !== null ? 2 : 1;
  return Math.round((trip.distanceMeters * Math.max(1, legs)) / 100) / 10;
}

/** `inService` false: a car that is not in the fleet's working stock (set unavailable, or not delivered yet). */
export type FleetUnit = { id: string; modelKey: string; plate: string | null; inService?: boolean };
export type AssignedUnit = { vehicleId: string };

const cleanPlate = (plate: string | null | undefined) => (plate ?? "").trim().toUpperCase();

/**
 * The licence plate of the car that does the job, or null when it cannot be told:
 * 1. the cars a driver is linked to at the pick-up (driver_assignments covering that moment) whose model is one the booking
 *    holds: their plates, when there are no more of them than the booking has cars. A driver's link to a car names no
 *    booking, so this rule is skipped (`contested`) when another confirmed booking holding one of the same models overlaps
 *    this one: the linked car may be doing that job;
 * 2. else, for a booking of one car: the plate of the booked model's only car in service with a plate on record;
 * 3. else nothing (several cars of the model, no plate on record, or no particular car chosen).
 *
 * `bookedModels` are the fleet model keys the booking holds, `carCount` how many cars it is for; `units` is the register
 * with each car's model key already worked out (fleetModelKey).
 */
export function automaticPlate(input: {
  bookedModels: string[];
  carCount: number;
  units: FleetUnit[];
  assignedAtPickup: AssignedUnit[];
  contested?: boolean;
}): string | null {
  const models = new Set(input.bookedModels.filter(Boolean));
  if (models.size === 0) return null;
  const cars = Math.max(1, Math.floor(input.carCount) || 1);
  const byId = new Map(input.units.map((unit) => [unit.id, unit]));

  const assigned = new Set<string>();
  for (const link of input.contested ? [] : input.assignedAtPickup) {
    const unit = byId.get(link.vehicleId);
    const plate = cleanPlate(unit?.plate);
    if (unit && plate && models.has(unit.modelKey)) assigned.add(plate);
  }
  if (assigned.size > 0 && assigned.size <= cars) return [...assigned].sort().join(", ");

  if (cars === 1 && models.size === 1) {
    const plates = new Set(input.units.filter((unit) => unit.inService !== false && models.has(unit.modelKey)).map((unit) => cleanPlate(unit.plate)).filter(Boolean));
    if (plates.size === 1) return [...plates][0];
  }
  return null;
}

/** The team's corrections kept on the booking (quote_requests.receipt_*). Null: the automatic value is used. */
export type ReceiptCorrections = {
  plate: string | null;
  /** Wall-clock text */
  startAt: string | null;
  endAt: string | null;
  km: number | string | null;
};

export type RideFigures = { date: string; start: string; end: string; distance: string; plate: string };

export type AutomaticTimes = { pickupAt: string | null; endAt: string | null; returning?: boolean };

/**
 * The ride's start and end as wall-clock text: the team's corrections over the automatic ones. A corrected start with no
 * corrected end moves the end with it (the corrected start plus the planned length); the end of a return journey is not
 * moved, as it hangs on the return's own pick-up.
 */
export function rideTimes(auto: AutomaticTimes, fixed: Pick<ReceiptCorrections, "startAt" | "endAt">): { start: string | null; end: string | null } {
  const fixedStart = wallMinutes(fixed.startAt);
  const start = fixedStart !== null ? fixed.startAt : auto.pickupAt;
  if (wallMinutes(fixed.endAt) !== null) return { start, end: fixed.endAt };
  const planStart = wallMinutes(auto.pickupAt);
  const planEnd = wallMinutes(auto.endAt);
  if (fixedStart !== null && !auto.returning && planStart !== null && planEnd !== null) return { start, end: wallText(fixedStart + (planEnd - planStart)) };
  return { start, end: auto.endAt };
}

/** What the receipt prints for the date, the times, the distance and the plate: the team's correction when set, else automatic. */
export function rideFigures(auto: AutomaticTimes & { km: number | null; plate: string | null }, fixed: ReceiptCorrections): RideFigures {
  const { start, end } = rideTimes(auto, fixed);
  // An end on another day than the start (a return journey, a ride past midnight) is printed with its day
  const otherDay = wallMinutes(start) !== null && wallMinutes(end) !== null && receiptDate(start) !== receiptDate(end);
  const typedKm = fixed.km === null || fixed.km === "" ? null : Number(fixed.km);
  const km = typedKm !== null && Number.isFinite(typedKm) && typedKm >= 0 ? typedKm : auto.km;
  const plate = cleanPlate(fixed.plate) || cleanPlate(auto.plate);
  return {
    date: receiptDate(start),
    start: receiptTime(start),
    end: otherDay ? `${receiptDate(end)} ${receiptTime(end)}` : receiptTime(end),
    distance: receiptKm(km),
    plate: plate || BLANK,
  };
}

/** The file's name: ride-receipt-EE-QNV7HN.pdf. */
export function receiptFilename(reference: string): string {
  return `ride-receipt-${reference.replace(/[^A-Za-z0-9-]/g, "") || "booking"}.pdf`;
}
