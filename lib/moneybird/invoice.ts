import { createHash } from "node:crypto";
import type { Locale } from "@/lib/i18n/config";
import { formatPickup } from "@/lib/corporate/format";
import { convoyTitle, vehicleByKey } from "@/lib/fleet/vehicles";
import { extraLineDisplayLabel, type ExtraNames } from "@/lib/pricing/extras";
import { closeProtectionHoursLabel, isCloseProtectionTier } from "@/lib/pricing/close-protection";
import { bookingTotalEuros, centsOf, SERVICE_FEE_VAT_RATE, VAT_RATE, type Price } from "@/lib/pricing/rates";
import { serviceLabel } from "@/lib/quotes/constants";
import { vatOf } from "@/lib/admin/financials-vat";
import { vatSplit } from "@/lib/payments/charges";
import { INVOICE_WORDS } from "./words";

/**
 * What a booking's Moneybird invoice says. Pure, so it is tested on its own (no database, no network).
 *
 * Each line's `cents` is the amount **excluding** VAT. Moneybird is told `prices_are_incl_tax: false` and adds 9% or 21%
 * itself, so the invoice's subtotal, VAT and total match the admin receipt to the cent. Rides and flowers are 9%; the
 * service fee, close protection and the other add-ons are 21%.
 */

export type Rate = "low" | "high";
/** `cents` is the unit price excluding VAT. `rate` is the VAT Moneybird adds on top. */
export type InvoiceLine = { description: string; cents: number; rate: Rate; ledger: "rides" | "extras" };

const vatRateOf = (rate: Rate) => (rate === "low" ? VAT_RATE : SERVICE_FEE_VAT_RATE);

/** VAT-inclusive cents Moneybird will show for one excl-VAT line. */
export function lineGrossCents(cents: number, rate: Rate): number {
  const net = Math.round(cents);
  const sign = net < 0 ? -1 : 1;
  return net + sign * Math.round(Math.abs(net) * vatRateOf(rate));
}

export function invoiceGrossCents(lines: readonly InvoiceLine[]): number {
  return lines.reduce((sum, line) => sum + lineGrossCents(line.cents, line.rate), 0);
}

/** Net cents whose VAT-inclusive total is `gross`, for the given rate. */
export function netFromInclusive(gross: number, rate: Rate): number {
  const target = Math.round(gross);
  if (target <= 0) return 0;
  const approx = Math.round(target / (1 + vatRateOf(rate)));
  for (let n = Math.max(0, approx - 5); n <= approx + 5; n++) {
    if (lineGrossCents(n, rate) === target) return n;
  }
  return approx;
}

function fitGross(lines: InvoiceLine[], target: number): InvoiceLine[] {
  const live = lines.filter((line) => line.cents > 0);
  if (live.length === 0 || invoiceGrossCents(live) === target) return live;
  const last = live[live.length - 1];
  for (let delta = -8; delta <= 8; delta++) {
    const cents = last.cents + delta;
    if (cents <= 0) continue;
    const trial = live.slice(0, -1).concat({ ...last, cents });
    if (invoiceGrossCents(trial) === target) return trial;
  }
  return live;
}

export type InvoiceBooking = {
  reference: string;
  service: string;
  collection: string | null;
  destination: string | null;
  durationHours: number | null;
  pickupAt: string | null;
  returnAt: string | null;
  passengers: number | null;
  vehicle: string | null;
  vehicles: unknown;
  locale: Locale;
  quotedAmount: string | null;
  priceEstimate: Price | null;
  /**
   * Charges added after booking that joined its total (close protection, lib/payments/charges.ts "balance"): each its own
   * line at its own VAT. `cents` here is the VAT-inclusive amount stored on the charge; the invoice line is sent excl. VAT.
   */
  charges?: { description: string; cents: number; vatBasisPoints: number }[];
};

export type InvoiceLabels = { services: Record<string, string>; addOns: ExtraNames };

