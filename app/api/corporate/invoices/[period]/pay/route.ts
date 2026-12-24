import { invoiceReceiptUrl } from "@/lib/corporate/invoice-pay";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { isLocale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { realMoneybirdInvoiceUrl } from "@/lib/moneybird/live";

const NO_STORE = { "Cache-Control": "private, no-store" };

function json(status: number, error: string) {
  return Response.json({ error }, { status, headers: NO_STORE });
}

function billingBack(request: Request, locale: "en" | "nl", reason: string) {
  const back = new URL(localizedPath("/corporate-partner/account/billing", locale), request.url);
  back.searchParams.set("pay", "failed");
  back.searchParams.set("reason", reason.slice(0, 300));
  return Response.redirect(back, 303);
}

/** Opens the hosted Moneybird invoice for a consolidated period, creating and sending it when needed. */
export async function GET(request: Request, ctx: { params: Promise<{ period: string }> }) {
  const localeParam = new URL(request.url).searchParams.get("locale") ?? "en";
  const locale = isLocale(localeParam) ? localeParam : "en";
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) return json(gate.status, gate.status === 403 ? "Forbidden" : "Unauthorized");
    if (gate.account.role !== "company_admin") return json(403, "Forbidden");

    const { period } = await ctx.params;
    const receipt = await invoiceReceiptUrl(gate.account.accountId, gate.account.paymentTermsDays, period);
    if ("url" in receipt) {
      const url = realMoneybirdInvoiceUrl(receipt.url);
      if (!url) return billingBack(request, locale, "Moneybird did not return a hosted invoice URL.");
      return Response.redirect(url, 302);
    }
    if (receipt.status === 404 && receipt.error === "Invoice not found") return json(404, receipt.error);
    return billingBack(request, locale, receipt.error || "Payment could not be started.");
  } catch (err) {
    rethrowControlFlow(err);
    const reason = err instanceof Error ? err.message : "Receipt could not be opened";
    console.error("[corporate] invoice receipt failed", reason, err);
    return billingBack(request, locale, reason);
  }
}
