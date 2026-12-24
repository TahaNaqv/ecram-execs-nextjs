import { invoiceReceiptUrl } from "@/lib/corporate/invoice-pay";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { isLocale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";

const NO_STORE = { "Cache-Control": "private, no-store" };

function json(status: number, error: string) {
  return Response.json({ error }, { status, headers: NO_STORE });
}

/** Opens the hosted Moneybird receipt for an issued invoice. Payment happens on that receipt. */
export async function GET(request: Request, ctx: { params: Promise<{ period: string }> }) {
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) return json(gate.status, gate.status === 403 ? "Forbidden" : "Unauthorized");
    if (gate.account.role !== "company_admin") return json(403, "Forbidden");

    const { period } = await ctx.params;
    const localeParam = new URL(request.url).searchParams.get("locale") ?? "en";
    const locale = isLocale(localeParam) ? localeParam : "en";
    const receipt = await invoiceReceiptUrl(gate.account.accountId, gate.account.paymentTermsDays, period);
    if ("url" in receipt && receipt.url) return Response.redirect(receipt.url, 303);
    if (receipt.status === 404 && receipt.error === "Invoice not found") return json(404, receipt.error);
    const back = new URL(localizedPath("/corporate-partner/account/billing", locale), request.url);
    back.searchParams.set("pay", "failed");
    return Response.redirect(back, 303);
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] invoice receipt failed", err);
    return json(500, "Receipt could not be opened");
  }
}