/** The amount the invoice is for, in cents: the booking's final (the team's override, else the rate-card total). */
export function invoiceCents(r: Pick<InvoiceBooking, "quotedAmount" | "priceEstimate">): number | null {
  const euros = bookingTotalEuros(r);
  if (euros == null) return null;
  const cents = Math.round(Number(euros) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

/** "EE-1234 · Airport Transfer · 14 Nov 2026, 10:00 · Schiphol → Amsterdam · 2 × Audi E-Tron GT" */
export function rideSummary(r: InvoiceBooking, labels: InvoiceLabels): string {
  const words = INVOICE_WORDS[r.locale];
  const where = r.collection
    ? r.destination
      ? `${r.collection} → ${r.destination}`
      : r.durationHours
        ? `${r.collection}, ${words.hours(r.durationHours)}`
        : r.collection
    : null;
  const cars = convoyTitle(r) ?? (r.vehicle ? (vehicleByKey(r.vehicle)?.name ?? null) : null);
  const when = r.pickupAt ? formatPickup(r.pickupAt, r.locale) : null;
  const back = r.returnAt ? `${words.returnJourney} ${formatPickup(r.returnAt, r.locale)}` : null;
  return [r.reference, serviceLabel(r.service, labels.services), when, back, where, cars].filter(Boolean).join(" · ");
}

/** The snapshot's lines, each with its own VAT, or null when they do not add up to its total (then the split is used). */
function snapshotLines(p: Price, r: InvoiceBooking, labels: InvoiceLabels): InvoiceLine[] | null {
  const words = INVOICE_WORDS[r.locale];
  const rides = centsOf(p.rides);
  const ridesVat = centsOf(p.vat);
  const fee = centsOf(p.fee);
  const total = centsOf(p.total);
  if (rides == null || ridesVat == null || fee == null || total == null) return null;
  const kmNet = (Array.isArray(p.legs) ? p.legs : []).reduce(
    (sum, leg) => sum + (Array.isArray(leg?.km?.lines) ? leg.km.lines : []).reduce((n, line) => n + (centsOf(line?.amount) ?? 0), 0),
    0,
  );
  const rideNet = rides - kmNet;
  const lines: InvoiceLine[] = [];
  if (rideNet > 0) lines.push({ description: rideSummary(r, labels), cents: rideNet, rate: "low", ledger: "rides" });
  if (kmNet > 0) lines.push({ description: `${r.reference} · ${words.km}`, cents: kmNet, rate: "low", ledger: "rides" });
  for (const line of Array.isArray(p.extras) ? p.extras : []) {
    const amount = centsOf(line?.amount);
    const vat = centsOf(line?.vat);
    if (amount == null || vat == null) return null;
    // An add-on at a rate the invoice does not know cannot be booked right: the amount is split by rate instead
    if (line.vatRate !== VAT_RATE && line.vatRate !== SERVICE_FEE_VAT_RATE) return null;
    const rate: Rate = line.vatRate === VAT_RATE ? "low" : "high";
    const baseDesc = extraLineDisplayLabel(labels.addOns, line);
    const cpHours = isCloseProtectionTier(line.key) ? closeProtectionHoursLabel(line.key) : null;
    const description = cpHours
      ? baseDesc.toLowerCase().includes(cpHours.toLowerCase())
        ? baseDesc
        : `${baseDesc} (${cpHours})`
      : baseDesc;
    if (amount > 0) lines.push({ description, cents: amount, rate, ledger: "extras" });
  }
  // A price stored before 4 Nov 2026 has no VAT on the fee; its total did not include any either
  if (fee > 0) lines.push({ description: words.fee, cents: fee, rate: "high", ledger: "extras" });
  if (lines.some((line) => line.cents < 0)) return null;
  // Moneybird adds VAT per line. That has to land on the same inclusive total the receipt shows.
  const storedVat = ridesVat + (centsOf(p.feeVat) ?? 0) + (Array.isArray(p.extras) ? p.extras : []).reduce((sum, line) => sum + (centsOf(line?.vat) ?? 0), 0);
  if (rides + storedVat + fee + (Array.isArray(p.extras) ? p.extras : []).reduce((sum, line) => sum + (centsOf(line?.amount) ?? 0), 0) !== total) return null;
  return invoiceGrossCents(lines) === total ? lines : null;
}

/**
 * The invoice's lines for `cents`. The rate card's own lines when the booking still costs what they add up to; otherwise
 * (the team set another price, or the snapshot is incomplete) the amount split between the two rates in the snapshot's
 * proportion; and one 9% line when there is no snapshot at all (a bespoke programme).
 */
export function invoiceLines(r: InvoiceBooking, labels: InvoiceLabels, cents: number): InvoiceLine[] {
  const charges = (r.charges ?? []).filter((charge) => charge.cents > 0 && (charge.vatBasisPoints === 2100 || charge.vatBasisPoints === 900));
  const chargeCents = charges.reduce((sum, charge) => sum + charge.cents, 0);
  if (chargeCents > 0 && cents >= chargeCents) {
    const mappedCharges = charges.map((charge) => {
      const rate: Rate = charge.vatBasisPoints === 900 ? "low" : "high";
      return {
        description: `${r.reference} · ${charge.description}`,
        cents: vatSplit(charge.cents, charge.vatBasisPoints).netCents,
        rate,
        ledger: "extras" as const,
      };
    });
    if (cents === chargeCents) return fitGross(mappedCharges, cents);
    return fitGross(
      [...invoiceLines({ ...r, charges: undefined }, labels, cents - chargeCents), ...mappedCharges],
      cents,
    );
  }
  const words = INVOICE_WORDS[r.locale];
  const p = r.priceEstimate;
  const exact = p ? snapshotLines(p, r, labels) : null;
  if (exact && invoiceGrossCents(exact) === cents) return exact;
  const summary = rideSummary(r, labels);
  if (exact) {
    const low = exact.filter((line) => line.rate === "low").reduce((sum, line) => sum + lineGrossCents(line.cents, line.rate), 0);
    const all = invoiceGrossCents(exact);
    const lowShare = all > 0 ? Math.round((cents * low) / all) : cents;
    const highShare = cents - lowShare;
    return fitGross(
      [
        { description: `${summary} · ${words.agreed}`, cents: netFromInclusive(lowShare, "low"), rate: "low" as const, ledger: "rides" as const },
        ...(highShare > 0
          ? [{ description: words.feeAndExtras, cents: netFromInclusive(highShare, "high"), rate: "high" as const, ledger: "extras" as const }]
          : []),
      ],
      cents,
    );
  }
  if (p) {
    // A snapshot whose lines do not add up (stored before a field existed): its VAT by rate still says how much of the
    // amount carries 21%, so the fee and add-ons are not invoiced at 9%
    const vat = vatOf(cents / 100, p);
    const lowShare = Math.max(0, Math.min(cents, Math.round(((vat.low * 100) / VAT_RATE) * (1 + VAT_RATE))));
    const highShare = cents - lowShare;
    return fitGross(
      [
        { description: `${summary} · ${words.agreed}`, cents: netFromInclusive(lowShare, "low"), rate: "low" as const, ledger: "rides" as const },
        { description: words.feeAndExtras, cents: netFromInclusive(highShare, "high"), rate: "high" as const, ledger: "extras" as const },
      ],
      cents,
    );
  }
  return fitGross([{ description: summary, cents: netFromInclusive(cents, "low"), rate: "low", ledger: "rides" }], cents);
}

/**
 * What a credit gives back when the team keeps a cancellation fee: the invoice's amount per VAT group (each a tax rate and
 * ledger account) less the fee, the fee taken from each group in proportion so the credit's VAT matches what is returned.
 * Amounts are positive here; the credit invoice carries them as negative lines. A fee of 0 credits everything.
 */
export function creditSplit<T extends { cents: number }>(groups: T[], feeCents: number): (T & { cents: number })[] {
  const live = groups.filter((group) => group.cents > 0);
  const total = live.reduce((sum, group) => sum + group.cents, 0);
  const back = total - Math.max(0, Math.min(Math.round(feeCents), total));
  if (back <= 0) return [];
  let left = back;
  return live.map((group, i) => {
    const share = i === live.length - 1 ? left : Math.round((back * group.cents) / total);
    left -= share;
    return { ...group, cents: share };
  }).filter((group) => group.cents > 0);
}

/** Days until the invoice is due: a partner's term, or for a website booking the days left until the ride (at least 0). */
export function dueInDays(corporate: boolean, pickupAt: string | null, today: string, partnerTermDays: number): number {
  if (corporate) return partnerTermDays;
  if (!pickupAt) return 0;
  const ride = Date.parse(`${pickupAt.slice(0, 10)}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(ride) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.round((ride - now) / 86_400_000));
}

/** The booking's reference on its Moneybird invoice: EE-1234 the first time, EE-1234-R2 after a credit and a new confirm. */
export const invoiceReference = (reference: string, attempt: number) => (attempt > 1 ? `${reference}-R${attempt}` : reference);

/** A website guest's customer number in Moneybird: the same person (and company) is found again on a later booking. */
export function guestCustomerId(email: string, entity: string | null): string {
  const key = `${email.trim().toLowerCase()}|${(entity ?? "").trim().toLowerCase()}`;
  return `G-${createHash("sha1").update(key).digest("hex").slice(0, 10)}`;
}

export const partnerCustomerId = (contactId: string) => `P-${contactId.replace(/-/g, "").slice(0, 10)}`;

/** Splits "Jan de Vries" into Moneybird's first and last name. */
export function splitName(name: string): { firstname: string; lastname: string } {
  const parts = name.trim().split(/\s+/);
  if (parts.length <= 1) return { firstname: "", lastname: parts[0] ?? "" };
  return { firstname: parts[0], lastname: parts.slice(1).join(" ") };
}
