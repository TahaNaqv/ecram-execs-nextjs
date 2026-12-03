import { connection, NextRequest, NextResponse } from "next/server";
import { and, eq, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getAdmin } from "@/lib/auth/session";
import { formatEuro } from "@/lib/admin/format";
import { buildBookingReceipt, type ReceiptBooking } from "@/lib/admin/financial-receipt";
import { emailAccessVerificationCode } from "@/lib/email";
import type { Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { publicOrigin } from "@/lib/mollie/origin";
import { vatSplit } from "@/lib/payments/charges";
import { withinLimit } from "@/lib/rate-limit";
import {
  MOCK_INVOICE_COOKIE,
  isMockMoneybirdBlocked,
  mockInvoiceVerificationCode,
  signMockInvoiceAccess,
  verifyMockInvoiceAccess,
  verifyMockInvoiceCode,
} from "@/lib/mollie/receipt";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_CACHE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate",
  "X-Robots-Tag": "noindex",
};

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

async function resolveInvoiceAndBooking(rawId: string) {
  const id = rawId.trim();
  if (!id) return null;

  const isUuid = UUID_RE.test(id);
  const invoiceCond = isUuid
    ? or(
        eq(schema.moneybirdInvoices.id, id),
        eq(schema.moneybirdInvoices.moneybirdId, id),
        eq(schema.moneybirdInvoices.reference, id),
        eq(schema.moneybirdInvoices.number, id),
      )
    : or(
        eq(schema.moneybirdInvoices.moneybirdId, id),
        eq(schema.moneybirdInvoices.reference, id),
        eq(schema.moneybirdInvoices.number, id),
      );

  const [invoice] = await db.select().from(schema.moneybirdInvoices).where(invoiceCond).limit(1);

  let booking: typeof schema.quoteRequests.$inferSelect | null = null;
  if (invoice?.requestId && UUID_RE.test(invoice.requestId)) {
    const [found] = await db
      .select()
      .from(schema.quoteRequests)
      .where(eq(schema.quoteRequests.id, invoice.requestId))
      .limit(1);
    booking = found ?? null;
  }

  if (!booking && !invoice) {
    const bookingCond = isUuid
      ? or(eq(schema.quoteRequests.id, id), eq(schema.quoteRequests.reference, id))
      : eq(schema.quoteRequests.reference, id);
    const [found] = await db.select().from(schema.quoteRequests).where(bookingCond).limit(1);
    booking = found ?? null;
  }

  if (!booking) return null;
  const scopeKey = invoice?.id ?? invoice?.moneybirdId ?? booking.id;
  return { invoice: invoice ?? null, booking, scopeKey };
}

