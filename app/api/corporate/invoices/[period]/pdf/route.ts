import { htmlToPdf } from "@/lib/introducers/invoice-pdf";
import { consolidatedInvoiceFor, invoiceHtml } from "@/lib/corporate/portal-invoices";
import { corporateApiAccount } from "@/lib/corporate/portal-session";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, ctx: { params: Promise<{ period: string }> }) {
  const gate = await corporateApiAccount();
  if ("status" in gate) return new Response(gate.status === 403 ? "Forbidden" : "Unauthorized", { status: gate.status, headers: NO_STORE });
  if (gate.account.role !== "company_admin") return new Response("Forbidden", { status: 403, headers: NO_STORE });
  const { period } = await ctx.params;
  const invoice = await consolidatedInvoiceFor(gate.account.accountId, gate.account.paymentTermsDays, period);
  if (!invoice) return new Response("Not found", { status: 404, headers: NO_STORE });
  const pdf = await htmlToPdf(invoiceHtml(gate.account.companyName || "Corporate account", invoice));
  return new Response(pdf as BodyInit, {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="ecram-invoice-${invoice.period}.pdf"`,
    },
  });
}
