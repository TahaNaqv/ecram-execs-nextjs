import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { startReceiptPayment } from "@/lib/corporate/receipt-payment";
import { consolidatedInvoiceFor, invoiceDueDate, periodIssueDate } from "@/lib/corporate/portal-invoices";
import { corporatePaymentTerms } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { isMockMoneybirdBlocked } from "@/lib/mollie/receipt";
import { refreshOnReturn } from "@/lib/mollie/pay";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };

const esc = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

function euros(cents: number) {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);
}

async function loadPeriodReceipt(moneybirdId: string) {
  const [period] = await db
    .select()
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.moneybirdId, moneybirdId))
    .limit(1);
  if (!period?.number) return null;
  const [company] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, period.corporateAccountId))
    .limit(1);
  const issued = periodIssueDate(period.period);
  const consolidated = await consolidatedInvoiceFor(period.corporateAccountId, corporatePaymentTerms(company?.paymentTermsDays), period.period);
  const paid = period.state === "paid" || consolidated?.status === "Paid";
  return {
    invoice: {
      requestId: null as string | null,
      number: period.number,
      state: period.state,
      sentAt: period.sentAt,
      paidAt: paid ? period.paidAt ?? period.sentAt : null,
      unpaidCents: paid ? 0 : consolidated?.unpaidCents ?? period.totalCents,
      totalCents: consolidated?.totalCents ?? period.totalCents,
    },
    booking: { reference: period.reference, invoiceTermsDays: company?.paymentTermsDays ?? null, corporateContactId: period.corporateAccountId },
    issued: consolidated?.invoiceDate ?? issued,
    due: consolidated?.dueDate ?? invoiceDueDate(issued, company?.paymentTermsDays ?? null),
    paid,
    amountCents: paid ? (consolidated?.totalCents ?? period.totalCents ?? 0) : (consolidated?.unpaidCents ?? period.totalCents ?? 0),
  };
}

async function loadReceipt(moneybirdId: string) {
  const [invoice] = await db
    .select()
    .from(schema.moneybirdInvoices)
    .where(and(eq(schema.moneybirdInvoices.moneybirdId, moneybirdId), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)))
    .limit(1);
  if (!invoice) return loadPeriodReceipt(moneybirdId);
  if (!invoice.number) return null;
  if (!invoice.requestId) return loadPeriodReceipt(moneybirdId);
  const [booking] = await db
    .select({
      reference: schema.quoteRequests.reference,
      invoiceTermsDays: schema.quoteRequests.invoiceTermsDays,
      corporateContactId: schema.quoteRequests.corporateContactId,
    })
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, invoice.requestId))
    .limit(1);
  if (!booking) return null;
  const [company] = booking.corporateContactId
    ? await db
        .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
        .from(schema.corporateContacts)
        .where(eq(schema.corporateContacts.id, booking.corporateContactId))
        .limit(1)
    : [];
  const issued = invoice.sentAt ? invoice.sentAt.toISOString().slice(0, 10) : null;
  const paid = invoice.state === "paid" || Boolean(invoice.paidAt) || (invoice.unpaidCents ?? invoice.totalCents ?? 0) <= 0;
  return {
    invoice,
    booking,
    issued,
    due: issued ? invoiceDueDate(issued, company?.paymentTermsDays ?? booking.invoiceTermsDays) : null,
    paid,
    amountCents: invoice.unpaidCents ?? invoice.totalCents ?? 0,
  };
}

