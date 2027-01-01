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
import { corporateBookingOnMonthlyInvoice, corporatePaymentTerms, requireCompanyAdmin, type CorporatePaymentTerms } from "./portal-session";
import { earliestOpenDue, lineBalance } from "./allocation";

export { isBillingPeriod };

/**
 * A company's booking is on the monthly statement when it is invoiced on a payment window. A booking paid at booking
 * (its company has no window, or it was made with a payment plan and no window) stays off it.
 */
function monthlyBooking(invoiceTermsDays: number | string | null | undefined, accountTerms: unknown, paymentPlan: unknown) {
  return corporateBookingOnMonthlyInvoice(invoiceTermsDays, accountTerms, true, paymentPlan);
}

/** One of the booking's own Moneybird invoices (the tax invoice), as the statement lists it. */
export type LineInvoice = {
  number: string | null;
  part: "full" | "booking_fee" | "rest";
  dueOn: string | null;
  totalCents: number;
  /** What this invoice still has open, less anything received online that Moneybird has not recorded yet. */
  unpaidCents: number;
};

/**
 * One month of a company's bookings: a statement of account, not an invoice. The tax invoices are each booking's own
 * Moneybird invoices (`lines[].invoices`); this only adds them up and lets the company pay what is open in one go.
 */
export type ConsolidatedInvoice = {
  period: string;
  /** Last day of the month the statement covers. */
  invoiceDate: string;
  /** The statement's number (S-YYYYMM-…). Not an invoice number. */
  invoiceNumber: string;
  /** The earliest due date among the month's invoices that are still open, or null when none is. */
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
  lines: {
    requestId: string;
    reference: string;
    pickupAt: string | null;
    route: string;
    /** Invoiced so far (the booking fee alone while the rest of the fare is not invoiced yet), or the booking's total without an invoice. */
    amountCents: number;
    unpaidCents: number;
    paid: boolean;
    status: string;
    invoices: LineInvoice[];
  }[];
};

/** A date 3 or 7 days after another (the local Moneybird stand-in uses it). A missing window counts as 3 days. */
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
  part: "full" | "booking_fee" | "rest";
  dueOn: string | null;
};

/** What Moneybird has as paid on one invoice row. */
function rowPaidCents(row: Pick<MoneybirdRow, "state" | "totalCents" | "unpaidCents">) {
  const total = wholeCents(row.totalCents ?? 0);
  if (row.state === "paid" || row.unpaidCents === 0) return total;
  return row.unpaidCents == null ? 0 : Math.max(0, total - wholeCents(row.unpaidCents));
}

/**
 * The booking's invoices as the statement lists them, the booking fee's first. `extraCents` is what was received online
 * beyond what Moneybird has recorded so far: it is taken off the open amounts in the order a payment settles them.
 */
