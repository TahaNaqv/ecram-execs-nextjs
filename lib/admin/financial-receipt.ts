import { buildReceiptPdf } from "@/app/[locale]/_components/booking/receipt-pdf";
import { formatPickup, formatTimestamp } from "@/lib/admin/format";
import { asPrice, grossEuros, vatOf } from "@/lib/admin/financials-vat";
import type { Locale } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import { isCloseProtectionExtraLine } from "@/lib/pricing/close-protection";
import { extraName, type ExtraNames } from "@/lib/pricing/extras";
import { formatReceiptLineLabel, receiptLineItems, type ReceiptWords } from "@/lib/pricing/receipt-lines";
import { centsOf, formatCents, formatCurrency, type Price } from "@/lib/pricing/rates";
import { vatSplit } from "@/lib/payments/charges";
import { feeWithVatCents, serviceFeeCents } from "@/lib/payments/schedule";
import { vehicleByKey } from "@/lib/fleet/vehicles";

export type ReceiptPayment = {
  amountCents: number;
  refundedCents?: number;
  chargedBackCents?: number;
  purpose: "upfront" | "balance" | "pay";
  status: string;
  paymentPlan?: string | null;
  /**
   * The booking agreed to the earlier way (before 30 Dec 2026): its payment at booking was the €12.50 service fee alone.
   * Otherwise a payment at booking is the full amount.
   */
  feeFirst?: boolean;
};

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
      label: formatReceiptLineLabel(item),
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

export function bookingReceiptBreakdown(
  row: ReceiptBooking,
  copy: ReceiptCopy,
): { lines: { label: string; value: string }[]; totalCents: number; totalLabel: string } {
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
  const card = price ? rateCardLines(price, baseGross, copy.words, copy.extras) : null;
  const vat = vatOf(baseGross, row.priceEstimate);
  const priceCpVatCents = (price?.extras ?? [])
    .filter((line) => isCloseProtectionExtraLine(line))
    .reduce((sum, line) => sum + (centsOf(line.vat) ?? 0), 0);
  const chargeHighVatCents = charges.reduce((sum, charge) => {
    if (Math.round(charge.vatBasisPoints / 100) !== 21) return sum;
    return sum + vatSplit(charge.amountCents, charge.vatBasisPoints).vatCents;
  }, 0);
  // Close protection stored on the price is already inside the 21% line. A separate charge
  // replaces that VAT, so the charge's 21% is added without counting the price line twice.
  const highAdjustCents = chargeHighVatCents - (charges.length > 0 ? priceCpVatCents : 0);
  const highLabels = new Set([copy.vatHigh, copy.words.priceVatHigh, copy.words.priceFeeVat]);
  const cardItems = price && card ? receiptLineItems(price, copy.words, (price.extras ?? []).map((line) => extraName(copy.extras, line))) : null;
  const cardHighCents = cardItems?.find((item) => highLabels.has(item.label))?.cents ?? null;
  const fallbackHighCents = Math.round(vat.high * 100);
  const highCents = Math.max(0, (cardHighCents ?? fallbackHighCents) + highAdjustCents);
  const baseLines =
    card ??
    [
      { label: copy.net, value: formatCurrency(Math.round((baseGross - vat.low - vat.high) * 100) / 100) },
      { label: copy.vatLow, value: formatCurrency(vat.low) },
      ...(highCents > 0 ? [{ label: copy.vatHigh, value: formatCents(highCents, "nl") }] : []),
    ];
  let replacedHigh = false;
  const withCloseProtection = baseLines.map((line) => {
    if (!highLabels.has(line.label) || replacedHigh) return line;
    replacedHigh = true;
    return { ...line, label: copy.vatHigh, value: formatCents(highCents, "nl") };
  });
  const linesWithHigh =
    !replacedHigh && highCents > 0
      ? [...withCloseProtection, { label: copy.vatHigh, value: formatCents(highCents, "nl") }]
      : withCloseProtection;
  const chargeLines = charges.map((charge) => {
    const { netCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
    return { label: `${charge.description} (excl. VAT)`, value: formatCents(netCents, "nl") };
  });
  const lines = [...linesWithHigh, ...chargeLines];
  const totalLabel = price?.onRequest
    ? `${formatCurrency(totalWithSeparate)} (${copy.extras.closeProtectionOnRequest ?? "On Request"})`
    : price && !price.exact
      ? `${copy.extras.closeProtectionFromPrefix ?? "From"} ${formatCurrency(totalWithSeparate)}`
      : formatCurrency(totalWithSeparate);

  return { lines, totalCents: Math.round(totalWithSeparate * 100), totalLabel };
}

/** The same one-page confirmation the booking flow downloads, filled from the stored booking. */
export function buildBookingReceipt(row: ReceiptBooking, copy: ReceiptCopy, locale: Locale): Uint8Array {
  const journey = routeOf(row, copy.hourly, copy.stopLabel);
  const { lines, totalLabel } = bookingReceiptBreakdown(row, copy);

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
    total: totalLabel,
  });
}