function receiptPage(input: {
  id: string;
  number: string;
  reference: string;
  issued: string | null;
  due: string | null;
  amountCents: number;
  paid: boolean;
  error: string | null;
}) {
  const pay = input.paid
    ? `<p class="paid">This invoice is paid.</p>`
    : `<form method="post" action="/api/moneybird/external/${encodeURIComponent(input.id)}/sales_invoice">
        <button type="submit">Pay invoice</button>
      </form>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Invoice ${esc(input.number)}</title>
  <style>
    body { margin: 0; background: #f4f1ea; color: #0A1638; font: 16px/1.45 Georgia, serif; }
    main { max-width: 640px; margin: 48px auto; background: #fff; border: 1px solid #e4e0d6; padding: 32px; }
    p.brand { margin: 0; letter-spacing: .2em; font: 600 11px/1 sans-serif; text-transform: uppercase; color: #8a7340; }
    h1 { margin: 12px 0 0; font-size: 28px; font-weight: 500; }
    dl { display: grid; grid-template-columns: 140px 1fr; gap: 8px 16px; margin: 28px 0; }
    dt { font: 600 11px/1.4 sans-serif; letter-spacing: .12em; text-transform: uppercase; color: #5c6784; }
    dd { margin: 0; }
    .amount { font-size: 28px; }
    button { border: 0; background: #0A1638; color: #fff; padding: 12px 18px; font: 600 12px/1 sans-serif; letter-spacing: .16em; text-transform: uppercase; cursor: pointer; }
    .paid { color: #0A1638; }
    .err { color: #9b1c1c; }
  </style>
</head>
<body>
  <main>
    <p class="brand">Moneybird invoice</p>
    <h1>${esc(input.number)}</h1>
    <dl>
      <dt>Reference</dt><dd>${esc(input.reference)}</dd>
      <dt>Issue date</dt><dd>${esc(input.issued ?? "—")}</dd>
      <dt>Due date</dt><dd>${esc(input.due ?? "—")}</dd>
      <dt>Status</dt><dd>${input.paid ? "Paid" : "Open"}</dd>
      <dt>Amount</dt><dd class="amount">${esc(euros(input.amountCents))}</dd>
    </dl>
    ${input.error ? `<p class="err">${esc(input.error)}</p>` : ""}
    ${pay}
  </main>
</body>
</html>`;
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    if (isMockMoneybirdBlocked(new URL(request.url).origin)) return new Response("Not found", { status: 404, headers: NO_STORE });
    const { id } = await ctx.params;
    const moneybirdId = decodeURIComponent(id);
    const receipt = await loadReceipt(moneybirdId);
    if (!receipt) return new Response("Invoice not found", { status: 404, headers: NO_STORE });
    if (new URL(request.url).searchParams.get("returned") === "1" && receipt.invoice.requestId) {
      await refreshOnReturn(receipt.invoice.requestId);
    }
    const fresh = (await loadReceipt(moneybirdId)) ?? receipt;
    return new Response(
      receiptPage({
        id: moneybirdId,
        number: fresh.invoice.number ?? "",
        reference: fresh.booking.reference,
        issued: fresh.issued,
        due: fresh.due,
        amountCents: fresh.paid ? (fresh.invoice.totalCents ?? fresh.amountCents) : fresh.amountCents,
        paid: fresh.paid,
        error: null,
      }),
      { headers: { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" } },
    );
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[moneybird] receipt failed", err);
    return new Response("Receipt could not be opened", { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    if (isMockMoneybirdBlocked(new URL(request.url).origin)) return new Response("Not found", { status: 404, headers: NO_STORE });
    const { id } = await ctx.params;
    const started = await startReceiptPayment(decodeURIComponent(id));
    if ("url" in started) return Response.redirect(started.url, 303);
    const receipt = await loadReceipt(decodeURIComponent(id));
    if (!receipt) return new Response("Invoice not found", { status: 404, headers: NO_STORE });
    return new Response(
      receiptPage({
        id: decodeURIComponent(id),
        number: receipt.invoice.number ?? "",
        reference: receipt.booking.reference,
        issued: receipt.issued,
        due: receipt.due,
        amountCents: receipt.amountCents,
        paid: receipt.paid,
        error: started.error,
      }),
      { status: started.status, headers: { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" } },
    );
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[moneybird] receipt payment failed", err);
    return new Response("Payment could not be started", { status: 500, headers: NO_STORE });
  }
}
