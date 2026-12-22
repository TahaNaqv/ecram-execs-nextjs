import { htmlToPdf } from "@/lib/introducers/invoice-pdf";
import { getCorporateContact } from "@/lib/corporate/access";
import { invoiceCsv, invoiceHtml, listConsolidatedInvoicesFor } from "@/lib/corporate/portal-invoices";
import { corporatePortalRole } from "@/lib/corporate/portal-session";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const [contact, role] = await Promise.all([getCorporateContact(), corporatePortalRole()]);
  if (!contact || !role) return new Response("Not found", { status: 404, headers: NO_STORE });
  if (role !== "company_admin") return new Response("Forbidden", { status: 403, headers: NO_STORE });
  const terms = contact.paymentTermsDays === 3 || contact.paymentTermsDays === 7 ? contact.paymentTermsDays : null;
  const format = new URL(request.url).searchParams.get("format") === "pdf" ? "pdf" : "csv";
  const invoices = await listConsolidatedInvoicesFor(contact.id, terms);
  if (format === "csv") {
    return new Response(invoiceCsv(invoices), {
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="ecram-corporate-invoices.csv"',
      },
    });
  }
  const html = invoices.length === 0
    ? invoiceHtml(contact.companyName || "Corporate account", { period: "none", invoiceDate: "—", dueDate: null, status: "Open", totalCents: 0, lines: [] })
    : invoices.map((invoice) => invoiceHtml(contact.companyName || "Corporate account", invoice)).join("<hr />");
  const pdf = await htmlToPdf(html);
  return new Response(pdf as BodyInit, {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="ecram-corporate-invoices.pdf"',
    },
  });
}
