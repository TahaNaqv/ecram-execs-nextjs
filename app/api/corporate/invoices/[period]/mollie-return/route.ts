import { refreshMonthPayments } from "@/lib/corporate/mollie-invoice";
import { isBillingPeriod } from "@/lib/corporate/period-invoice";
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
  const receipt = new URL(localizedPath("/corporate-partner/account/billing", locale), origin);
  if (isBillingPeriod(period)) receipt.searchParams.set("receipt", period);
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) {
      const login = new URL(localizedPath("/corporate-partner/login", locale), origin);
      login.searchParams.set("next", receipt.pathname + receipt.search);
      return Response.redirect(login, 303);
    }
    if (gate.account.role !== "company_admin") return Response.redirect(new URL(localizedPath("/corporate-partner/account", locale), origin), 303);
    if (isBillingPeriod(period)) {
      // Only the checkouts stored on this company's month rows are asked of Mollie. A paymentId on the URL is ignored.
      await refreshMonthPayments(gate.account.accountId, period);
    }
    return Response.redirect(receipt, 303);
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] Mollie return failed", err instanceof Error ? err.message : err);
    return Response.redirect(receipt, 303);
  }
}
