import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "../../shell";
import { formatRate } from "@/lib/introducers/tier";
import { approveInvoice } from "../../actions";
import { ReviewCountdown } from "./countdown";
import { DiscrepancyModal } from "./discrepancy";

export const instant = false;

export default async function IntroducerInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const introducer = await requireIntroducer();
  const { id } = await params;
  const [invoice] = await db
    .select({
      id: schema.introducerInvoices.id,
      invoiceNumber: schema.introducerInvoices.invoiceNumber,
      status: schema.introducerInvoices.status,
      totalIncVat: schema.introducerInvoices.totalIncVat,
      reviewDeadlineAt: schema.introducerInvoices.reviewDeadlineAt,
      lineItems: schema.introducerInvoices.lineItems,
      discrepancyNote: schema.introducerInvoices.discrepancyNote,
    })
    .from(schema.introducerInvoices)
    .where(and(eq(schema.introducerInvoices.id, id), eq(schema.introducerInvoices.introducerId, introducer.id)))
    .limit(1);
  if (!invoice) notFound();
  const reviewOpen = invoice.status === "pending_review" && (!invoice.reviewDeadlineAt || invoice.reviewDeadlineAt.getTime() > Date.now());
  return (
    <PortalShell name={introducer.legalName || introducer.name}>
      <Link href="/introducer/invoices" className="text-sm underline">All invoices</Link>
      <h1 className="mt-3 font-display text-3xl text-[#000f4d]">{invoice.invoiceNumber}</h1>
      <p className="mt-2 text-sm text-[#556080]">{invoice.status.replaceAll("_", " ")} · {formatCurrency(invoice.totalIncVat / 100)} incl. VAT</p>
      {invoice.status === "pending_review" && invoice.reviewDeadlineAt ? <div className="mt-3"><ReviewCountdown deadline={invoice.reviewDeadlineAt.toISOString()} /></div> : null}
      <p className="mt-4"><a className="underline" href={`/api/introducer/invoices/${invoice.id}/pdf`}>Download PDF</a></p>
      <div className="mt-6 overflow-x-auto rounded-2xl border border-[#d7dae2] bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f8f9fb] text-xs uppercase text-[#556080]">
            <tr><th className="px-4 py-3">Company</th><th className="px-4 py-3">Rate</th><th className="px-4 py-3">Net paid</th><th className="px-4 py-3">Commission</th></tr>
          </thead>
          <tbody>
            {invoice.lineItems.map((line, index) => (
              <tr key={`${line.corporateAccountId}-${index}`} className="border-t border-[#eceef3]">
                <td className="px-4 py-3">{line.kind === "adjustment" ? `Credit · ${line.companyName}` : line.companyName}</td>
                <td className="px-4 py-3">Year {line.accountYear} · {formatRate(line.rateBp)}</td>
                <td className="px-4 py-3">{formatCurrency(line.netPaidCents / 100)}</td>
                <td className="px-4 py-3">{formatCurrency(line.commissionCents / 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {reviewOpen ? (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <form action={approveInvoice} className="rounded-2xl border border-[#d7dae2] bg-white p-4">
            <input type="hidden" name="id" value={invoice.id} />
            <button className="h-11 w-full rounded-lg bg-[#000f4d] text-sm font-medium text-white">Approve Now</button>
          </form>
          <div className="rounded-2xl border border-[#d7dae2] bg-white p-4">
            <DiscrepancyModal invoiceId={invoice.id} />
          </div>
        </div>
      ) : null}
      {invoice.discrepancyNote ? <p className="mt-4 text-sm text-[#556080]">Reported note: {invoice.discrepancyNote}</p> : null}
    </PortalShell>
  );
}
