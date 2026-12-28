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

function billingBack(request: Request, locale: "en" | "nl") {
  const origin = requestOrigin(request);
  const back = new URL(localizedPath("/corporate-partner/account/billing", locale), origin);
  back.searchParams.set("pay", "failed");
  return Response.redirect(back, 303);
}

/** GET never starts checkout. */
export async function GET(request: Request) {
  const localeParam = new URL(request.url).searchParams.get("locale") ?? "en";
  const locale = isLocale(localeParam) ? localeParam : "en";
  return Response.redirect(new URL(localizedPath("/corporate-partner/account/billing", locale), requestOrigin(request)), 303);
}

export async function POST(request: Request, ctx: { params: Promise<{ period: string }> }) {
  const localeParam = new URL(request.url).searchParams.get("locale") ?? "en";
  const locale = isLocale(localeParam) ? localeParam : "en";
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) return json(gate.status, gate.status === 403 ? "Forbidden" : "Unauthorized");
    if (gate.account.role !== "company_admin") return json(403, "Forbidden");

    const { period } = await ctx.params;
    const origin = requestOrigin(request);
    const started = await startConsolidatedCheckout(gate.account.accountId, gate.account.paymentTermsDays, period, origin, locale);
    if ("receipt" in started) return Response.redirect(new URL(receiptPath(locale, period), origin), 303);
    if ("url" in started) {
      const checkout = safeCheckoutUrl(started.url, origin);
      if (!checkout) return billingBack(request, locale);
      return Response.redirect(checkout, 303);
    }
    if (started.status === 404 && started.error === "Invoice not found") return json(404, started.error);
    return billingBack(request, locale);
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] invoice payment failed", err instanceof Error ? err.message : err);
    return billingBack(request, locale);
  }
}
