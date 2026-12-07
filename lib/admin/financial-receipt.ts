import { buildReceiptPdf } from "@/app/[locale]/_components/booking/receipt-pdf";
import { formatPickup, formatTimestamp } from "@/lib/admin/format";
import { asPrice, grossEuros, vatOf } from "@/lib/admin/financials-vat";
import type { Locale } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import { extraName, type ExtraNames } from "@/lib/pricing/extras";
import { receiptLineItems, type ReceiptWords } from "@/lib/pricing/receipt-lines";
import { centsOf, formatCents, formatCurrency, type Price } from "@/lib/pricing/rates";
import { vatSplit } from "@/lib/payments/charges";
import { vehicleByKey } from "@/lib/fleet/vehicles";

export type ReceiptBooking = {
  reference: string;
  name: string;
  email: string;
  phone: string;
  collection: string | null;
  destination: string | null;
  destinations: string[] | null;
  pickupAt: string | null;
  createdAt: Date;
  vehicle: string | null;
  vehicles: { key: string; count: number }[] | null;
  quotedAmount: string | null;
  priceEstimate: unknown;
  service: string;
  durationHours: number | null;
  entity: string | null;
  itinerary: string | null;
  passengers?: number | null;
  luggage?: number | null;
  handLuggage?: number | null;
  charges?: { description: string; amountCents: number; vatBasisPoints: number; billing?: string }[];
};

export type ReceiptCopy = {
  status: string;
  service: string;
  hourly: string;
  net: string;
  vatLow: string;
  vatHigh: string;
  words: ReceiptWords;
  extras: ExtraNames;
  /** "Stop {number}" — intermediate stops are numbered in travelling order. */
  stopLabel: string;
  bookingWords?: {
    guestOne: string;
    guestMany: string;
    bagOne: string;
    bagMany: string;
    bagSplit: string;
  };
};

function routeOf(row: ReceiptBooking, hourly: string, stopLabel: string): { pickup?: string; stops: string[]; dropoff?: string; route: string } {
  if (row.service === "bespoke") {
    const route = [row.entity, row.itinerary].map((part) => part?.trim()).filter(Boolean).join(" · ");
    return { stops: [], route: route || row.service };
  }
  const places = [row.collection, ...(row.destinations ?? [])].map((part) => part?.trim()).filter((part): part is string => Boolean(part));
  const dropoff = row.destination?.trim();
  if (dropoff && dropoff !== places[places.length - 1]) places.push(dropoff);
  if (places.length === 0 && row.durationHours) return { stops: [], route: interpolate(hourly, { hours: row.durationHours }) };
  const stops = places.slice(1, -1).map((place, index) => `${interpolate(stopLabel, { number: index + 1 })}: ${place}`);
  return {
    pickup: places[0],
    stops,
    dropoff: places.length > 1 ? places[places.length - 1] : undefined,
    route: [places[0], ...stops, places.length > 1 ? places[places.length - 1] : undefined].filter(Boolean).join(" - "),
  };
}

function vehicleLine(row: ReceiptBooking): string | undefined {
  const picked = (row.vehicles ?? [])
    .map((car) => {
      const name = vehicleByKey(car.key)?.name;
      if (!name) return null;
      return car.count > 1 ? `${car.count} x ${name}` : name;
    })
    .filter((name): name is string => Boolean(name));
  if (picked.length > 0) return picked.join(", ");
  return vehicleByKey(row.vehicle)?.name;
}

function rateCardLines(price: Price, gross: number, words: ReceiptWords, names: ExtraNames): { label: string; value: string }[] | null {
  const snap = (centsOf(price.total) ?? 0) / 100;
  if (Math.abs(snap - gross) >= 0.02) return null;
  try {
    const items = receiptLineItems(price, words, (price.extras ?? []).map((line) => extraName(names, line)));
    if (!items) return null;
    return items.map((item) => ({
      label: item.section ? `${item.section} — ${item.label}${item.detail ? ` (${item.detail})` : ""}` : item.label,
      value: item.onRequest
        ? (names.closeProtectionOnRequest ?? "On Request")
        : item.fromRate
          ? `${names.closeProtectionFromPrefix ?? "From"} ${formatCents(item.cents, "nl")}`
          : item.vatCents != null
            ? `${formatCents(item.cents, "nl")} (+ 21% VAT: ${formatCents(item.vatCents, "nl")})`
            : formatCents(item.cents, "nl"),
    }));
  } catch {
    return null;
  }
}