function renderCodeGate(id: string, sent: boolean, error: string | null): string {
  const safeId = esc(id);
  const statusLine = error
    ? `<p id="msg" class="msg err">${esc(error)}</p>`
    : sent
      ? `<p id="msg" class="msg ok">A 6-digit access code has been sent to the booking email address.</p>`
      : `<p id="msg" class="msg"></p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Invoice Verification · Moneybird Mock</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #f3f4f6; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 28px; box-shadow: 0 2px 10px rgba(0,0,0,0.06); }
    .title { font-size: 18px; font-weight: 700; color: #111827; }
    .sub { margin-top: 8px; font-size: 14px; color: #4b5563; line-height: 1.5; }
    form { margin-top: 18px; display: flex; flex-direction: column; gap: 10px; }
    input[name="code"] { padding: 12px; font-size: 18px; letter-spacing: 0.3em; text-align: center; font-family: ui-monospace, Consolas, monospace; border: 1px solid #d1d5db; border-radius: 8px; }
    button { cursor: pointer; padding: 10px 14px; border-radius: 8px; font-size: 14px; font-weight: 600; border: 1px solid #1d70b8; background: #1d70b8; color: #fff; }
    button.secondary { background: #fff; color: #1d70b8; border-color: #d1d5db; }
    .msg { margin-top: 12px; font-size: 13px; min-height: 18px; }
    .msg.err { color: #b91c1c; }
    .msg.ok { color: #047857; }
  </style>
</head>
<body>
  <div class="card">
    <div class="title">Enter the access code to view the invoice</div>
    <p class="sub">To protect customer privacy, enter the 6-digit verification code sent to your email address.</p>
    ${statusLine}
    <form id="verify-form" method="post" action="/api/mock/moneybird/invoice">
      <input type="hidden" name="id" value="${safeId}" />
      <input type="hidden" name="action" value="verify" />
      <input id="code-input" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required />
      <button type="submit">Unlock Invoice</button>
    </form>
    <form id="send-form" method="post" action="/api/mock/moneybird/invoice" style="margin-top: 10px;">
      <input type="hidden" name="id" value="${safeId}" />
      <input type="hidden" name="action" value="send" />
      <button type="submit" class="secondary">Send access code by email</button>
    </form>
  </div>
  <script>
    const msg = document.getElementById('msg');
    document.getElementById('verify-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('code-input').value.trim();
      const res = await fetch('/api/mock/moneybird/invoice', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept': 'application/json' },
        body: JSON.stringify({ id: ${JSON.stringify(id)}, action: 'verify', code }),
      });
      if (res.ok) {
        window.location.href = '/api/mock/moneybird/invoice?id=' + encodeURIComponent(${JSON.stringify(id)});
        return;
      }
      const data = await res.json().catch(() => ({}));
      msg.className = 'msg err';
      msg.textContent = typeof data.error === 'string' ? data.error : 'Invalid access code.';
    });
    document.getElementById('send-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await fetch('/api/mock/moneybird/invoice', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept': 'application/json' },
        body: JSON.stringify({ id: ${JSON.stringify(id)}, action: 'send' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        msg.className = 'msg ok';
        msg.textContent = 'Access code sent to your email.';
      } else {
        msg.className = 'msg err';
        msg.textContent = typeof data.error === 'string' ? data.error : 'Could not send access code.';
      }
    });
  </script>
</body>
</html>`;
}

