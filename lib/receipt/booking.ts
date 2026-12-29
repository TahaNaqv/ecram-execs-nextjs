import "server-only";
import { and, eq, gt, lte } from "drizzle-orm";
import { bookingReceiptBreakdown, vehicleLine, type ReceiptBooking, type ReceiptCopy } from "@/lib/admin/financial-receipt";
import { db, schema } from "@/lib/db";
import type { QuoteRequest } from "@/lib/db/schema";
import { parseInstant } from "@/lib/drivers/time";
import { heldKeys } from "@/lib/fleet/held";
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
  "service" | "pickupAt" | "durationHours" | "blockMinutes" | "priceEstimate" | "destinationWaits" | "vehicle" | "vehicles" | "vehicleCount" | "extras"
>;

function tripFacts(row: TripRow): TripFacts {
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
  };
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
  const units = await db.select({ id: v.id, modelKey: v.modelKey, plate: v.licensePlate }).from(v);
  const assigned = pickup ? await db.select({ vehicleId: a.vehicleId }).from(a).where(and(lte(a.startTime, pickup), gt(a.endTime, pickup))) : [];
  return automaticPlate({
    bookedModels: models,
    carCount,
    units: units.map((unit) => ({ id: unit.id, modelKey: fleetModelKey(unit), plate: unit.plate })),
    assignedAtPickup: assigned,
  });
}

export type AutomaticRideValues = { pickupAt: string | null; endAt: string | null; km: number | null; plate: string | null };

/** What the receipt prints when the team has corrected nothing: also the placeholders of the admin's form. */
export async function automaticRideValues(row: TripRow): Promise<AutomaticRideValues> {
  const trip = tripFacts(row);
  return { pickupAt: row.pickupAt, endAt: plannedEnd(trip), km: plannedKm(trip), plate: await plateFor(row) };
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

export type ReceiptFare = { lines: { label: string; value: string }[]; total: string; totalLabel?: string };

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
    totalLabel: shownFare.totalLabel,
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
