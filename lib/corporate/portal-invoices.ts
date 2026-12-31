import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { rethrowControlFlow } from "@/lib/errors/report";
import { isMockReceiptUrl, isMoneybirdLoginUrl, mockMoneybirdEnabled, mockReceiptUrl } from "@/lib/moneybird/config";
import { fromInvoice, getInvoice } from "@/lib/moneybird/sync";
import { amsterdamToday } from "@/lib/drivers/time";
import { partnerOwns } from "./bookings";
import { consolidatedVat } from "./invoice-receipt";
import { billingMonth, canonicalPeriod, isBillingPeriod, periodInvoiceReference } from "./period-invoice";
import { corporateBookingOnMonthlyInvoice, corporateMonthlyTerms, corporatePaymentTerms, requireCompanyAdmin, type CorporatePaymentTerms } from "./portal-session";

export { isBillingPeriod };

/**
 * Every corporate booking belongs on the monthly invoice, including a booking whose stored terms were left unset.
 * Business and private occasions are treated the same.
 */
function monthlyBooking(invoiceTermsDays: number | string | null | undefined, accountTerms: unknown) {
  return corporateBookingOnMonthlyInvoice(invoiceTermsDays, accountTerms, true);
}


export type ConsolidatedInvoice = {
  period: string;
  invoiceDate: string;
  invoiceNumber: string;
  dueDate: string | null;
  status: "Open" | "Paid";
  totalCents: number;
  paidAmountCents: number;
  unpaidCents: number;
  /** Hosted Moneybird receipt for the invoice in this period, where an open invoice can be paid. */
  paymentUrl: string | null;
  /** Same hosted receipt, kept after the invoice is paid so View Receipt can open it. */
  receiptUrl: string | null;
  paidAt: string | null;
  lines: { requestId: string; reference: string; pickupAt: string | null; route: string; amountCents: number; unpaidCents: number; paid: boolean; status: string }[];
};

/** Corporate invoices are due 3 or 7 days after issue. A missing window defaults to 3 days. */
export function invoiceDueDate(issueDate: string, paymentTermsDays: number | string | null | undefined) {
  return addDays(issueDate, corporatePaymentTerms(paymentTermsDays));
}

/** A payment page the partner may open. Anything else stays off the billing table. */
export function hostedPaymentUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^www\./, "");
    const moneybird = host === "moneybird.com" || host === "moneybird.dev" || host.endsWith(".moneybird.com") || host.endsWith(".moneybird.dev");
    const mollie = host === "mollie.com" || host.endsWith(".mollie.com");
    if (isMockReceiptUrl(url.toString())) return url.toString();
    if (url.protocol === "https:" && (moneybird || mollie) && !isMoneybirdLoginUrl(url.toString())) return url.toString();
    const override = process.env.MONEYBIRD_API_URL?.trim() || process.env.MOLLIE_API_URL?.trim();
    if (override && url.origin === new URL(override).origin && (url.protocol === "http:" || url.protocol === "https:")) return url.toString();
    return null;
  } catch {
    return null;
  }
}

/** Billing month of a pickup stored as an Amsterdam wall time, or of a timestamp. */
export function billingMonthOf(value: Date | string | null) {
  return monthOf(value);
}

function monthOf(value: Date | string | null) {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}/.test(value) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(value)) return value.slice(0, 7);
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return amsterdamToday(date).slice(0, 7);
}

