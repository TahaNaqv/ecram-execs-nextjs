import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { rethrowControlFlow } from "@/lib/errors/report";
import { getInvoiceUrl, isMockReceiptUrl, isMoneybirdLoginUrl, mockMoneybirdEnabled, mockReceiptUrl } from "@/lib/moneybird/config";
import { isMockMoneybirdId } from "@/lib/moneybird/live";
import { fromInvoice, getInvoice } from "@/lib/moneybird/sync";
import { partnerOwns } from "./bookings";
import { corporatePaymentTerms, requireCompanyAdmin, type CorporatePaymentTerms } from "./portal-session";

export type ConsolidatedInvoice = {
  period: string;
  invoiceDate: string;
  invoiceNumber: string;
  dueDate: string | null;
  status: "Open" | "Paid";
  totalCents: number;
  /** Hosted Moneybird receipt for the invoice in this period, where an open invoice can be paid. */
  paymentUrl: string | null;
  /** Same hosted receipt, kept after the invoice is paid so View Receipt can open it. */
  receiptUrl: string | null;
  paidAt: string | null;
  lines: { requestId: string; reference: string; pickupAt: string | null; route: string; amountCents: number; paid: boolean }[];
};

/** Payment terms are a due date, not a waiting period. Immediate (0) is due on the issue date. Unset company terms fall back to the booking's window, then 7. */
export function invoiceDueDate(issueDate: string, paymentTermsDays: number | string | null | undefined) {
  const days = corporatePaymentTerms(paymentTermsDays) ?? 7;
  return days === 0 ? issueDate : addDays(issueDate, days);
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

function monthOf(value: Date | string | null) {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}/.test(value) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(value)) return value.slice(0, 7);
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function addDays(isoDate: string, days: number) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function lastDay(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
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
        await db.update(schema.moneybirdInvoices).set({ ...patch, updatedAt: new Date() }).where(eq(schema.moneybirdInvoices.moneybirdId, invoice.moneybirdId));
      }
    } catch (err) {
      rethrowControlFlow(err);
      console.error("[corporate] could not read the hosted invoice link", err);
    }
  }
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
  if (bookings.length === 0) return [];

  type MoneybirdRow = {
    requestId: string | null;
    state: string;
    sentAt: Date | null;
    paidAt: Date | null;
    totalCents: number | null;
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
        number: schema.moneybirdInvoices.number,
        url: schema.moneybirdInvoices.url,
        paymentUrl: schema.moneybirdInvoices.paymentUrl,
        moneybirdId: schema.moneybirdInvoices.moneybirdId,
      })
      .from(schema.moneybirdInvoices)
      .where(and(inArray(schema.moneybirdInvoices.requestId, bookings.map((row) => row.id)), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)));
  } catch (err) {
    rethrowControlFlow(err);
    // A missing optional invoice column must not take the billing page or the PDF route down.
    console.error("[corporate] could not read invoice payment links", err);
    invoices = [];
  }

  await attachHostedReceipts(invoices);
  const byRequest = new Map(invoices.flatMap((row) => (row.requestId ? [[row.requestId, row] as const] : [])));
  const groups = new Map<string, ConsolidatedInvoice["lines"]>();
  const sent = new Map<string, string>();
  const numbers = new Map<string, Set<string>>();
  const payments = new Map<string, string>();

  for (const booking of bookings) {
    const invoice = byRequest.get(booking.id);
    const period = monthOf(invoice?.sentAt ?? booking.pickupAt ?? booking.createdAt);
    if (!period) continue;
    const euros = bookingTotalEuros(booking);
    const amountCents = invoice?.totalCents ?? (euros ? Math.round(Number(euros) * 100) : 0);
    const paid = invoice ? invoice.state === "paid" || Boolean(invoice.paidAt) : booking.paymentStatus === "PAID";
    const lines = groups.get(period) ?? [];
    lines.push({
      requestId: booking.id,
      reference: booking.reference,
      pickupAt: booking.pickupAt,
      route: [booking.collection, booking.destination].filter(Boolean).join(" → ") || "—",
      amountCents,
      paid,
    });
    groups.set(period, lines);
    if (invoice?.sentAt) {
      const day = invoice.sentAt.toISOString().slice(0, 10);
      const current = sent.get(period);
      if (!current || day > current) sent.set(period, day);
    }
    if (invoice?.number) {
      const set = numbers.get(period) ?? new Set<string>();
      set.add(invoice.number);
      numbers.set(period, set);
    }
    if (invoice) {
      const hosted = hostedPaymentUrl(getInvoiceUrl({ url: invoice.url, paymentUrl: invoice.paymentUrl, moneybirdId: invoice.moneybirdId }, { preferPayment: true }));
      if (hosted && (!paid || !payments.has(period))) payments.set(period, hosted);
    }
  }

  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  const bookingTerms = bookings.map((row) => corporatePaymentTerms(row.invoiceTermsDays)).find((days) => days != null) ?? null;
  const terms = corporatePaymentTerms(paymentTermsDays) ?? corporatePaymentTerms(contact?.paymentTermsDays) ?? bookingTerms ?? 7;
  const saved = await db
    .select({
      period: schema.corporatePeriodInvoices.period,
      url: schema.corporatePeriodInvoices.url,
      paymentUrl: schema.corporatePeriodInvoices.paymentUrl,
      moneybirdId: schema.corporatePeriodInvoices.moneybirdId,
      molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId,
      number: schema.corporatePeriodInvoices.number,
      state: schema.corporatePeriodInvoices.state,
      paidAt: schema.corporatePeriodInvoices.paidAt,
      sentAt: schema.corporatePeriodInvoices.sentAt,
    })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, contactId))
    .catch((err) => {
      rethrowControlFlow(err);
      console.error("[corporate] could not read consolidated Moneybird invoices", err);
      return [] as { period: string; url: string | null; paymentUrl: string | null; moneybirdId: string | null; molliePaymentId: string | null; number: string | null; state: string; paidAt: Date | null; sentAt: Date | null }[];
    });
  const savedByPeriod = new Map(saved.map((row) => [row.period, row]));
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([period, lines]) => {
      const stored = savedByPeriod.get(period);
      const invoiceDate = stored?.sentAt ? stored.sentAt.toISOString().slice(0, 10) : (sent.get(period) ?? lastDay(period));
      const issued = [...(numbers.get(period) ?? [])];
      const storedPaid = Boolean(stored && (stored.state === "paid" || stored.paidAt) && (stored.molliePaymentId || !isMockMoneybirdId(stored.moneybirdId) || !stored.moneybirdId));
      const status = storedPaid || lines.every((line) => line.paid) ? "Paid" : "Open";
      return {
        period,
        invoiceDate,
        invoiceNumber: stored?.number || (issued.length === 1 ? issued[0] : `C-${period.replace("-", "")}`),
        dueDate: invoiceDueDate(invoiceDate, terms),
        status,
        totalCents: lines.reduce((sum, line) => sum + line.amountCents, 0),
        paymentUrl: null,
        receiptUrl: null,
        paidAt: stored?.paidAt ? stored.paidAt.toISOString() : null,
        lines,
      };
    });
}

