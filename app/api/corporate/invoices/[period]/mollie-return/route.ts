import { receiptPath, refreshConsolidatedPayment } from "@/lib/corporate/mollie-invoice";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { isLocale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { requestOrigin } from "@/lib/request-origin";

/** Mollie returns here after checkout. The payment is checked immediately, then the receipt opens. */
export async function GET(request: Request, ctx: { params: Promise<{ period: string }> }) {
  const origin = requestOrigin(request);
  const localeParam = new URL(request.url).searchParams.get("locale") ?? "en";
  const locale = isLocale(localeParam) ? localeParam : "en";
  const { period } = await ctx.params;
  const receipt = new URL(receiptPath(locale, period), origin);
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) {
      const login = new URL(localizedPath("/corporate-partner/login", locale), origin);
      login.searchParams.set("next", receipt.pathname + receipt.search);
      return Response.redirect(login, 303);
    }
    if (gate.account.role !== "company_admin") return Response.redirect(new URL(localizedPath("/corporate-partner/account", locale), origin), 303);
    if (/^\d{4}-\d{2}$/.test(period)) {
      const paymentId = new URL(request.url).searchParams.get("paymentId");
      await refreshConsolidatedPayment(gate.account.accountId, period, paymentId);
    }
    return Response.redirect(receipt, 303);
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] Mollie return failed", err instanceof Error ? err.message : err);
    return Response.redirect(receipt, 303);
  }
}
