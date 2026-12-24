import { receiptPath, startConsolidatedCheckout } from "@/lib/corporate/mollie-invoice";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { isLocale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { safeCheckoutUrl } from "@/lib/mollie/config";
import { requestOrigin } from "@/lib/request-origin";

const NO_STORE = { "Cache-Control": "private, no-store" };

function json(status: number, error: string) {
  return Response.json({ error }, { status, headers: NO_STORE });
}

function billingBack(request: Request, locale: "en" | "nl", reason: string) {
  const origin = requestOrigin(request);
  const back = new URL(localizedPath("/corporate-partner/account/billing", locale), origin);
  back.searchParams.set("pay", "failed");
  back.searchParams.set("reason", reason.slice(0, 300));
  return Response.redirect(back, 303);
}

async function pay(request: Request, ctx: { params: Promise<{ period: string }> }) {
  const localeParam = new URL(request.url).searchParams.get("locale") ?? "en";
  const locale = isLocale(localeParam) ? localeParam : "en";
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) return json(gate.status, gate.status === 403 ? "Forbidden" : "Unauthorized");
    if (gate.account.role !== "company_admin") return json(403, "Forbidden");

    const { period } = await ctx.params;
    const origin = requestOrigin(request);
    const started = await startConsolidatedCheckout(gate.account.accountId, gate.account.paymentTermsDays, period, origin, locale);
    if ("receipt" in started) return Response.redirect(new URL(receiptPath(locale, period), origin), 302);
    if ("url" in started) {
      const checkout = safeCheckoutUrl(started.url, origin);
      if (!checkout) return billingBack(request, locale, "Mollie did not return a checkout URL.");
      return Response.redirect(checkout, 302);
    }
    if (started.status === 404 && started.error === "Invoice not found") return json(404, started.error);
    return billingBack(request, locale, started.error || "Payment could not be started.");
  } catch (err) {
    rethrowControlFlow(err);
    const reason = err instanceof Error ? err.message : "Payment could not be started";
    console.error("[corporate] invoice payment failed", reason, err);
    return billingBack(request, locale, reason);
  }
}

/** Starts Mollie checkout for a consolidated period, or opens the receipt when it is already paid. */
export async function GET(request: Request, ctx: { params: Promise<{ period: string }> }) {
  return pay(request, ctx);
}

export async function POST(request: Request, ctx: { params: Promise<{ period: string }> }) {
  return pay(request, ctx);
}