export function paymentReceiptBreakdown(
  row: ReceiptBooking,
  payment: ReceiptPayment,
  copy: ReceiptCopy,
): { lines: { label: string; value: string; divider?: boolean }[]; totalCents: number; isFullPayment: boolean } {
  const paidCents = Math.max(0, Math.round(payment.amountCents));
  const refundedCents = Math.max(0, Math.round(payment.refundedCents ?? 0));
  const chargedBackCents = Math.max(0, Math.round(payment.chargedBackCents ?? 0));
  const netPaidCents = Math.max(0, paidCents - refundedCents - chargedBackCents);

  const gross = grossEuros({ quotedAmount: row.quotedAmount, priceEstimate: asTotal(row.priceEstimate) });
  const bookingTotalCents = Math.round(gross * 100);
  const price = asPrice(row.priceEstimate);
  const feeCents = serviceFeeCents(price);
  const feeGrossCents = feeWithVatCents(price);

  const isFullPayment =
    bookingTotalCents > 0 &&
    Math.abs(paidCents - bookingTotalCents) <= 1 &&
    !(payment.purpose === "upfront" && payment.feeFirst === true && payment.paymentPlan !== "C");

  const lines: { label: string; value: string; divider?: boolean }[] = [];

  if (isFullPayment) {
    // Only include balance charges (which are part of bookingTotalCents / paidCents), never separate unpaid charges.
    const balanceCharges = (row.charges ?? []).filter((c) => c.amountCents > 0 && c.billing !== "separate");
    const balanceChargeEuros = balanceCharges.reduce((sum, c) => sum + c.amountCents / 100, 0);
    const baseGross = Math.max(0, Math.round((gross - balanceChargeEuros) * 100) / 100);
    const card = price ? rateCardLines(price, baseGross, copy.words, copy.extras) : null;
    if (card) {
      lines.push(...card);
    } else {
      const vat = vatOf(baseGross, row.priceEstimate);
      lines.push(
        { label: copy.net, value: formatCurrency(Math.round((baseGross - vat.low - vat.high) * 100) / 100) },
        { label: copy.vatLow, value: formatCurrency(vat.low) },
        ...(vat.high ? [{ label: copy.vatHigh, value: formatCurrency(vat.high) }] : []),
      );
    }
    for (const charge of balanceCharges) {
      const { netCents, vatCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
      const pct = Math.round(charge.vatBasisPoints / 100);
      lines.push(
        { label: `${charge.description} (excl. VAT)`, value: formatCents(netCents, "nl") },
        { label: `${charge.description} (${pct}% VAT)`, value: formatCents(vatCents, "nl") },
      );
    }
  } else if ((payment.purpose === "upfront" && payment.feeFirst === true) || paidCents === feeCents || paidCents === feeGrossCents) {
    // Upfront service fee payment: only show the fee actually paid, never unpaid ride charges.
    if (paidCents === feeGrossCents && feeGrossCents > feeCents) {
      lines.push(
        { label: copy.words.priceServiceFee, value: formatCents(feeCents, "nl") },
        { label: copy.words.priceFeeVat, value: formatCents(feeGrossCents - feeCents, "nl") },
      );
    } else {
      lines.push({ label: copy.words.priceServiceFee, value: formatCents(paidCents, "nl") });
    }
  } else {
    const journey = routeOf(row, copy.hourly, copy.stopLabel);
    const prefix = payment.purpose === "balance" ? "Booking balance payment" : "Booking payment";
    const desc = journey.route ? `${prefix} · ${journey.route}` : prefix;
    lines.push({ label: desc, value: formatCents(paidCents, "nl") });
  }

  if (refundedCents > 0) {
    lines.push({ label: "Refunded", value: `-${formatCents(refundedCents, "nl")}`, divider: true });
  }
  if (chargedBackCents > 0) {
    lines.push({ label: "Chargeback", value: `-${formatCents(chargedBackCents, "nl")}`, divider: refundedCents === 0 });
  }

  return { lines, totalCents: netPaidCents, isFullPayment };
}

/** Payment-specific PDF receipt whose line items and total strictly match the actual payment record. */
export function buildPaymentReceipt(
  row: ReceiptBooking,
  payment: ReceiptPayment,
  copy: ReceiptCopy,
  locale: Locale,
): Uint8Array {
  const journey = routeOf(row, copy.hourly, copy.stopLabel);
  const { lines, totalCents } = paymentReceiptBreakdown(row, payment, copy);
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
    total: formatCents(totalCents, locale),
  });
}

function asTotal(value: unknown): { total?: unknown } | null {
  if (!value || typeof value !== "object" || !("total" in value)) return null;
  return { total: (value as { total?: unknown }).total };
}
