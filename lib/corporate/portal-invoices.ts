import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { partnerOwns } from "./bookings";
import { requireCompanyAdmin } from "./portal-session";

export type ConsolidatedInvoice = {
  period: string;
  invoiceDate: string;
  invoiceNumber: string;
  dueDate: string | null;
  status: "Open" | "Paid";
  totalCents: number;
  lines: { reference: string; pickupAt: string | null; route: string; amountCents: number; paid: boolean }[];
};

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

/** Monthly consolidated invoices for one company, built from that company's own bookings. */
export async function listConsolidatedInvoicesFor(contactId: string, paymentTermsDays: 3 | 7 | null): Promise<ConsolidatedInvoice[]> {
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
    })
    .from(schema.quoteRequests)
    .where(and(partnerOwns(contactId), inArray(schema.quoteRequests.status, ["confirmed", "paid", "completed"])))
    .orderBy(desc(schema.quoteRequests.createdAt));
  if (bookings.length === 0) return [];

  const invoices = await db
    .select({
      requestId: schema.moneybirdInvoices.requestId,
      state: schema.moneybirdInvoices.state,
      sentAt: schema.moneybirdInvoices.sentAt,
      paidAt: schema.moneybirdInvoices.paidAt,
      totalCents: schema.moneybirdInvoices.totalCents,
      number: schema.moneybirdInvoices.number,
    })
    .from(schema.moneybirdInvoices)
    .where(and(inArray(schema.moneybirdInvoices.requestId, bookings.map((row) => row.id)), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)));

  const byRequest = new Map(invoices.flatMap((row) => (row.requestId ? [[row.requestId, row] as const] : [])));
  const groups = new Map<string, ConsolidatedInvoice["lines"]>();
  const sent = new Map<string, string>();
  const numbers = new Map<string, Set<string>>();

  for (const booking of bookings) {
    const invoice = byRequest.get(booking.id);
    const period = monthOf(invoice?.sentAt ?? booking.pickupAt ?? booking.createdAt);
    if (!period) continue;
    const euros = bookingTotalEuros(booking);
    const amountCents = invoice?.totalCents ?? (euros ? Math.round(Number(euros) * 100) : 0);
    const paid = invoice ? invoice.state === "paid" || Boolean(invoice.paidAt) : booking.paymentStatus === "PAID";
    const lines = groups.get(period) ?? [];
    lines.push({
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
  }

  const terms = paymentTermsDays;
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([period, lines]) => {
      const invoiceDate = sent.get(period) ?? lastDay(period);
      const issued = [...(numbers.get(period) ?? [])];
      return {
        period,
        invoiceDate,
        invoiceNumber: issued.length === 1 ? issued[0] : `C-${period.replace("-", "")}`,
        dueDate: terms ? addDays(invoiceDate, terms) : null,
        status: lines.every((line) => line.paid) ? "Paid" : "Open",
        totalCents: lines.reduce((sum, line) => sum + line.amountCents, 0),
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

export async function consolidatedInvoiceFor(contactId: string, paymentTermsDays: 3 | 7 | null, period: string) {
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

export function invoiceHtml(company: string, invoice: ConsolidatedInvoice) {
  const esc = (value: string) => value.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch);
  const lines = invoice.lines
    .map((line) => `<tr><td>${esc(line.reference)}</td><td>${esc(line.pickupAt ?? "")}</td><td>${esc(line.route)}</td><td style="text-align:right">€ ${(line.amountCents / 100).toFixed(2)}</td></tr>`)
    .join("");
  return `<!doctype html><html><body style="font-family:Georgia,serif;color:#10224f;padding:32px">
    <p style="letter-spacing:3px;font-size:11px">ECRAM EXECS</p>
    <h1>Consolidated invoice ${esc(invoice.period)}</h1>
    <p>${esc(company)}</p>
    <p>Invoice date ${esc(invoice.invoiceDate)} · Due ${esc(invoice.dueDate ?? "—")} · ${esc(invoice.status)}</p>
    <table style="width:100%;border-collapse:collapse" border="1" cellpadding="6"><thead><tr><th>Reference</th><th>Pickup</th><th>Route</th><th>Amount</th></tr></thead><tbody>${lines}</tbody></table>
    <p style="text-align:right;font-size:18px">Total € ${(invoice.totalCents / 100).toFixed(2)}</p>
  </body></html>`;
}