export async function GET(request: NextRequest) {
  await connection();
  try {
    const origin = (await publicOrigin()) ?? new URL(request.url).origin;
    if (isMockMoneybirdBlocked(origin)) {
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_CACHE_HEADERS });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim() ?? "";
    const wantPdf =
      searchParams.get("pdf") === "1" || searchParams.get("format") === "pdf" || searchParams.get("download") === "1";
    const forceCustomerView = searchParams.get("view") === "customer";

    if (!id) {
      return NextResponse.json({ error: "Missing invoice id." }, { status: 400, headers: NO_CACHE_HEADERS });
    }

    const found = await resolveInvoiceAndBooking(id);
    if (!found) {
      return NextResponse.json({ error: "Invoice not found." }, { status: 404, headers: NO_CACHE_HEADERS });
    }

    const { invoice, booking, scopeKey } = found;
    const admin = await getAdmin();
    const cookie = request.cookies.get(MOCK_INVOICE_COOKIE)?.value;
    const authorized = (!forceCustomerView && Boolean(admin)) || verifyMockInvoiceAccess(cookie, booking.id, scopeKey);

    if (!authorized) {
      const wantsJson = wantPdf || request.headers.get("accept")?.includes("application/json");
      if (wantsJson) {
        return NextResponse.json({ error: "Access code required." }, { status: 401, headers: NO_CACHE_HEADERS });
      }
      const sent = searchParams.get("sent") === "1";
      const err = searchParams.get("err") === "invalid" ? "Invalid or expired access code." : null;
      return new NextResponse(renderCodeGate(id, sent, err), {
        status: 401,
        headers: { ...NO_CACHE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
      });
    }

    const charges = await db
      .select()
      .from(schema.bookingCharges)
      .where(and(eq(schema.bookingCharges.requestId, booking.id), eq(schema.bookingCharges.status, "active")));

    const isDutch = booking.locale === "nl";
    const receiptLocale: Locale = isDutch ? "nl" : "en";

    if (wantPdf) {
      const dict = await getDictionary(receiptLocale);
      const receiptInput: ReceiptBooking = {
        reference: booking.reference,
        name: booking.name,
        email: booking.email,
        phone: booking.phone,
        collection: booking.collection,
        destination: booking.destination,
        destinations: booking.destinations,
        pickupAt: booking.pickupAt,
        createdAt: booking.createdAt,
        vehicle: booking.vehicle,
        vehicles: booking.vehicles,
        quotedAmount: booking.quotedAmount,
        priceEstimate: booking.priceEstimate,
        service: booking.service,
        durationHours: booking.durationHours,
        entity: booking.entity,
        itinerary: booking.itinerary,
        passengers: booking.passengers,
        luggage: booking.luggage,
        handLuggage: booking.handLuggage,
        charges: charges.map((c) => ({
          description: c.description,
          amountCents: c.amountCents,
          vatBasisPoints: c.vatBasisPoints,
        })),
      };

      const pdfBytes = buildBookingReceipt(
        receiptInput,
        {
          status: dict.admin.statuses[booking.status] ?? booking.status,
          service: dict.services[booking.service] ?? booking.service,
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
          bookingWords: {
            guestOne: dict.booking.guestOne,
            guestMany: dict.booking.guestMany,
            bagOne: dict.booking.bagOne,
            bagMany: dict.booking.bagMany,
            bagSplit: dict.booking.bagSplit,
          },
        },
        receiptLocale,
      );

      const safeRef = (invoice?.number || booking.reference).replace(/[^A-Za-z0-9-]/g, "") || "invoice";
      return new Response(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          ...NO_CACHE_HEADERS,
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="ecram-execs-${safeRef}.pdf"`,
        },
      });
    }

    const estimateCents =
      booking.priceEstimate && typeof (booking.priceEstimate as { total?: unknown }).total === "number"
        ? Math.round(Number((booking.priceEstimate as { total: number }).total))
        : 0;
    const quotedCents = booking.quotedAmount ? Math.round(Number(booking.quotedAmount) * 100) : 0;
    const bookingCents = quotedCents || estimateCents;
    const stored = typeof invoice?.totalCents === "number" && invoice.totalCents > 0 ? invoice.totalCents : 0;
    const refKey = `${invoice?.reference ?? ""} ${invoice?.number ?? ""} ${booking.reference ?? ""}`;
    const matchedCharge = invoice
      ? charges.find(
          (c) =>
            (c.moneybirdId && (c.moneybirdId === invoice.moneybirdId || c.moneybirdId === invoice.id)) ||
            `${booking.reference}-CP`.toUpperCase() === (invoice.reference ?? "").slice(0, booking.reference.length + 3).toUpperCase(),
        )
      : undefined;
    const partialInvoice = /-(FEE|CP\d+)\b/i.test(refKey) || Boolean(matchedCharge);
    const invoiceTotalCents = partialInvoice && stored > 0 ? stored : bookingCents || stored || 0;
    const unpaidRaw = typeof invoice?.unpaidCents === "number" && invoice.unpaidCents >= 0 ? invoice.unpaidCents : null;
    const unpaid =
      unpaidRaw != null && !(unpaidRaw === stored && bookingCents > stored && !partialInvoice) ? unpaidRaw : invoiceTotalCents;
    const dueCents = Math.min(Math.max(0, unpaid), invoiceTotalCents);
    const invoiceNumber = (invoice?.number || booking.reference).trim();
    const totalFormatted = formatEuro((invoiceTotalCents / 100).toFixed(2));
    const dueFormatted = formatEuro((dueCents / 100).toFixed(2));
    const downloadPdfUrl = `/api/mock/moneybird/invoice?id=${encodeURIComponent(id)}&pdf=1`;
    const backUrl = admin ? `/admin/requests/${booking.id}` : "#";

    const balanceCharges = charges.filter((c) => !partialInvoice && c.billing === "balance");
    const balanceChargesCents = balanceCharges.reduce((s, c) => s + c.amountCents, 0);
    const baseCents = Math.max(0, invoiceTotalCents - balanceChargesCents);

    let lineRowsHtml = "";
    if (matchedCharge) {
      const split = vatSplit(matchedCharge.amountCents, matchedCharge.vatBasisPoints);
      const ratePct = Math.round(matchedCharge.vatBasisPoints / 100);
      lineRowsHtml = `
        <tr>
          <td>
            <strong>${esc(matchedCharge.description)}</strong>
            <div style="font-size:12px;color:#6b7280;margin-top:2px;">
              Net ${esc(formatEuro((split.netCents / 100).toFixed(2)))} + ${ratePct}% VAT ${esc(formatEuro((split.vatCents / 100).toFixed(2)))}
            </div>
          </td>
          <td class="num">${ratePct}%</td>
          <td class="num">${esc(formatEuro((invoiceTotalCents / 100).toFixed(2)))}</td>
        </tr>`;
    } else {
      lineRowsHtml = `
        <tr>
          <td>
            <strong>Executive Chauffeur Service</strong>
            <div style="font-size:12px;color:#6b7280;margin-top:2px;">
              ${esc(booking.collection || "Amsterdam")} → ${esc(booking.destination || (booking.durationHours ? `${booking.durationHours} hours as directed` : "Destination"))}
            </div>
          </td>
          <td class="num">9%</td>
          <td class="num">${esc(formatEuro((baseCents / 100).toFixed(2)))}</td>
        </tr>
        ${balanceCharges
          .map((c) => {
            const split = vatSplit(c.amountCents, c.vatBasisPoints);
            const ratePct = Math.round(c.vatBasisPoints / 100);
            return `<tr>
              <td>
                <strong>${esc(c.description)}</strong>
                <div style="font-size:12px;color:#6b7280;margin-top:2px;">
                  Net ${esc(formatEuro((split.netCents / 100).toFixed(2)))} + ${ratePct}% VAT ${esc(formatEuro((split.vatCents / 100).toFixed(2)))}
                </div>
              </td>
              <td class="num">${ratePct}%</td>
              <td class="num">${esc(formatEuro((c.amountCents / 100).toFixed(2)))}</td>
            </tr>`;
          })
          .join("")}`;
    }

    const labels = isDutch
      ? {
          allInvoices: "Alle facturen",
          download: "Downloaden",
          invoice: "Factuur",
          billedTo: "Gefactureerd aan",
          date: "Factuurdatum",
          due: "Vervaldatum",
          description: "Omschrijving",
          vat: "Btw",
          amount: "Bedrag",
          total: "Totaal",
          totalDue: "Totaal te betalen",
          terms: `We verzoeken u vriendelijk het bovenstaande bedrag van ${dueFormatted} voor de vervaldatum te voldoen onder vermelding van ${invoiceNumber}.`,
        }
      : {
          allInvoices: "All invoices",
          download: "Download",
          invoice: "Invoice",
          billedTo: "Billed to",
          date: "Invoice date",
          due: "Due date",
          description: "Description",
          vat: "VAT",
          amount: "Amount",
          total: "Total",
          totalDue: "Total due",
          terms: `We kindly request you to pay ${dueFormatted} before the due date stating reference ${invoiceNumber}.`,
        };

    const html = `<!DOCTYPE html>
<html lang="${isDutch ? "nl" : "en"}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(labels.invoice)} ${esc(invoiceNumber)} · Moneybird</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #f3f4f6; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; padding: 24px 16px; }
    .top-nav { max-width: 760px; margin: 0 auto 16px; display: flex; justify-content: space-between; align-items: center; }
    .back-link { color: #374151; text-decoration: none; font-size: 14px; font-weight: 500; }
    .download-btn { padding: 8px 14px; background: #1d70b8; color: #fff; text-decoration: none; border-radius: 8px; font-size: 13px; font-weight: 600; }
    .invoice-card { max-width: 760px; margin: 0 auto; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 32px; box-shadow: 0 2px 10px rgba(0,0,0,0.05); }
    .invoice-title { font-size: 22px; font-weight: 700; margin-bottom: 20px; }
    .party-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; font-size: 14px; }
    .party-col h4 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; margin-bottom: 6px; }
    .meta-row { font-size: 14px; margin-bottom: 4px; color: #374151; }
    .items-table { width: 100%; border-collapse: collapse; margin: 20px 0; }
    .items-table th { text-align: left; font-size: 12px; text-transform: uppercase; color: #6b7280; padding: 10px 0; border-bottom: 1px solid #e5e7eb; }
    .items-table td { padding: 14px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .totals-box { margin-left: auto; width: 260px; border-top: 2px solid #111827; padding-top: 12px; }
    .total-row { display: flex; justify-content: space-between; font-size: 14px; padding: 4px 0; }
    .total-row.grand { font-size: 16px; font-weight: 700; border-top: 1px solid #e5e7eb; margin-top: 8px; padding-top: 8px; }
    .terms-text { margin-top: 24px; padding: 14px 16px; background: #f9fafb; border-radius: 8px; font-size: 13px; color: #4b5563; border: 1px solid #f3f4f6; }
  </style>
</head>
<body>
  <div class="top-nav">
    ${admin ? `<a href="${esc(backUrl)}" class="back-link">${esc(labels.allInvoices)}</a>` : `<span></span>`}
    <a href="${esc(downloadPdfUrl)}" target="_blank" class="download-btn">${esc(labels.download)}</a>
  </div>
  <div class="invoice-card">
    <div class="invoice-title">${esc(labels.invoice)} ${esc(invoiceNumber)}</div>
    <div class="party-grid">
      <div class="party-col">
        <h4>Ecram Execs B.V.</h4>
        <p>Keizersgracht 482<br>1016 GD Amsterdam</p>
      </div>
      <div class="party-col">
        <h4>${esc(labels.billedTo)}</h4>
        <p><strong>${esc(booking.name)}</strong><br>${esc(booking.email)}${booking.phone ? `<br>${esc(booking.phone)}` : ""}</p>
      </div>
    </div>
    <div style="margin-bottom:24px;">
      <div class="meta-row"><span>${esc(labels.invoice)}:</span> <strong>${esc(invoiceNumber)}</strong></div>
      <div class="meta-row"><span>${esc(labels.date)}:</span> <strong>${esc(new Date().toLocaleDateString(isDutch ? "nl-NL" : "en-GB"))}</strong></div>
      <div class="meta-row"><span>${esc(labels.due)}:</span> <strong>${esc(new Date(Date.now() + 30 * 86400000).toLocaleDateString(isDutch ? "nl-NL" : "en-GB"))}</strong></div>
      <div class="meta-row"><span>Reference:</span> <strong>${esc(invoice?.reference || booking.reference)}</strong></div>
    </div>
    <table class="items-table">
      <thead>
        <tr>
          <th>${esc(labels.description)}</th>
          <th class="num">${esc(labels.vat)}</th>
          <th class="num">${esc(labels.amount)}</th>
        </tr>
      </thead>
      <tbody>
        ${lineRowsHtml}
      </tbody>
    </table>
    <div class="totals-box">
      <div class="total-row"><span>${esc(labels.total)}:</span> <span>${esc(totalFormatted)}</span></div>
      <div class="total-row grand"><span>${esc(labels.totalDue)}:</span> <span>${esc(dueFormatted)}</span></div>
    </div>
    <div class="terms-text">${esc(labels.terms)}</div>
  </div>
</body>
</html>`;

    return new NextResponse(html, {
      status: 200,
      headers: { ...NO_CACHE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "digest" in err && (err as { digest: string }).digest === "NEXT_PRERENDER_INTERRUPTED") {
      throw err;
    }
    console.error("[mock/moneybird/invoice] unhandled error", err);
    return NextResponse.json({ error: "Failed to load invoice." }, { status: 500, headers: NO_CACHE_HEADERS });
  }
}

export async function POST(request: NextRequest) {
  await connection();
  const isJson = request.headers.get("content-type")?.includes("application/json") ?? false;
  try {
    const origin = (await publicOrigin()) ?? new URL(request.url).origin;
    if (isMockMoneybirdBlocked(origin)) {
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_CACHE_HEADERS });
    }

    let id = "";
    let action = "verify";
    let code = "";
    if (isJson) {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      id = typeof body.id === "string" ? body.id.trim() : "";
      action = typeof body.action === "string" ? body.action.trim() : "verify";
      code = typeof body.code === "string" ? body.code.trim() : "";
    } else {
      const form = await request.formData();
      id = String(form.get("id") ?? "").trim();
      action = String(form.get("action") ?? "verify").trim();
      code = String(form.get("code") ?? "").trim();
    }

    if (!id) {
      return NextResponse.json({ error: "Missing invoice id." }, { status: 400, headers: NO_CACHE_HEADERS });
    }

    const found = await resolveInvoiceAndBooking(id);
    if (!found) {
      return NextResponse.json({ error: "Invoice not found." }, { status: 404, headers: NO_CACHE_HEADERS });
    }

    const { invoice, booking, scopeKey } = found;

    if (action === "send") {
      if (!withinLimit(`mock-mb-send:${scopeKey}`, 5, 10 * 60_000)) {
        return NextResponse.json({ error: "Too many code requests. Please wait a few minutes." }, { status: 429, headers: NO_CACHE_HEADERS });
      }
      const expectedCode = mockInvoiceVerificationCode(booking.id, scopeKey);
      const sent = await emailAccessVerificationCode({
        to: booking.email,
        name: booking.name,
        reference: invoice?.number || booking.reference,
        code: expectedCode,
        kind: "invoice",
      });
      if (!sent) {
        return NextResponse.json({ error: "Could not send access code." }, { status: 500, headers: NO_CACHE_HEADERS });
      }
      if (!isJson) {
        return NextResponse.redirect(new URL(`/api/mock/moneybird/invoice?id=${encodeURIComponent(id)}&sent=1`, request.url), { status: 303 });
      }
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_CACHE_HEADERS });
    }

    if (!withinLimit(`mock-mb-verify:${scopeKey}`, 10, 15 * 60_000)) {
      return NextResponse.json({ error: "Too many attempts. Try again later." }, { status: 429, headers: NO_CACHE_HEADERS });
    }

    if (!verifyMockInvoiceCode(code, booking.id, scopeKey)) {
      if (!isJson) {
        return NextResponse.redirect(new URL(`/api/mock/moneybird/invoice?id=${encodeURIComponent(id)}&err=invalid`, request.url), { status: 303 });
      }
      return NextResponse.json({ error: "Invalid access code." }, { status: 401, headers: NO_CACHE_HEADERS });
    }

    const token = signMockInvoiceAccess(booking.id, scopeKey);
    const res = isJson
      ? NextResponse.json({ ok: true }, { status: 200, headers: NO_CACHE_HEADERS })
      : NextResponse.redirect(new URL(`/api/mock/moneybird/invoice?id=${encodeURIComponent(id)}`, request.url), { status: 303 });

    res.cookies.set(MOCK_INVOICE_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/mock/moneybird/invoice",
      maxAge: 24 * 60 * 60,
    });
    return res;
  } catch (err: unknown) {
    if (err && typeof err === "object" && "digest" in err && (err as { digest: string }).digest === "NEXT_PRERENDER_INTERRUPTED") {
      throw err;
    }
    console.error("[mock/moneybird/invoice] POST failed", err);
    return NextResponse.json({ error: "Failed to verify access." }, { status: 500, headers: NO_CACHE_HEADERS });
  }
}
