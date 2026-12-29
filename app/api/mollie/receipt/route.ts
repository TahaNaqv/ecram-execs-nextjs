import { connection, NextRequest, NextResponse } from "next/server";
import { isLegacySplit } from "@/lib/payments/schedule";
import { and, desc, eq, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getAdmin } from "@/lib/auth/session";
import { emailAccessVerificationCode } from "@/lib/email";
import {
  bookingReceiptBreakdown,
  buildBookingReceipt,
  buildPaymentReceipt,
  paymentReceiptBreakdown,
  type ReceiptBooking,
  type ReceiptCopy,
  type ReceiptPayment,
} from "@/lib/admin/financial-receipt";
import { formatEuro } from "@/lib/admin/format";
import type { Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { getGuestBooking } from "@/lib/quotes/guest";
import { withinLimit } from "@/lib/rate-limit";
import {
  MOLLIE_RECEIPT_COOKIE,
  receiptVerificationCode,
  signReceiptAccess,
  verifyReceiptAccess,
  verifyReceiptCode,
} from "@/lib/mollie/receipt";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_CACHE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate",
  "X-Robots-Tag": "noindex",
};

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

async function resolvePaymentAndBooking(rawId: string) {
  const id = rawId.trim();
  if (!id) return null;

  const cond = UUID_RE.test(id)
    ? or(eq(schema.payments.id, id), eq(schema.payments.mollieId, id))
    : eq(schema.payments.mollieId, id);

  const [payment] = await db.select().from(schema.payments).where(cond).limit(1);
  if (!payment?.requestId) return null;

  const [booking] = await db
    .select()
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, payment.requestId))
    .limit(1);

  if (!booking) return null;
  return { payment, booking };
}

function renderVerificationGate(id: string, sent: boolean, error: string | null): string {
  const safeId = esc(id);
  const statusLine = error
    ? `<p id="msg" class="msg err">${esc(error)}</p>`
    : sent
      ? `<p id="msg" class="msg ok">A 6-digit verification code has been sent to the booking email address.</p>`
      : `<p id="msg" class="msg"></p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Payment Receipt Verification · Ecram Execs</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #f4f4f5; color: #09090b; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #e4e4e7; border-radius: 14px; padding: 28px; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
    .brand { font-size: 11px; font-weight: 700; letter-spacing: 0.25em; text-transform: uppercase; color: #065f46; }
    h1 { margin-top: 10px; font-size: 20px; font-weight: 700; }
    .sub { margin-top: 8px; font-size: 14px; line-height: 1.5; color: #52525b; }
    form { margin-top: 18px; display: flex; flex-direction: column; gap: 12px; }
    input[name="code"] { width: 100%; padding: 12px 14px; font-size: 18px; letter-spacing: 0.3em; text-align: center; font-family: ui-monospace, Consolas, monospace; border: 1px solid #d4d4d8; border-radius: 10px; }
    button { cursor: pointer; border-radius: 10px; padding: 10px 14px; font-size: 14px; font-weight: 600; border: 1px solid #09090b; background: #09090b; color: #fff; }
    button.secondary { background: #fff; color: #09090b; border-color: #d4d4d8; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .msg { margin-top: 12px; font-size: 13px; min-height: 18px; }
    .msg.err { color: #b91c1c; }
    .msg.ok { color: #047857; }
  </style>
</head>
<body>
  <div class="card">
    <p class="brand">Ecram Execs</p>
    <h1>Verification Required</h1>
    <p class="sub">Enter the 6-digit verification code sent to your booking email address to view this payment receipt.</p>
    ${statusLine}
    <form id="verify-form" method="post" action="/api/mollie/receipt">
      <input type="hidden" name="id" value="${safeId}" />
      <input type="hidden" name="action" value="verify" />
      <input id="code-input" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required />
      <button type="submit">Verify &amp; View Receipt</button>
    </form>
    <form id="send-form" method="post" action="/api/mollie/receipt" style="margin-top: 10px;">
      <input type="hidden" name="id" value="${safeId}" />
      <input type="hidden" name="action" value="send" />
      <button type="submit" class="secondary">Send verification code to my email</button>
    </form>
  </div>
  <script>
    const msg = document.getElementById('msg');
    document.getElementById('verify-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const code = document.getElementById('code-input').value.trim();
      const res = await fetch('/api/mollie/receipt', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept': 'application/json' },
        body: JSON.stringify({ id: ${JSON.stringify(id)}, action: 'verify', code }),
      });
      if (res.ok) {
        window.location.href = '/api/mollie/receipt?id=' + encodeURIComponent(${JSON.stringify(id)});
        return;
      }
      const data = await res.json().catch(() => ({}));
      msg.className = 'msg err';
      msg.textContent = typeof data.error === 'string' ? data.error : 'Invalid verification code.';
    });
    document.getElementById('send-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await fetch('/api/mollie/receipt', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept': 'application/json' },
        body: JSON.stringify({ id: ${JSON.stringify(id)}, action: 'send' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        msg.className = 'msg ok';
        msg.textContent = 'Verification code sent to your booking email.';
      } else {
        msg.className = 'msg err';
        msg.textContent = typeof data.error === 'string' ? data.error : 'Could not send verification code.';
      }
    });
  </script>
</body>
</html>`;
}

