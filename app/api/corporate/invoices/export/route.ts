import { renderInvoiceStatementPdf } from "@/lib/corporate/invoice-pdf";
import { invoiceCsv, listConsolidatedInvoicesFor } from "@/lib/corporate/portal-invoices";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) return new Response(gate.status === 403 ? "Forbidden" : "Unauthorized", { status: gate.status, headers: NO_STORE });
    if (gate.account.role !== "company_admin") return new Response("Forbidden", { status: 403, headers: NO_STORE });
    const { accountId, paymentTermsDays } = gate.account;
    const format = new URL(request.url).searchParams.get("format") === "pdf" ? "pdf" : "csv";
    const invoices = await listConsolidatedInvoicesFor(accountId, paymentTermsDays);
    if (format === "csv") {
      const csv = await invoiceCsv(accountId, invoices);
      return new Response(csv, {
        headers: {
          ...NO_STORE,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="ecram-execs-statements.csv"',
        },
      });
    }
    const pdf = await renderInvoiceStatementPdf(accountId, paymentTermsDays, invoices);
    return new Response(Buffer.from(pdf), {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="ecram-execs-statement-of-account.pdf"',
      },
    });
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] invoice export failed", err);
    return new Response("Invoice export could not be prepared", { status: 500, headers: NO_STORE });
  }
}
