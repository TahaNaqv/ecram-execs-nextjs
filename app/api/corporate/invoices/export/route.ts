import { htmlToPdf } from "@/lib/introducers/invoice-pdf";
import { invoiceCsv, invoiceHtml, listConsolidatedInvoicesFor } from "@/lib/corporate/portal-invoices";
import { corporateApiAccount } from "@/lib/corporate/portal-session";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const gate = await corporateApiAccount();
  if ("status" in gate) return new Response(gate.status === 403 ? "Forbidden" : "Unauthorized", { status: gate.status, headers: NO_STORE });
  if (gate.account.role !== "company_admin") return new Response("Forbidden", { status: 403, headers: NO_STORE });
  const { accountId, companyName, paymentTermsDays } = gate.account;
  const format = new URL(request.url).searchParams.get("format") === "pdf" ? "pdf" : "csv";
  const invoices = await listConsolidatedInvoicesFor(accountId, paymentTermsDays);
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
    ? invoiceHtml(companyName || "Corporate account", { period: "none", invoiceDate: "—", invoiceNumber: "—", dueDate: null, status: "Open", totalCents: 0, paymentUrl: null, receiptUrl: null, paidAt: null, lines: [] })
    : invoices.map((invoice) => invoiceHtml(companyName || "Corporate account", invoice)).join("<hr />");
  const pdf = await htmlToPdf(html);
  return new Response(pdf as BodyInit, {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="ecram-corporate-invoices.pdf"',
    },
  });
}
