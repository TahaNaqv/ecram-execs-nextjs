import "server-only";
import { and, eq, gt, gte, inArray, lte, ne, or } from "drizzle-orm";
import { bookingReceiptBreakdown, vehicleLine, type ReceiptBooking, type ReceiptCopy } from "@/lib/admin/financial-receipt";
import { db, schema } from "@/lib/db";
import type { QuoteRequest } from "@/lib/db/schema";
import { parseInstant } from "@/lib/drivers/time";
import { heldKeys } from "@/lib/fleet/held";
import { blocksOf, overlaps } from "@/lib/fleet/schedule";
import { fleetModelKey, fleetPicks } from "@/lib/fleet/vehicles";
import { getDictionary, type Dictionary } from "@/lib/i18n/get-dictionary";
import { TRAILER_KEY } from "@/lib/pricing/extras";
import { spanFromPrice } from "@/lib/pricing/route-span";
import { rideReceiptAssets } from "./assets";
import { renderRideReceipt, type RideReceiptData } from "./layout";
import {
  automaticPlate,
  BLANK,
  plannedEnd,
  plannedKm,
  receiptDate,
  receiptFilename,
  receiptMoney,
  receiptParty,
  receiptStatus,
  receiptTime,
  rideFigures,
  type TripFacts,
} from "./rules";

/**
 * The ride receipt of a stored booking: what the booking says, the automatic values for what it does not record, and the
 * team's corrections over those. Every "Download receipt" (the customer's link, the company portal, the admin) ends here,
 * after its own check of who is asking.
 */

/** The receipt is in English with the template's Dutch sub-labels, whatever language the booking was made in. */
const RECEIPT_LOCALE = "en" as const;

export function receiptCopy(dict: Dictionary): ReceiptCopy {
  return {
    hourly: dict.admin.requestDetail.durationValue,
    net: dict.admin.financials.receiptNet,
    vatLow: dict.booking.priceVat,
    vatHigh: dict.booking.priceVatHigh,
    words: {
      receiptRides: dict.booking.receiptRides,
      receiptKm: dict.booking.receiptKm,
      priceServiceFee: dict.booking.priceServiceFee,
      priceVat: dict.booking.priceVat,
      priceVatHigh: dict.booking.priceVatHigh,
      priceFeeVat: dict.booking.priceFeeVat,
    },
    extras: dict.addOns,
    stopLabel: dict.booking.stopLabel,
  };
}

export const receiptDictionary = () => getDictionary(RECEIPT_LOCALE);

/** The booking's charges added after booking that still stand, as the fare lines need them. */
export async function receiptCharges(requestId: string): Promise<NonNullable<ReceiptBooking["charges"]>> {
  return db
    .select({
      description: schema.bookingCharges.description,
      amountCents: schema.bookingCharges.amountCents,
      vatBasisPoints: schema.bookingCharges.vatBasisPoints,
      billing: schema.bookingCharges.billing,
    })
    .from(schema.bookingCharges)
    .where(and(eq(schema.bookingCharges.requestId, requestId), eq(schema.bookingCharges.status, "active")));
}

type TripRow = Pick<
  QuoteRequest,
  | "id"
  | "status"
  | "service"
  | "pickupAt"
  | "returnAt"
  | "durationHours"
  | "blockMinutes"
  | "driveBackMinutes"
  | "priceEstimate"
  | "destinationWaits"
  | "vehicle"
  | "vehicles"
  | "vehicleCount"
  | "extras"
>;

function tripFacts(row: Pick<TripRow, "service" | "pickupAt" | "returnAt" | "durationHours" | "blockMinutes" | "priceEstimate" | "destinationWaits">): TripFacts {
  const price = row.priceEstimate ?? null;
  const waits = (row.destinationWaits ?? []).reduce((sum, minutes) => sum + (Number.isFinite(minutes) && minutes > 0 ? minutes : 0), 0);
  return {
    service: row.service,
    pickupAt: row.pickupAt,
    durationHours: row.durationHours,
    blockMinutes: row.blockMinutes,
    // Google's figure when the price kept it, else the rate card's kilometres of an older booking
    distanceMeters: spanFromPrice(price)?.meters ?? null,
    driveSeconds: typeof price?.driveSeconds === "number" && price.driveSeconds > 0 ? price.driveSeconds : null,
    waitMinutes: waits,
    returnAt: row.returnAt,
    // The price keeps the route one way and a line per journey it charges (lib/pricing: "outward", "return")
    legs: price?.legs?.length ? (price.legs.some((leg) => leg.leg === "return") ? 2 : 1) : row.returnAt ? 2 : 1,
  };
}

