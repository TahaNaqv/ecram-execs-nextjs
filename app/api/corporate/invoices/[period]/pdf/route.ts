import { htmlToPdf } from "@/lib/introducers/invoice-pdf";
import { getCorporateContact } from "@/lib/corporate/access";
import { consolidatedInvoiceFor, invoiceHtml } from "@/lib/corporate/portal-invoices";
import { corporatePortalRole } from "@/lib/corporate/portal-session";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, ctx: { params: Promise<{ period: string }> }) {
  const [contact, role] = await Promise.all([getCorporateContact(), corporatePortalRole()]);
  if (!contact || !role) return new Response("Not found", { status: 404, headers: NO_STORE });
  if (role !== "company_admin") return new Response("Forbidden", { status: 403, headers: NO_STORE });
  const { period } = await ctx.params;
  const terms = contact.paymentTermsDays === 3 || contact.paymentTermsDays === 7 ? contact.paymentTermsDays : null;
  const invoice = await consolidatedInvoiceFor(contact.id, terms, period);
  if (!invoice) return new Response("Not found", { status: 404, headers: NO_STORE });
  const pdf = await htmlToPdf(invoiceHtml(contact.companyName || "Corporate account", invoice));
  return new Response(pdf as BodyInit, {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="ecram-invoice-${invoice.period}.pdf"`,
    },
  });
}