async function latestPaymentForBooking(requestId: string) {
  const rows = await db
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.requestId, requestId))
    .orderBy(desc(schema.payments.createdAt));
  return rows.find((row) => row.status === "paid") ?? rows[0] ?? null;
}

export async function GET(request: NextRequest) {
  await connection();
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim() ?? "";
    const ref = searchParams.get("ref")?.trim() ?? "";
    const k = searchParams.get("k")?.trim() ?? "";
    const wantPdf =
      searchParams.get("pdf") === "1" || searchParams.get("format") === "pdf" || searchParams.get("download") === "1";

    if (!id && !ref) {
      return NextResponse.json({ error: "Missing payment id." }, { status: 400, headers: NO_CACHE_HEADERS });
    }

    const guestBooking = ref && k ? await getGuestBooking(ref, k) : null;
    const byId = id ? await resolvePaymentAndBooking(id) : null;

    let booking: typeof schema.quoteRequests.$inferSelect | null = null;
    let payment: typeof schema.payments.$inferSelect | null = null;

    if (byId) {
      booking = byId.booking;
      payment = byId.payment;
    } else if (guestBooking) {
      const [fullBooking] = await db
        .select()
        .from(schema.quoteRequests)
        .where(eq(schema.quoteRequests.id, guestBooking.id))
        .limit(1);
      booking = fullBooking ?? null;
      payment = booking ? await latestPaymentForBooking(booking.id) : null;
    }

    if (!booking) {
      return NextResponse.json({ error: "Receipt not found." }, { status: 404, headers: NO_CACHE_HEADERS });
    }

    const admin = await getAdmin();
    const cookie = request.cookies.get(MOLLIE_RECEIPT_COOKIE)?.value;
    const guestAuthorized = Boolean(guestBooking && guestBooking.id === booking.id);
    const authorized =
      Boolean(admin) || guestAuthorized || (payment ? verifyReceiptAccess(cookie, booking.id, payment.id) : false);

    if (!authorized) {
      const wantsJson = wantPdf || request.headers.get("accept")?.includes("application/json");
      if (wantsJson || !payment || !id) {
        return NextResponse.json({ error: "Verification code required." }, { status: 401, headers: NO_CACHE_HEADERS });
      }
      const sent = searchParams.get("sent") === "1";
      const err = searchParams.get("err") === "invalid" ? "Invalid or expired verification code." : null;
      return new NextResponse(renderVerificationGate(id, sent, err), {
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
        billing: c.billing,
      })),
    };

    const receiptCopy: ReceiptCopy = {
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
    };

    const paymentInfo: ReceiptPayment | null = payment
      ? {
          amountCents: payment.amountCents,
          refundedCents: payment.refundedCents,
          chargedBackCents: payment.chargedBackCents,
          purpose: payment.purpose,
          status: payment.status,
          paymentPlan: booking.paymentPlan,
          feeFirst: isLegacySplit(booking),
        }
      : null;

    if (wantPdf) {
      const pdfBytes = paymentInfo
        ? buildPaymentReceipt(receiptInput, paymentInfo, receiptCopy, receiptLocale)
        : buildBookingReceipt(receiptInput, receiptCopy, receiptLocale);

      const safeRef = booking.reference.replace(/[^A-Za-z0-9-]/g, "") || "receipt";
      return new Response(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          ...NO_CACHE_HEADERS,
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="ecram-execs-receipt-${safeRef}.pdf"`,
        },
      });
    }

    const breakdown = paymentInfo
      ? paymentReceiptBreakdown(receiptInput, paymentInfo, receiptCopy)
      : bookingReceiptBreakdown(receiptInput, receiptCopy);
    const amountEuros =
      "totalLabel" in breakdown ? breakdown.totalLabel : formatEuro((breakdown.totalCents / 100).toFixed(2));
    const isPaid = payment?.status === "paid";
    const statusLabel = payment?.status ?? "unpaid";
    const paidDate = payment?.paidAt
      ? new Intl.DateTimeFormat(isDutch ? "nl-NL" : "en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Europe/Amsterdam",
        }).format(payment.paidAt)
      : "—";
    const detailSubline = payment?.paidAt
      ? `Paid: ${paidDate}${payment.method ? ` · ${payment.method}` : ""}`
      : `Status: ${statusLabel}${payment?.method ? ` · ${payment.method}` : ""}`;
    const totalRowLabel = isPaid ? "Total paid" : "Total due";

    const linesHtml = breakdown.lines
      .map((item) => `<tr><td>${esc(item.label)}</td><td class="num">${esc(item.value)}</td></tr>`)
      .join("");

    const pdfParams = new URLSearchParams();
    if (payment?.id) pdfParams.set("id", id || payment.id);
    else if (id) pdfParams.set("id", id);
    if (ref && k) {
      pdfParams.set("ref", ref);
      pdfParams.set("k", k);
    }
    pdfParams.set("pdf", "1");
    const pdfUrl = `/api/mollie/receipt?${pdfParams.toString()}`;
    const html = `<!DOCTYPE html>
<html lang="${isDutch ? "nl" : "en"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Payment Receipt ${esc(booking.reference)} · Ecram Execs</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #f4f4f5; color: #09090b; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 32px 16px; }
    .sheet { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #e4e4e7; border-radius: 14px; padding: 32px; box-shadow: 0 4px 16px rgba(0,0,0,0.05); }
    .top { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #e4e4e7; padding-bottom: 20px; }
    .brand { font-size: 11px; font-weight: 700; letter-spacing: 0.28em; text-transform: uppercase; color: #065f46; }
    h1 { margin-top: 6px; font-size: 22px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${isPaid ? "#ecfdf5" : "#fef3c7"}; color: ${isPaid ? "#065f46" : "#92400e"}; border: 1px solid ${isPaid ? "#a7f3d0" : "#fcd34d"}; text-transform: capitalize; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 24px; font-size: 14px; }
    .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #71717a; }
    .val { margin-top: 4px; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; margin-top: 24px; }
    th, td { padding: 12px 0; border-bottom: 1px solid #e4e4e7; font-size: 14px; text-align: left; vertical-align: top; }
    th:first-child, td:first-child { padding-right: 20px; overflow-wrap: anywhere; }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .total { font-size: 16px; font-weight: 700; border-top: 2px solid #09090b; }
    .actions { margin-top: 24px; display: flex; gap: 12px; }
    .btn { display: inline-block; padding: 10px 16px; border-radius: 10px; background: #09090b; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div>
        <p class="brand">Ecram Execs · Mollie Payment Receipt</p>
        <h1>${esc(booking.reference)}</h1>
      </div>
      <span class="badge">${esc(statusLabel)}</span>
    </div>
    <div class="grid">
      <div>
        <p class="label">Customer</p>
        <p class="val">${esc(booking.name)}</p>
        <p style="font-size:13px;color:#52525b;">${esc(booking.email)}</p>
      </div>
      <div>
        <p class="label">Payment Details</p>
        <p class="val">${esc(amountEuros)}</p>
        <p style="font-size:13px;color:#52525b;">${esc(detailSubline)}</p>
      </div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Description</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${linesHtml}
        <tr class="total">
          <td>${esc(totalRowLabel)}</td>
          <td class="num">${esc(amountEuros)}</td>
        </tr>
      </tbody>
    </table>
    <div class="actions">
      <a class="btn" href="${esc(pdfUrl)}">Download PDF Receipt</a>
    </div>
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
    console.error("[mollie/receipt] GET failed", err);
    return NextResponse.json({ error: "Could not load payment receipt." }, { status: 500, headers: NO_CACHE_HEADERS });
  }
}

export async function POST(request: NextRequest) {
  await connection();
  const isJson = request.headers.get("content-type")?.includes("application/json") ?? false;
  try {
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
      return NextResponse.json({ error: "Missing payment id." }, { status: 400, headers: NO_CACHE_HEADERS });
    }

    const found = await resolvePaymentAndBooking(id);
    if (!found) {
      return NextResponse.json({ error: "Receipt not found." }, { status: 404, headers: NO_CACHE_HEADERS });
    }

    const { payment, booking } = found;

    if (action === "send") {
      if (!withinLimit(`mollie-receipt-send:${payment.id}`, 5, 10 * 60_000)) {
        return NextResponse.json({ error: "Too many code requests. Please wait a few minutes." }, { status: 429, headers: NO_CACHE_HEADERS });
      }
      const expectedCode = receiptVerificationCode(booking.id, payment.id);
      const sent = await emailAccessVerificationCode({
        to: booking.email,
        name: booking.name,
        reference: booking.reference,
        code: expectedCode,
        kind: "receipt",
      });
      if (!sent) {
        return NextResponse.json({ error: "Could not send verification code." }, { status: 500, headers: NO_CACHE_HEADERS });
      }
      if (!isJson) {
        return NextResponse.redirect(new URL(`/api/mollie/receipt?id=${encodeURIComponent(id)}&sent=1`, request.url), { status: 303 });
      }
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_CACHE_HEADERS });
    }

    if (!withinLimit(`mollie-receipt-verify:${payment.id}`, 10, 15 * 60_000)) {
      return NextResponse.json({ error: "Too many verification attempts. Try again later." }, { status: 429, headers: NO_CACHE_HEADERS });
    }

    if (!verifyReceiptCode(code, booking.id, payment.id)) {
      if (!isJson) {
        return NextResponse.redirect(new URL(`/api/mollie/receipt?id=${encodeURIComponent(id)}&err=invalid`, request.url), { status: 303 });
      }
      return NextResponse.json({ error: "Invalid verification code." }, { status: 401, headers: NO_CACHE_HEADERS });
    }

    const token = signReceiptAccess(booking.id, payment.id);
    const res = isJson
      ? NextResponse.json({ ok: true }, { status: 200, headers: NO_CACHE_HEADERS })
      : NextResponse.redirect(new URL(`/api/mollie/receipt?id=${encodeURIComponent(id)}`, request.url), { status: 303 });

    res.cookies.set(MOLLIE_RECEIPT_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/mollie/receipt",
      maxAge: 24 * 60 * 60,
    });
    return res;
  } catch (err: unknown) {
    if (err && typeof err === "object" && "digest" in err && (err as { digest: string }).digest === "NEXT_PRERENDER_INTERRUPTED") {
      throw err;
    }
    console.error("[mollie/receipt] POST failed", err);
    return NextResponse.json({ error: "Could not verify receipt access." }, { status: 500, headers: NO_CACHE_HEADERS });
  }
}