/** The statuses in which a booking has a car (lib/fleet/schedule.ts): the ones that can be driving at the same time. */
const HOLDING = ["confirmed", "paid", "completed"] as const;

/**
 * Whether another booking that has a car holds one of the same models while this one runs. A driver's link to a car
 * (driver_assignments) names no booking, so when two such bookings overlap, the car linked at the pick-up may be the other
 * booking's and the plate is left for the team.
 */
async function modelContested(row: TripRow, models: string[]): Promise<boolean> {
  const mine = blocksOf(row);
  if (mine.length === 0) return false;
  const q = schema.quoteRequests;
  // Wall-clock text compares as time; two days either side covers the longest trip and its turnaround
  const day = (minutes: number) => new Date(minutes * 60_000).toISOString().slice(0, 19).replace("T", " ");
  const from = day(Math.min(...mine.map((block) => block.start)) - 2 * 24 * 60);
  const to = day(Math.max(...mine.map((block) => block.end)) + 2 * 24 * 60);
  const between = (column: typeof q.pickupAt | typeof q.returnAt) => and(gte(column, from), lte(column, to));
  const others = await db
    .select({
      id: q.id,
      status: q.status,
      service: q.service,
      pickupAt: q.pickupAt,
      returnAt: q.returnAt,
      durationHours: q.durationHours,
      blockMinutes: q.blockMinutes,
      driveBackMinutes: q.driveBackMinutes,
      vehicle: q.vehicle,
      vehicles: q.vehicles,
      extras: q.extras,
    })
    .from(q)
    .where(and(ne(q.id, row.id), inArray(q.status, [...HOLDING]), or(between(q.pickupAt), between(q.returnAt))));
  const wanted = new Set(models);
  return others.some((other) => [...heldKeys(other)].some((key) => wanted.has(key)) && blocksOf(other).some((theirs) => mine.some((block) => overlaps(block, theirs))));
}

/** The plate rule's inputs, read from the register and the driver board (lib/receipt/rules.ts says how they are used). */
async function plateFor(row: TripRow): Promise<string | null> {
  const models = [...heldKeys(row)].filter((key) => key !== TRAILER_KEY);
  if (models.length === 0) return null;
  const picks = fleetPicks(row.vehicles);
  const carCount = picks.length > 0 ? picks.reduce((n, pick) => n + pick.count, 0) : Math.max(1, row.vehicleCount ?? 1);
  const pickup = parseInstant(row.pickupAt);
  const v = schema.vehicles;
  const a = schema.driverAssignments;
  const units = await db.select({ id: v.id, modelKey: v.modelKey, plate: v.licensePlate, status: v.status, comingSoon: v.comingSoon }).from(v);
  const assigned = pickup ? await db.select({ vehicleId: a.vehicleId }).from(a).where(and(lte(a.startTime, pickup), gt(a.endTime, pickup))) : [];
  return automaticPlate({
    bookedModels: models,
    carCount,
    // The register has no "sold" status: a car taken out of use is "unavailable", one not delivered yet is "coming soon".
    // A car in maintenance is still the fleet's car (and may have driven this ride before it went in), so it counts.
    units: units.map((unit) => ({ id: unit.id, modelKey: fleetModelKey(unit), plate: unit.plate, inService: unit.status !== "unavailable" && !unit.comingSoon })),
    assignedAtPickup: assigned,
    contested: assigned.length > 0 && (await modelContested(row, models)),
  });
}

export type AutomaticRideValues = { pickupAt: string | null; endAt: string | null; returning: boolean; km: number | null; plate: string | null };

type TimesRow = Pick<TripRow, "service" | "pickupAt" | "returnAt" | "durationHours" | "blockMinutes" | "priceEstimate" | "destinationWaits">;

/** The planned start and end alone (no database): what the admin's form checks a correction against. */
export function automaticRideTimes(row: TimesRow): Pick<AutomaticRideValues, "pickupAt" | "endAt" | "returning"> {
  const trip = tripFacts(row);
  return { pickupAt: row.pickupAt, endAt: plannedEnd(trip), returning: Boolean(row.returnAt) };
}