function addDays(isoDate: string, days: number) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Last calendar day of YYYY-MM. The month label is already a Europe/Amsterdam billing month. */
export function periodIssueDate(period: string) {
  if (!isBillingPeriod(period)) return period;
  const base = billingMonth(period);
  const [year, month] = base.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${base}-${String(last).padStart(2, "0")}`;
}

function wholeCents(value: unknown) {
  const cents = Math.round(Number(value));
  return Number.isFinite(cents) ? cents : 0;
}

type InvoiceMoneyRow = {
  requestId: string | null;
  state: string;
  sentAt: Date | null;
  paidAt: Date | null;
  totalCents: number | null;
  unpaidCents: number | null;
  number?: string | null;
  url?: string | null;
  paymentUrl?: string | null;
  moneybirdId?: string | null;
};

/**
 * A payment-window booking can have a booking-fee invoice and a rest invoice.
 * The monthly line uses both: one paid part must not hide the unpaid part.
 */
function combineInvoiceRows(rows: InvoiceMoneyRow[]) {
  const combined = new Map<string, InvoiceMoneyRow>();
  for (const row of rows) {
    if (!row.requestId) continue;
    const current = combined.get(row.requestId);
    if (!current) {
      combined.set(row.requestId, { ...row });
      continue;
    }
    const totalCents = (current.totalCents ?? 0) + (row.totalCents ?? 0);
    const unpaidCents = (current.unpaidCents ?? current.totalCents ?? 0) + (row.unpaidCents ?? row.totalCents ?? 0);
    const paid = unpaidCents <= 0 && (current.state === "paid" || Boolean(current.paidAt) || current.unpaidCents === 0) && (row.state === "paid" || Boolean(row.paidAt) || row.unpaidCents === 0);
    combined.set(row.requestId, {
      requestId: row.requestId,
      state: paid ? "paid" : "open",
      sentAt: [current.sentAt, row.sentAt].filter((value): value is Date => value instanceof Date).sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
      paidAt: paid
        ? [current.paidAt, row.paidAt].filter((value): value is Date => value instanceof Date).sort((a, b) => b.getTime() - a.getTime())[0] ?? null
        : null,
      totalCents,
      unpaidCents,
      number: current.number ?? row.number ?? null,
      url: current.url ?? row.url ?? null,
      paymentUrl: current.paymentUrl ?? row.paymentUrl ?? null,
      moneybirdId: current.moneybirdId ?? row.moneybirdId ?? null,
    });
  }
  return combined;
}

/**
 * Moneybird publishes the hosted receipt when the invoice is sent. Older rows, and the local stand-in, can be missing it.
 * Fill the link in before the billing table is built, without rewriting totals from a stand-in that forgot the invoice.
 */
async function attachHostedReceipts(invoices: { requestId: string | null; url: string | null; paymentUrl: string | null; moneybirdId: string | null }[]) {
  for (const invoice of invoices) {
    const existing = hostedPaymentUrl(invoice.paymentUrl) ?? hostedPaymentUrl(invoice.url);
    if (existing || !invoice.moneybirdId) continue;
    if (mockMoneybirdEnabled() && invoice.moneybirdId.startsWith("mock_")) {
      const receipt = mockReceiptUrl(invoice.moneybirdId);
      if (!receipt) continue;
      invoice.url = receipt;
      invoice.paymentUrl = receipt;
      await db.update(schema.moneybirdInvoices).set({ url: receipt, paymentUrl: receipt, updatedAt: new Date() }).where(eq(schema.moneybirdInvoices.moneybirdId, invoice.moneybirdId));
      continue;
    }
    if (mockMoneybirdEnabled()) continue;
    try {
      const fresh = await getInvoice(invoice.moneybirdId);
      if (!fresh) continue;
      const patch = fromInvoice(fresh);
      if (patch.url) invoice.url = patch.url;
      if (patch.paymentUrl) invoice.paymentUrl = patch.paymentUrl;
      if (patch.url || patch.paymentUrl) {
        // Only the hosted link. The rest of the Moneybird patch includes columns this database may not have yet.
        await db
          .update(schema.moneybirdInvoices)
          .set({
            ...(patch.url ? { url: patch.url } : {}),
            ...(patch.paymentUrl ? { paymentUrl: patch.paymentUrl } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.moneybirdInvoices.moneybirdId, invoice.moneybirdId));
      }
    } catch (err) {
      rethrowControlFlow(err);
      console.error("[corporate] could not read the hosted invoice link", err);
    }
  }
}

/** Bookings settled by their own Mollie checkout, not by a consolidated-invoice allocation. */
async function individuallyPaidBookings(requestIds: string[]) {
  const paid = new Set<string>();
  if (requestIds.length === 0) return paid;
  const rows = await db
    .select({
      requestId: schema.payments.requestId,
      mollieId: schema.payments.mollieId,
      amountCents: schema.payments.amountCents,
      refundedCents: schema.payments.refundedCents,
      chargedBackCents: schema.payments.chargedBackCents,
    })
    .from(schema.payments)
    .where(and(inArray(schema.payments.requestId, requestIds), eq(schema.payments.status, "paid")));
  const cents = new Map<string, number>();
  for (const row of rows) {
    if (!row.requestId || !row.mollieId || row.mollieId.includes(":")) continue;
    const net = Math.max(0, wholeCents(row.amountCents) - wholeCents(row.refundedCents) - wholeCents(row.chargedBackCents));
    cents.set(row.requestId, (cents.get(row.requestId) ?? 0) + net);
  }
  if (cents.size === 0) return paid;
  const bookings = await db
    .select({
      id: schema.quoteRequests.id,
      quotedAmount: schema.quoteRequests.quotedAmount,
      priceEstimate: schema.quoteRequests.priceEstimate,
      paymentStatus: schema.quoteRequests.paymentStatus,
      status: schema.quoteRequests.status,
    })
    .from(schema.quoteRequests)
    .where(inArray(schema.quoteRequests.id, [...cents.keys()]));
  for (const booking of bookings) {
    const euros = bookingTotalEuros(booking);
    const totalCents = euros ? Math.round(Number(euros) * 100) : 0;
    const received = cents.get(booking.id) ?? 0;
    const flaggedPaid = booking.status === "paid" || String(booking.paymentStatus ?? "").toUpperCase() === "PAID";
    if (flaggedPaid && received > 0 && (totalCents <= 0 || received >= totalCents)) paid.add(booking.id);
  }
  return paid;
}

/** Monthly consolidated invoices for one company, built from that company's own bookings. */
export async function listConsolidatedInvoicesFor(contactId: string, paymentTermsDays: CorporatePaymentTerms | null): Promise<ConsolidatedInvoice[]> {
  const bookings = await db
    .select({
      id: schema.quoteRequests.id,
      reference: schema.quoteRequests.reference,
      pickupAt: schema.quoteRequests.pickupAt,
      collection: schema.quoteRequests.collection,
      destination: schema.quoteRequests.destination,
      quotedAmount: schema.quoteRequests.quotedAmount,
      priceEstimate: schema.quoteRequests.priceEstimate,
      paymentStatus: schema.quoteRequests.paymentStatus,
      status: schema.quoteRequests.status,
      createdAt: schema.quoteRequests.createdAt,
      invoiceTermsDays: schema.quoteRequests.invoiceTermsDays,
    })
    .from(schema.quoteRequests)
    .where(and(partnerOwns(contactId), inArray(schema.quoteRequests.status, ["confirmed", "paid", "completed"])))
    .orderBy(desc(schema.quoteRequests.createdAt));
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays, kvkNumber: schema.corporateContacts.kvkNumber })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  const accountTerms = contact?.paymentTermsDays ?? paymentTermsDays;
  const individuallyPaid = await individuallyPaidBookings(bookings.map((row) => row.id));
  const creditBookings = bookings.filter((row) => monthlyBooking(row.invoiceTermsDays, accountTerms) && !individuallyPaid.has(row.id));
  if (creditBookings.length === 0) return [];

  type MoneybirdRow = {
    requestId: string | null;
    state: string;
    sentAt: Date | null;
    paidAt: Date | null;
    totalCents: number | null;
    unpaidCents: number | null;
    number: string | null;
    url: string | null;
    paymentUrl: string | null;
    moneybirdId: string | null;
  };
  let invoices: MoneybirdRow[] = [];
  try {
    invoices = await db
      .select({
        requestId: schema.moneybirdInvoices.requestId,
        state: schema.moneybirdInvoices.state,
        sentAt: schema.moneybirdInvoices.sentAt,
        paidAt: schema.moneybirdInvoices.paidAt,
        totalCents: schema.moneybirdInvoices.totalCents,
        unpaidCents: schema.moneybirdInvoices.unpaidCents,
        number: schema.moneybirdInvoices.number,
        url: schema.moneybirdInvoices.url,
        paymentUrl: schema.moneybirdInvoices.paymentUrl,
        moneybirdId: schema.moneybirdInvoices.moneybirdId,
      })
      .from(schema.moneybirdInvoices)
      .where(and(inArray(schema.moneybirdInvoices.requestId, creditBookings.map((row) => row.id)), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)));
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] could not read invoice payment links", err);
    invoices = [];
  }

  await attachHostedReceipts(invoices);
  const byRequest = combineInvoiceRows(invoices);
  const paidAtByRequest = new Map<string, Date>();
  const paidCentsByRequest = new Map<string, number>();
  try {
    const paidRows = await db
      .select({
        requestId: schema.payments.requestId,
        paidAt: schema.payments.paidAt,
        amountCents: schema.payments.amountCents,
        refundedCents: schema.payments.refundedCents,
        chargedBackCents: schema.payments.chargedBackCents,
      })
      .from(schema.payments)
      .where(and(inArray(schema.payments.requestId, creditBookings.map((row) => row.id)), eq(schema.payments.status, "paid")));
    for (const row of paidRows) {
      if (!row.requestId) continue;
      const net = Math.max(0, wholeCents(row.amountCents) - wholeCents(row.refundedCents) - wholeCents(row.chargedBackCents));
      paidCentsByRequest.set(row.requestId, (paidCentsByRequest.get(row.requestId) ?? 0) + net);
      if (!row.paidAt) continue;
      const prev = paidAtByRequest.get(row.requestId);
      if (!prev || row.paidAt > prev) paidAtByRequest.set(row.requestId, row.paidAt);
    }
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] could not read booking payment dates", err);
  }
  const groups = new Map<string, ConsolidatedInvoice["lines"]>();
  const settledAt = new Map<string, Date>();

  for (const booking of creditBookings) {
    const invoice = byRequest.get(booking.id);
    const period = monthOf(booking.pickupAt ?? booking.createdAt);
    if (!period) continue;
    const euros = bookingTotalEuros(booking);
    const amountCents = invoice?.totalCents != null ? wholeCents(invoice.totalCents) : euros ? Math.round(Number(euros) * 100) : 0;
    const moneybirdPaid =
      invoice && (invoice.state === "paid" || invoice.paidAt || invoice.unpaidCents === 0)
        ? amountCents
        : invoice?.totalCents != null && invoice.unpaidCents != null
          ? Math.max(0, wholeCents(invoice.totalCents) - wholeCents(invoice.unpaidCents))
          : 0;
    const flaggedPaid = booking.status === "paid" || String(booking.paymentStatus ?? "").toUpperCase() === "PAID";
    const paidCents = flaggedPaid ? amountCents : Math.max(paidCentsByRequest.get(booking.id) ?? 0, moneybirdPaid);
    const unpaidCents = Math.max(0, amountCents - paidCents);
    const paid = unpaidCents <= 0;
    const lines = groups.get(period) ?? [];
    lines.push({
      requestId: booking.id,
      reference: booking.reference,
      pickupAt: booking.pickupAt,
      route: [booking.collection, booking.destination].filter(Boolean).join(" → ") || "NA",
      amountCents,
      unpaidCents,
      paid,
      status: booking.status,
    });
    groups.set(period, lines);
    settledAt.set(booking.id, paidAtByRequest.get(booking.id) ?? invoice?.paidAt ?? booking.createdAt);
  }

  const bookingTerms = creditBookings.map((row) => corporatePaymentTerms(row.invoiceTermsDays)).find((days) => days === 3 || days === 7) ?? null;
  const terms = corporatePaymentTerms(accountTerms) ?? bookingTerms ?? corporatePaymentTerms(paymentTermsDays);
  const saved = await db
    .select({
      period: schema.corporatePeriodInvoices.period,
      moneybirdId: schema.corporatePeriodInvoices.moneybirdId,
      molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId,
      number: schema.corporatePeriodInvoices.number,
      state: schema.corporatePeriodInvoices.state,
      paidAt: schema.corporatePeriodInvoices.paidAt,
      totalCents: schema.corporatePeriodInvoices.totalCents,
    })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, contactId))
    .catch((err) => {
      rethrowControlFlow(err);
      console.error("[corporate] could not read consolidated Moneybird invoices", err);
      return [] as { period: string; moneybirdId: string | null; molliePaymentId: string | null; number: string | null; state: string; paidAt: Date | null; totalCents: number | null }[];
    });
  const savedByPeriod = new Map(saved.map((row) => [row.period, row]));
  const invoicesOut: ConsolidatedInvoice[] = [];

  for (const [month, lines] of groups) {
    const monthRows = saved.filter((row) => billingMonth(row.period) === month);
    const stored = savedByPeriod.get(month) ?? monthRows.find((row) => row.period === month) ?? monthRows[0];
    const invoiceDate = periodIssueDate(month);
    const totalCents = lines.reduce((sum, line) => sum + wholeCents(line.amountCents), 0);
    const unpaidCents = Math.max(0, lines.reduce((sum, line) => sum + wholeCents(line.unpaidCents), 0));
    const paidAmountCents = Math.max(0, totalCents - unpaidCents);
    const status = unpaidCents > 0 ? "Open" : "Paid";
    const computed = periodInvoiceReference(contactId, month, contact?.kvkNumber);
    const storedNumber = stored?.number?.trim() || "";
    const shared = `C-${month.replace("-", "")}`;
    const uniqueStored = storedNumber.startsWith(`${shared}-`) && !/^C-\d{6}-[1-9]\d*-/.test(storedNumber) ? storedNumber : "";
    const paidAt = monthRows
      .map((row) => row.paidAt)
      .filter((value): value is Date => value instanceof Date)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    invoicesOut.push({
      period: month,
      invoiceDate,
      invoiceNumber: uniqueStored || computed,
      dueDate: invoiceDueDate(invoiceDate, terms),
      status,
      totalCents,
      paidAmountCents,
      unpaidCents,
      paymentUrl: null,
      receiptUrl: null,
      paidAt: paidAt
        ? paidAt.toISOString()
        : status === "Paid"
          ? lines
              .map((line) => settledAt.get(line.requestId))
              .filter((value): value is Date => value instanceof Date)
              .sort((a, b) => b.getTime() - a.getTime())[0]
              ?.toISOString() ?? null
          : null,
      lines,
    });
  }

  return invoicesOut.sort((a, b) => b.period.localeCompare(a.period));
}

/** Monthly consolidated invoices for the signed-in company admin. */
export async function listConsolidatedInvoices(): Promise<ConsolidatedInvoice[]> {
  const admin = await requireCompanyAdmin();
  return listConsolidatedInvoicesFor(admin.id, admin.paymentTermsDays);
}

export async function consolidatedInvoice(period: string) {
  if (!isBillingPeriod(period)) return null;
  const month = canonicalPeriod(period);
  const invoices = await listConsolidatedInvoices();
  return invoices.find((invoice) => invoice.period === month) ?? null;
}

export async function consolidatedInvoiceFor(contactId: string, paymentTermsDays: CorporatePaymentTerms | null, period: string) {
  if (!isBillingPeriod(period)) return null;
  const month = canonicalPeriod(period);
  const invoices = await listConsolidatedInvoicesFor(contactId, paymentTermsDays);
  return invoices.find((invoice) => invoice.period === month) ?? null;
}

export type SettlementBooking = { requestId: string; reference: string; unpaidCents: number };

/** Unpaid credit lines that this period's checkout is allowed to collect. */
export async function payableLinesForPeriod(contactId: string, paymentTermsDays: CorporatePaymentTerms | null, period: string): Promise<SettlementBooking[]> {
  const invoice = await consolidatedInvoiceFor(contactId, paymentTermsDays, period);
  if (!invoice || invoice.status !== "Open") return [];
  const ids = invoice.lines.filter((line) => !line.paid && line.unpaidCents > 0).map((line) => line.requestId);
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: schema.quoteRequests.id,
      invoiceTermsDays: schema.quoteRequests.invoiceTermsDays,
      paymentStatus: schema.quoteRequests.paymentStatus,
      status: schema.quoteRequests.status,
    })
    .from(schema.quoteRequests)
    .where(and(partnerOwns(contactId), inArray(schema.quoteRequests.id, ids)));
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  const eligible = new Set(
    rows
      .filter(
        (row) =>
          monthlyBooking(row.invoiceTermsDays, contact?.paymentTermsDays ?? paymentTermsDays) &&
          String(row.paymentStatus ?? "").toUpperCase() !== "PAID" &&
          row.status !== "paid" &&
          row.status !== "cancelled",
      )
      .map((row) => row.id),
  );
  return invoice.lines
    .filter((line) => eligible.has(line.requestId) && line.unpaidCents > 0)
    .map((line) => ({ requestId: line.requestId, reference: line.reference, unpaidCents: line.unpaidCents }));
}

/** Unpaid credit bookings still sitting in this billing month after an older checkout had no snapshot. */
export async function unpaidCreditLinesInPeriod(contactId: string, period: string, paidAt: Date | null): Promise<SettlementBooking[]> {
  if (!isBillingPeriod(period)) return [];
  const month = billingMonth(period);
  const bookings = await db
    .select({
      id: schema.quoteRequests.id,
      reference: schema.quoteRequests.reference,
      pickupAt: schema.quoteRequests.pickupAt,
      quotedAmount: schema.quoteRequests.quotedAmount,
      priceEstimate: schema.quoteRequests.priceEstimate,
      paymentStatus: schema.quoteRequests.paymentStatus,
      status: schema.quoteRequests.status,
      createdAt: schema.quoteRequests.createdAt,
      invoiceTermsDays: schema.quoteRequests.invoiceTermsDays,
    })
    .from(schema.quoteRequests)
    .where(and(partnerOwns(contactId), inArray(schema.quoteRequests.status, ["confirmed", "paid", "completed"])));
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  const individuallyPaid = await individuallyPaidBookings(bookings.map((row) => row.id));
  const credit = bookings.filter(
    (row) =>
      monthlyBooking(row.invoiceTermsDays, contact?.paymentTermsDays) &&
      !individuallyPaid.has(row.id) &&
      String(row.paymentStatus ?? "").toUpperCase() !== "PAID" &&
      row.status !== "cancelled",
  );
  if (credit.length === 0) return [];
  const invoices = await db
    .select({
      requestId: schema.moneybirdInvoices.requestId,
      sentAt: schema.moneybirdInvoices.sentAt,
      totalCents: schema.moneybirdInvoices.totalCents,
      unpaidCents: schema.moneybirdInvoices.unpaidCents,
      state: schema.moneybirdInvoices.state,
      paidAt: schema.moneybirdInvoices.paidAt,
    })
    .from(schema.moneybirdInvoices)
    .where(and(inArray(schema.moneybirdInvoices.requestId, credit.map((row) => row.id)), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)));
  const byRequest = combineInvoiceRows(invoices);
  const paidRows = await db
    .select({
      requestId: schema.payments.requestId,
      amountCents: schema.payments.amountCents,
      refundedCents: schema.payments.refundedCents,
      chargedBackCents: schema.payments.chargedBackCents,
    })
    .from(schema.payments)
    .where(and(inArray(schema.payments.requestId, credit.map((row) => row.id)), eq(schema.payments.status, "paid")));
  const paidCents = new Map<string, number>();
  for (const row of paidRows) {
    if (!row.requestId) continue;
    const net = Math.max(0, wholeCents(row.amountCents) - wholeCents(row.refundedCents) - wholeCents(row.chargedBackCents));
    paidCents.set(row.requestId, (paidCents.get(row.requestId) ?? 0) + net);
  }
  const cutoff = paidAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const lines: SettlementBooking[] = [];
  for (const booking of credit) {
    const invoice = byRequest.get(booking.id);
    const included = invoice?.sentAt ?? (booking.pickupAt ? new Date(booking.pickupAt) : booking.createdAt);
    if (monthOf(booking.pickupAt ?? booking.createdAt) !== month) continue;
    if (included && included.getTime() > cutoff) continue;
    const euros = bookingTotalEuros(booking);
    const amountCents = invoice?.totalCents != null ? wholeCents(invoice.totalCents) : euros ? Math.round(Number(euros) * 100) : 0;
    const moneybirdPaid =
      invoice && (invoice.state === "paid" || invoice.paidAt || invoice.unpaidCents === 0)
        ? amountCents
        : invoice?.totalCents != null && invoice.unpaidCents != null
          ? Math.max(0, wholeCents(invoice.totalCents) - wholeCents(invoice.unpaidCents))
          : 0;
    const unpaidCents = Math.max(0, amountCents - Math.max(paidCents.get(booking.id) ?? 0, moneybirdPaid));
    if (unpaidCents > 0) lines.push({ requestId: booking.id, reference: booking.reference, unpaidCents });
  }
  return lines;
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

/** Leading tab keeps Excel from turning dates and 2-decimal amounts into ######## or 532.5. */
function csvText(value: string) {
  return `\t${value}`;
}

function csvDay(value: string | null | undefined) {
  if (!value) return "NA";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return csvText(value);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "NA";
  return csvText(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(date));
}

function csvMoney(cents: number) {
  return csvText((Math.round(cents) / 100).toFixed(2));
}

/** One row per monthly consolidated invoice and every booking on that invoice. */
export async function invoiceCsv(accountId: string, invoices: ConsolidatedInvoice[]) {
  const [contact] = await db
    .select({
      companyName: schema.corporateContacts.companyName,
      kvkNumber: schema.corporateContacts.kvkNumber,
      vatNumber: schema.corporateContacts.vatNumber,
    })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  const company = {
    companyName: contact?.companyName?.trim() || "NA",
    kvkNumber: contact?.kvkNumber?.trim() || "NA",
    vatNumber: contact?.vatNumber?.trim() || "NA",
  };
  const ids = invoices.flatMap((invoice) => invoice.lines.map((line) => line.requestId));
  const bookings = ids.length
    ? await db
        .select({ id: schema.quoteRequests.id, poReference: schema.quoteRequests.poReference })
        .from(schema.quoteRequests)
        .where(inArray(schema.quoteRequests.id, ids))
    : [];
  const poById = new Map(bookings.map((row) => [row.id, row.poReference?.trim() || ""]));
  const header = [
    "Company Name",
    "KvK Number",
    "VAT / BTW",
    "Period",
    "Invoice Number",
    "Issue Date",
    "Due Date",
    "Paid Date",
    "Status",
    "Booking References",
    "PO / Cost Centre",
    "Net Amount Excl. VAT (EUR)",
    "VAT Amount (EUR)",
    "Total Incl. VAT (EUR)",
    "Total Amount (EUR)",
    "Paid Amount (EUR)",
    "To Be Paid (EUR)",
  ];
  const rows = [header];
  for (const invoice of invoices) {
    const vat = await consolidatedVat(invoice);
    const references = invoice.lines.map((line) => line.reference).filter(Boolean);
    const pos = [...new Set(invoice.lines.map((line) => poById.get(line.requestId) || "").filter(Boolean))];
    rows.push([
      company.companyName,
      company.kvkNumber,
      company.vatNumber,
      invoice.period,
      invoice.invoiceNumber,
      csvDay(invoice.invoiceDate),
      csvDay(invoice.dueDate),
      invoice.status === "Paid" ? csvDay(invoice.paidAt) : "NA",
      invoice.status === "Paid" ? "PAID" : "OPEN",
      references.join("; ") || "NA",
      pos.join("; ") || "NA",
      csvMoney(vat.exclCents),
      csvMoney(vat.vatLowCents + vat.vatHighCents),
      csvMoney(invoice.totalCents),
      csvMoney(invoice.totalCents),
      csvMoney(invoice.paidAmountCents),
      csvMoney(invoice.unpaidCents),
    ]);
  }
  return `\uFEFF${rows.map((row) => row.map((cell) => csvCell(cell ?? "")).join(",")).join("\r\n")}\r\n`;
}

export function invoiceHtml(
  company: string,
  invoice: ConsolidatedInvoice,
  vat?: { exclCents: number; vatLowCents: number; vatHighCents: number; inclCents: number },
) {
  const esc = (value: string) => value.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch);
  const lines = invoice.lines
    .map((line) => `<tr><td>${esc(line.reference)}</td><td>${esc(line.pickupAt ?? "")}</td><td>${esc(line.route)}</td><td>${esc(line.paid ? "Paid" : line.status)}</td><td style="text-align:right">€ ${(line.amountCents / 100).toFixed(2)}</td></tr>`)
    .join("");
  const vatBlock = vat
    ? `<p style="text-align:right">Subtotal (Excl. VAT) € ${(vat.exclCents / 100).toFixed(2)}<br>BTW / VAT 9% € ${(vat.vatLowCents / 100).toFixed(2)}<br>BTW / VAT 21% € ${(vat.vatHighCents / 100).toFixed(2)}</p>`
    : "";
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#10224f;padding:32px">
    <p style="letter-spacing:3px;font-size:11px">ECRAM EXECS</p>
    <h1>${invoice.status === "Paid" ? "Monthly Consolidated Invoice &amp; Payment Receipt" : "Monthly Consolidated Invoice"} ${esc(invoice.invoiceNumber)}</h1>
    <p>${esc(company)}</p>
    <p>Period ${esc(invoice.period)} · Invoice date ${esc(invoice.invoiceDate)} · Due ${esc(invoice.dueDate ?? "NA")} · ${esc(invoice.status)}${invoice.paidAt ? ` · Paid ${esc(invoice.paidAt)}` : ""}</p>
    <table style="width:100%;border-collapse:collapse" border="1" cellpadding="6"><thead><tr><th>Reference</th><th>Pickup</th><th>Route</th><th>Status</th><th>Amount</th></tr></thead><tbody>${lines}</tbody></table>
    ${vatBlock}
    <p style="text-align:right">Total Monthly Amount (Incl. VAT) € ${(invoice.totalCents / 100).toFixed(2)}</p>
    <p style="text-align:right">Amount Already Paid - € ${(invoice.paidAmountCents / 100).toFixed(2)}</p>
    <p style="text-align:right;font-size:18px">Balance To Be Paid € ${(invoice.unpaidCents / 100).toFixed(2)}</p>
  </body></html>`;
}

export function invoiceListHtml(company: string, invoices: ConsolidatedInvoice[]) {
  if (invoices.length === 0) {
    return invoiceHtml(company, {
      period: "NA",
      invoiceDate: "NA",
      invoiceNumber: "NA",
      dueDate: null,
      status: "Open",
      totalCents: 0,
      paidAmountCents: 0,
      unpaidCents: 0,
      paymentUrl: null,
      receiptUrl: null,
      paidAt: null,
      lines: [],
    });
  }
  return invoices.map((invoice) => invoiceHtml(company, invoice)).join("<hr />");
}