function lineInvoices(rows: MoneybirdRow[], extraCents: number): LineInvoice[] {
  let extra = Math.max(0, extraCents);
  return [...rows]
    .sort((a, b) => Number(b.part === "booking_fee") - Number(a.part === "booking_fee"))
    .map((row) => {
      const total = wholeCents(row.totalCents ?? 0);
      const open = Math.max(0, total - rowPaidCents(row));
      const taken = Math.min(open, extra);
      extra -= taken;
      return { number: row.number, part: row.part, dueOn: row.dueOn, totalCents: total, unpaidCents: open - taken };
    });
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

/** Monthly statements for one company, built from that company's own bookings and their Moneybird invoices. */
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
      paymentPlan: schema.quoteRequests.paymentPlan,
    })
    .from(schema.quoteRequests)
    .where(and(partnerOwns(contactId), inArray(schema.quoteRequests.status, ["confirmed", "paid", "completed"])))
    .orderBy(desc(schema.quoteRequests.createdAt));
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays, kvkNumber: schema.corporateContacts.kvkNumber })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  // The account's own value counts, also when it is null (terms withdrawn): the caller's copy only stands in for a missing row
  const accountTerms = contact ? contact.paymentTermsDays : paymentTermsDays;
  const individuallyPaid = await individuallyPaidBookings(bookings.map((row) => row.id));
  const creditBookings = bookings.filter((row) => monthlyBooking(row.invoiceTermsDays, accountTerms, row.paymentPlan) && !individuallyPaid.has(row.id));
  if (creditBookings.length === 0) return [];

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
        part: schema.moneybirdInvoices.part,
        dueOn: schema.moneybirdInvoices.dueOn,
      })
      .from(schema.moneybirdInvoices)
      .where(and(inArray(schema.moneybirdInvoices.requestId, creditBookings.map((row) => row.id)), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)));
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] could not read the bookings' invoices", err);
    invoices = [];
  }

  await attachHostedReceipts(invoices);
  const rowsByRequest = new Map<string, MoneybirdRow[]>();
  for (const row of invoices) {
    if (!row.requestId) continue;
    rowsByRequest.set(row.requestId, [...(rowsByRequest.get(row.requestId) ?? []), row]);
  }
  const paidAtByRequest = new Map<string, Date>();
  const paidCentsByRequest = new Map<string, number>();
  const hasPayments = new Set<string>();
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
      hasPayments.add(row.requestId);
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
    const rows = (rowsByRequest.get(booking.id) ?? []).filter((row) => row.totalCents != null);
    const period = monthOf(booking.pickupAt ?? booking.createdAt);
    if (!period) continue;
    const euros = bookingTotalEuros(booking);
    // What is invoiced so far. The rest of a far-ahead ride's fare joins the line when its invoice is made.
    const amountCents = rows.length > 0 ? rows.reduce((sum, row) => sum + wholeCents(row.totalCents ?? 0), 0) : euros ? Math.round(Number(euros) * 100) : 0;
    const moneybirdPaid = rows.reduce((sum, row) => sum + rowPaidCents(row), 0);
    const payments = paidCentsByRequest.get(booking.id) ?? 0;
    const flaggedPaid = booking.status === "paid" || String(booking.paymentStatus ?? "").toUpperCase() === "PAID";
    const { unpaidCents } = lineBalance({
      amountCents,
      flaggedPaid,
      paymentsCents: payments,
      moneybirdPaidCents: moneybirdPaid,
      hasPayments: hasPayments.has(booking.id),
      hasInvoices: rows.length > 0,
    });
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
      invoices: lineInvoices(rows, payments - moneybirdPaid),
    });
    groups.set(period, lines);
    const invoicePaidAt = rows
      .map((row) => row.paidAt)
      .filter((value): value is Date => value instanceof Date)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    settledAt.set(booking.id, paidAtByRequest.get(booking.id) ?? invoicePaidAt ?? booking.createdAt);
  }

  const saved = await db
    .select({ period: schema.corporatePeriodInvoices.period, paidAt: schema.corporatePeriodInvoices.paidAt })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, contactId))
    .catch((err) => {
      rethrowControlFlow(err);
      console.error("[corporate] could not read the stored month rows", err);
      return [] as { period: string; paidAt: Date | null }[];
    });
  const invoicesOut: ConsolidatedInvoice[] = [];

  for (const [month, lines] of groups) {
    const monthRows = saved.filter((row) => billingMonth(row.period) === month);
    const totalCents = lines.reduce((sum, line) => sum + wholeCents(line.amountCents), 0);
    const unpaidCents = Math.max(0, lines.reduce((sum, line) => sum + wholeCents(line.unpaidCents), 0));
    const paidAmountCents = Math.max(0, totalCents - unpaidCents);
    const status = unpaidCents > 0 ? "Open" : "Paid";
    const paidAt = monthRows
      .map((row) => row.paidAt)
      .filter((value): value is Date => value instanceof Date)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    invoicesOut.push({
      period: month,
      invoiceDate: periodIssueDate(month),
      invoiceNumber: periodInvoiceReference(contactId, month, contact?.kvkNumber),
      // Each invoice keeps its own due date. The month shows the first one still to come, never a date of its own.
      dueDate: earliestOpenDue(lines.filter((line) => line.unpaidCents > 0).flatMap((line) => line.invoices)),
      status,
      totalCents,
      paidAmountCents,
      unpaidCents,
      paymentUrl: null,
      receiptUrl: null,
      paidAt:
        status !== "Paid"
          ? null
          : paidAt
            ? paidAt.toISOString()
            : lines
                .map((line) => settledAt.get(line.requestId))
                .filter((value): value is Date => value instanceof Date)
                .sort((a, b) => b.getTime() - a.getTime())[0]
                ?.toISOString() ?? null,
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

export type SettlementBooking = { requestId: string; reference: string; unpaidCents: number; pickupAt?: string | null };

/**
 * What this month's "Pay now" may collect: every line that still has something open on its invoices. A booking marked
 * paid is not left out for that alone (a paid booking fee must not hide the rest of the fare invoiced later).
 */
export async function payableLinesForPeriod(contactId: string, paymentTermsDays: CorporatePaymentTerms | null, period: string): Promise<SettlementBooking[]> {
  const invoice = await consolidatedInvoiceFor(contactId, paymentTermsDays, period);
  if (!invoice || invoice.status !== "Open") return [];
  return invoice.lines
    .filter((line) => line.unpaidCents > 0 && line.status !== "cancelled")
    .map((line) => ({ requestId: line.requestId, reference: line.reference, unpaidCents: line.unpaidCents, pickupAt: line.pickupAt }));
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

/** One row per monthly statement, with the bookings and the Moneybird invoice numbers on it. */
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
    "Statement Number",
    "Period End",
    "Earliest Open Due Date",
    "Paid Date",
    "Status",
    "Booking References",
    "Invoice Numbers",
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
      invoice.dueDate ? csvDay(invoice.dueDate) : "NA",
      invoice.status === "Paid" ? csvDay(invoice.paidAt) : "NA",
      invoice.status === "Paid" ? "PAID" : "OPEN",
      references.join("; ") || "NA",
      [...new Set(invoice.lines.flatMap((line) => line.invoices.map((row) => row.number)).filter((value): value is string => Boolean(value)))].join("; ") || "NA",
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