/** What the receipt prints when the team has corrected nothing: also the placeholders of the admin's form. */
export async function automaticRideValues(row: TripRow): Promise<AutomaticRideValues> {
  const trip = tripFacts(row);
  return { pickupAt: row.pickupAt, endAt: plannedEnd(trip), returning: Boolean(row.returnAt), km: plannedKm(trip), plate: await plateFor(row) };
}

const short = (value: string, max = 320) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

function journeyOf(row: QuoteRequest): Pick<RideReceiptData, "pickup" | "via" | "destination"> {
  const text = (value: string | null | undefined) => short(value?.trim() ?? "");
  const stops = (row.destinations ?? []).map(text).filter(Boolean);
  let destination = text(row.destination);
  // Older bookings kept the drop-off as the last stop
  if (!destination && row.service !== "hourly" && stops.length > 0) destination = stops.pop() ?? "";
  if (destination && stops[stops.length - 1] === destination) stops.pop();
  if (!destination && row.service === "hourly" && row.durationHours) destination = `As directed (${row.durationHours} ${row.durationHours === 1 ? "hour" : "hours"})`;
  if (!destination && row.service === "bespoke") destination = text(row.itinerary);
  return { pickup: text(row.collection) || BLANK, via: stops, destination: destination || BLANK };
}

/** `paid`: the lines and the total are one payment's, so the total row reads "Amount Paid". */
export type ReceiptFare = { lines: { label: string; value: string }[]; total: string; paid?: boolean };

/** The data of a booking's ride receipt. `fare` replaces the booking's own fare lines (a receipt for one payment). */
export async function rideReceiptData(row: QuoteRequest, fare?: ReceiptFare): Promise<RideReceiptData> {
  const auto = await automaticRideValues(row);
  const figures = rideFigures(auto, { plate: row.receiptPlate, startAt: row.receiptStartAt, endAt: row.receiptEndAt, km: row.receiptDistanceKm });
  let shownFare = fare;
  if (!shownFare) {
    const breakdown = bookingReceiptBreakdown({ ...row, charges: await receiptCharges(row.id) }, receiptCopy(await receiptDictionary()));
    shownFare = { lines: breakdown.lines, total: breakdown.totalLabel };
  }
  return {
    reference: row.reference,
    status: receiptStatus(row.status),
    ...figures,
    client: {
      name: row.name?.trim() || BLANK,
      email: row.email?.trim() || BLANK,
      phone: row.phone?.trim() || BLANK,
      passengers: receiptParty(row.passengers, row.luggage, row.handLuggage),
    },
    ...journeyOf(row),
    returnPickup: row.returnAt ? `${receiptDate(row.returnAt)} ${receiptTime(row.returnAt)}` : undefined,
    vehicle: vehicleLine(row) ?? BLANK,
    lines: shownFare.lines.map((line) => ({ label: line.label, value: receiptMoney(line.value) })),
    total: receiptMoney(shownFare.total),
    paidTotal: shownFare.paid === true,
  };
}

/** The booking's ride receipt as PDF bytes. */
export async function rideReceiptPdf(row: QuoteRequest, fare?: ReceiptFare): Promise<Uint8Array> {
  return renderRideReceipt(await rideReceiptData(row, fare), await rideReceiptAssets());
}

const HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

/** The PDF as a download (or shown in the browser's viewer with `inline`), never cached. */
export async function rideReceiptResponse(row: QuoteRequest, opts: { inline?: boolean; fare?: ReceiptFare } = {}): Promise<Response> {
  const bytes = await rideReceiptPdf(row, opts.fare);
  return new Response(Buffer.from(bytes), {
    headers: {
      ...HEADERS,
      "Content-Type": "application/pdf",
      "Content-Disposition": `${opts.inline ? "inline" : "attachment"}; filename="${receiptFilename(row.reference)}"`,
      "Content-Length": String(bytes.byteLength),
    },
  });
}

/** The whole row of a booking by id, for a route that has already checked who is asking. */
export async function receiptBooking(id: string): Promise<QuoteRequest | null> {
  const [row] = await db.select().from(schema.quoteRequests).where(eq(schema.quoteRequests.id, id)).limit(1);
  return row ?? null;
}