/** Monthly consolidated invoices for the signed-in company admin. */
export async function listConsolidatedInvoices(): Promise<ConsolidatedInvoice[]> {
  const admin = await requireCompanyAdmin();
  return listConsolidatedInvoicesFor(admin.id, admin.paymentTermsDays);
}

export async function consolidatedInvoice(period: string) {
  if (!/^\d{4}-\d{2}$/.test(period)) return null;
  const invoices = await listConsolidatedInvoices();
  return invoices.find((invoice) => invoice.period === period) ?? null;
}

export async function consolidatedInvoiceFor(contactId: string, paymentTermsDays: CorporatePaymentTerms | null, period: string) {
  if (!/^\d{4}-\d{2}$/.test(period)) return null;
  const invoices = await listConsolidatedInvoicesFor(contactId, paymentTermsDays);
  return invoices.find((invoice) => invoice.period === period) ?? null;
}

export function invoiceCsv(invoices: ConsolidatedInvoice[]) {
  const rows = [["Period", "Invoice date", "Due date", "Status", "Reference", "Pickup", "Route", "Amount EUR"]];
  for (const invoice of invoices) {
    for (const line of invoice.lines) {
      rows.push([
        invoice.period,
        invoice.invoiceDate,
        invoice.dueDate ?? "",
        invoice.status,
        line.reference,
        line.pickupAt ?? "",
        line.route,
        (line.amountCents / 100).toFixed(2),
      ]);
    }
  }
  return rows.map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(",")).join("\n");
}

export function invoiceHtml(
  company: string,
  invoice: ConsolidatedInvoice,
  vat?: { exclCents: number; vatLowCents: number; vatHighCents: number; inclCents: number },
) {
  const esc = (value: string) => value.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch);
  const lines = invoice.lines
    .map((line) => `<tr><td>${esc(line.reference)}</td><td>${esc(line.pickupAt ?? "")}</td><td>${esc(line.route)}</td><td style="text-align:right">€ ${(line.amountCents / 100).toFixed(2)}</td></tr>`)
    .join("");
  const vatBlock = vat
    ? `<p style="text-align:right">Excl. VAT € ${(vat.exclCents / 100).toFixed(2)}<br>VAT 9% € ${(vat.vatLowCents / 100).toFixed(2)}<br>VAT 21% € ${(vat.vatHighCents / 100).toFixed(2)}</p>`
    : "";
  return `<!doctype html><html><body style="font-family:Georgia,serif;color:#10224f;padding:32px">
    <p style="letter-spacing:3px;font-size:11px">ECRAM EXECS</p>
    <h1>${invoice.status === "Paid" ? "VAT Invoice &amp; Payment Receipt" : "Consolidated invoice"} ${esc(invoice.invoiceNumber)}</h1>
    <p>${esc(company)}</p>
    <p>Period ${esc(invoice.period)} · Invoice date ${esc(invoice.invoiceDate)} · Due ${esc(invoice.dueDate ?? "—")} · ${esc(invoice.status)}${invoice.paidAt ? ` · Paid ${esc(invoice.paidAt)}` : ""}</p>
    <table style="width:100%;border-collapse:collapse" border="1" cellpadding="6"><thead><tr><th>Reference</th><th>Pickup</th><th>Route</th><th>Amount</th></tr></thead><tbody>${lines}</tbody></table>
    ${vatBlock}
    <p style="text-align:right;font-size:18px">Total € ${(invoice.totalCents / 100).toFixed(2)}</p>
  </body></html>`;
}