function partyText(row: ReceiptBooking, b?: ReceiptCopy["bookingWords"]): string | undefined {
  if (!row.passengers && row.luggage == null && row.handLuggage == null) return undefined;
  const pax = row.passengers ?? 1;
  const large = row.luggage ?? 0;
  const small = row.handLuggage ?? 0;
  const total = large + small;
  if (!b) {
    return `${pax} ${pax === 1 ? "guest" : "passengers"}${total > 0 ? ` · ${total} bags` : ""}`;
  }
  const guests = pax === 1 ? b.guestOne : interpolate(b.guestMany, { count: pax });
  const allBags = total === 1 ? b.bagOne : interpolate(b.bagMany, { count: total });
  return `${guests} · ${allBags} ${interpolate(b.bagSplit, { large, small })}`;
}

/** The same one-page confirmation the booking flow downloads, filled from the stored booking. */
export function buildBookingReceipt(row: ReceiptBooking, copy: ReceiptCopy, locale: Locale): Uint8Array {
  const gross = grossEuros({ quotedAmount: row.quotedAmount, priceEstimate: asTotal(row.priceEstimate) });
  const charges = (row.charges ?? []).filter((c) => c.amountCents > 0);
  const balanceChargeEuros = charges
    .filter((c) => c.billing !== "separate")
    .reduce((sum, c) => sum + c.amountCents / 100, 0);
  const separateChargeEuros = charges
    .filter((c) => c.billing === "separate")
    .reduce((sum, c) => sum + c.amountCents / 100, 0);
  const baseGross = Math.max(0, Math.round((gross - balanceChargeEuros) * 100) / 100);
  const totalWithSeparate = Math.round((gross + separateChargeEuros) * 100) / 100;

  const price = asPrice(row.priceEstimate);
  const journey = routeOf(row, copy.hourly, copy.stopLabel);
  const card = price ? rateCardLines(price, baseGross, copy.words, copy.extras) : null;
  const vat = vatOf(baseGross, row.priceEstimate);
  const baseLines =
    card ??
    [
      { label: copy.net, value: formatCurrency(Math.round((baseGross - vat.low - vat.high) * 100) / 100) },
      { label: copy.vatLow, value: formatCurrency(vat.low) },
      ...(vat.high ? [{ label: copy.vatHigh, value: formatCurrency(vat.high) }] : []),
    ];
  const chargeLines = charges.flatMap((charge) => {
    const { netCents, vatCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
    const pct = Math.round(charge.vatBasisPoints / 100);
    return [
      { label: `${charge.description} (excl. VAT)`, value: formatCents(netCents, "nl") },
      { label: `${charge.description} (${pct}% VAT)`, value: formatCents(vatCents, "nl") },
    ];
  });
  const lines = [...baseLines, ...chargeLines];

  return buildReceiptPdf({
    reference: row.reference,
    status: copy.status,
    clientName: row.name,
    clientEmail: row.email,
    clientPhone: row.phone,
    route: journey.route || copy.service,
    when: row.pickupAt ? formatPickup(row.pickupAt, locale) : formatTimestamp(row.createdAt, locale),
    pickup: journey.pickup,
    stops: journey.stops,
    dropoff: journey.dropoff,
    vehicle: vehicleLine(row),
    passengers: partyText(row, copy.bookingWords),
    lines,
    total: price?.onRequest
      ? `${formatCurrency(totalWithSeparate)} (${copy.extras.closeProtectionOnRequest ?? "On Request"})`
      : price && !price.exact
        ? `${copy.extras.closeProtectionFromPrefix ?? "From"} ${formatCurrency(totalWithSeparate)}`
        : formatCurrency(totalWithSeparate),
  });
}

function asTotal(value: unknown): { total?: unknown } | null {
  if (!value || typeof value !== "object" || !("total" in value)) return null;
  return { total: (value as { total?: unknown }).total };
}
