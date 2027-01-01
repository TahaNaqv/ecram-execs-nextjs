import { renderMonthlyStatementPdf } from "@/lib/corporate/invoice-pdf";
import { consolidatedInvoiceFor } from "@/lib/corporate/portal-invoices";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";

const NO_STORE = { "Cache-Control": "private, no-store" };

function json(status: number, error: string) {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export async function GET(_request: Request, ctx: { params: Promise<{ period: string }> }) {
  try {
    const gate = await corporateApiAccount();
    if ("status" in gate) return json(gate.status, gate.status === 403 ? "Forbidden" : "Unauthorized");
    if (gate.account.role !== "company_admin") return json(403, "Forbidden");

    const { period } = await ctx.params;
    // Reading only: a month payment is recorded by Mollie's webhook, the return from Mollie and the sweep
    const invoice = await consolidatedInvoiceFor(gate.account.accountId, gate.account.paymentTermsDays, period);
    if (!invoice) return json(404, "Statement not found");

    const pdf = await renderMonthlyStatementPdf(gate.account.accountId, gate.account.paymentTermsDays, invoice);
    const filename = `ecram-execs-statement-${invoice.period}.pdf`;
    return new Response(Buffer.from(pdf), {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] statement PDF failed", err);
    return json(500, "The statement could not be prepared");
  }
}
