import { and, desc, eq } from "drizzle-orm";
import { after, NextRequest, NextResponse } from "next/server";
import { runPaymentSteps } from "@/lib/mollie/schedule";
import { partnerOwns, REF_RE } from "@/lib/corporate/bookings";
import { db, schema } from "@/lib/db";
import { isLocale, type Locale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { mollieConfig } from "@/lib/mollie/config";
import { refreshOnReturn } from "@/lib/mollie/pay";
import { requestOrigin } from "@/lib/request-origin";
import { getGuestBooking } from "@/lib/quotes/guest";
import { withinLimit } from "@/lib/rate-limit";

/**
 * Mollie always redirects here after checkout (`redirectUrl` is required — customers cannot stay on Mollie).
 * With `stay=1` (payment opened in a new tab): sync the payment, tell the booking tab, then close this tab
 * (or fall back to the booking page). Without stay, guests/partners are redirected to the booking page.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  // Forwarded host and protocol keep staging returns on the public site, never localhost:3001.
  const origin = requestOrigin(req);
  const locale: Locale = isLocale(params.get("locale") ?? undefined) ? (params.get("locale") as Locale) : "en";
  const ref = params.get("ref") ?? "";
  // A payment id on the return URL is not proof of payment. Booking and consolidated settlement look up the stored id.
  params.delete("paymentId");
  const stay = params.get("stay") === "1";
  const home = NextResponse.redirect(`${origin}${localizedPath("/", locale)}`, 303);
  try {
    if (params.get("for") === "moneybird-receipt") {
      const moneybirdId = params.get("id") ?? "";
      const receipt = `${origin}/api/moneybird/external/${encodeURIComponent(moneybirdId)}/sales_invoice?returned=1`;
      if (/^mock_[0-9a-f-]{36}$/i.test(moneybirdId)) {
        const { db, schema } = await import("@/lib/db");
        const { and, eq, isNull } = await import("drizzle-orm");
        const [invoice] = await db
          .select({ requestId: schema.moneybirdInvoices.requestId })
          .from(schema.moneybirdInvoices)
          .where(and(eq(schema.moneybirdInvoices.moneybirdId, moneybirdId), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)))
          .limit(1);
        if (invoice?.requestId && withinLimit(`paid-return:${invoice.requestId}`, 6, 10 * 60_000)) {
          await refreshOnReturn(invoice.requestId);
          after(() => runPaymentSteps(invoice.requestId!));
        }
      }
      return NextResponse.redirect(receipt, 303);
    }

    if (!REF_RE.test(ref)) return stay ? closeTabResponse(locale, ref || "—", null, `${origin}${localizedPath("/", locale)}`) : home;

    if (params.get("for") === "partner") {
      const { corporatePortalAccount, corporatePortalSessionRejected } = await import("@/lib/corporate/portal-session");
      const account = (await corporatePortalSessionRejected()) ? null : await corporatePortalAccount();
      const target = `${origin}${localizedPath("/corporate-partner/account/booking", locale)}?ref=${encodeURIComponent(ref)}`;
      if (!account) return stay ? closeTabResponse(locale, ref, null, target) : NextResponse.redirect(target, 303);
      const q = schema.quoteRequests;
      const [booking] = await db.select({ id: q.id }).from(q).where(and(eq(q.reference, ref), partnerOwns(account.accountId))).limit(1);
      if (booking && withinLimit(`paid-return:${booking.id}`, 6, 10 * 60_000)) {
        await refreshOnReturn(booking.id);
        after(() => runPaymentSteps(booking.id));
      }
      if (stay) return closeTabResponse(locale, ref, booking ? await latestPaymentStatus(booking.id) : null, target);
      return NextResponse.redirect(target, 303);
    }

    const booking = await getGuestBooking(ref, params.get("k"));
    if (!booking) return stay ? closeTabResponse(locale, ref, null, `${origin}${localizedPath("/", locale)}`) : home;
    if (withinLimit(`paid-return:${booking.id}`, 6, 10 * 60_000)) {
      await refreshOnReturn(booking.id);
      after(() => runPaymentSteps(booking.id));
    }
    const { guestPath } = await import("@/lib/quotes/guest-link");
    const bookingHref = `${origin}${guestPath(booking, locale)}`;
    // Payment tab: notify booking tab and close (Mollie cannot keep the customer on checkout).
    if (stay) return closeTabResponse(locale, booking.reference, await latestPaymentStatus(booking.id), bookingHref);
    return NextResponse.redirect(bookingHref, 303);
  } catch (error) {
    console.error("[mollie] return failed", error instanceof Error ? error.message : error);
    if (stay) return closeTabResponse(locale, REF_RE.test(ref) ? ref : "—", null, `${origin}${localizedPath("/", locale)}`);
    return home;
  }
}

async function latestPaymentStatus(requestId: string): Promise<string | null> {
  const mode = mollieConfig()?.mode ?? "live";
  const [row] = await db
    .select({ status: schema.payments.status })
    .from(schema.payments)
    .where(and(eq(schema.payments.requestId, requestId), eq(schema.payments.mode, mode)))
    .orderBy(desc(schema.payments.createdAt))
    .limit(1);
  return row?.status ?? null;
}

function closeTabResponse(locale: Locale, reference: string, status: string | null, fallbackHref: string) {
  return new NextResponse(closeTabPage(locale, reference, status, fallbackHref), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

/**
 * Mollie must land somewhere after pay. Sync is already done server-side; this page only notifies the booking tab
 * and closes itself so the customer does not sit on a localhost "PAYMENT SUCCESSFUL" screen.
 */
function closeTabPage(locale: Locale, reference: string, status: string | null, fallbackHref: string): string {
  const kind = status === "paid" ? "paid" : status === "expired" ? "expired" : status === "failed" || status === "canceled" ? "failed" : status ? "open" : "unknown";
  const nl = locale === "nl";
  const note = nl ? "U kunt terugschakelen naar uw boeking." : "You can switch back to your booking.";
  const close = nl ? "Dit tabblad sluiten" : "Close this tab";
  const payload = JSON.stringify({ ref: reference, status: kind === "unknown" ? null : kind }).replace(/</g, "\\u003c");
  const fallback = JSON.stringify(fallbackHref).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><title>…</title><style>
    body{margin:0;min-height:100vh;background:#06133f;color:#d7deef;font:14px/1.45 ui-sans-serif,system-ui,sans-serif}
    main{display:none;place-items:center;min-height:100vh;padding:24px;text-align:center}
    main.show{display:grid}
    button{margin-top:20px;border:0;border-radius:999px;padding:12px 22px;background:#f6f1e7;color:#10224f;font:600 12px/1 ui-sans-serif,system-ui,sans-serif;letter-spacing:.16em;text-transform:uppercase;cursor:pointer}
  </style></head><body><main id="fallback"><p>${escapeHtml(note)}</p><button type="button" onclick="window.close()">${escapeHtml(close)}</button></main><script>
    (function () {
      var payload = ${payload};
      var fallback = ${fallback};
      try { localStorage.setItem("ee-payment", JSON.stringify(Object.assign({ at: Date.now() }, payload))); } catch (e) {}
      try { var channel = new BroadcastChannel("ee-payment"); channel.postMessage(payload); channel.close(); } catch (e) {}
      var hasOpener = false;
      try {
        if (window.opener && !window.opener.closed) {
          hasOpener = true;
          window.opener.postMessage(Object.assign({ type: "ee-payment" }, payload), window.location.origin);
          window.opener.focus();
        }
      } catch (e) {}
      try { window.close(); } catch (e) {}
      // New payment tabs close; if blocked while opener is alive show close prompt instead of duplicating the booking tab.
      setTimeout(function () {
        if (window.closed) return;
        if (hasOpener) {
          var el = document.getElementById("fallback");
          if (el) el.className = "show";
          return;
        }
        try { window.location.replace(fallback); } catch (e) {
          var el = document.getElementById("fallback");
          if (el) el.className = "show";
        }
      }, 250);
    })();
  </script></body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}
