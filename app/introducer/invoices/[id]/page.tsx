import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, sql } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "../../shell";
import { formatRate } from "@/lib/introducers/tier";
import { approveInvoice } from "../../actions";
import { ReviewCountdown } from "./countdown";
import { DiscrepancyModal } from "./discrepancy";
import { portalCard, portalHeading, portalLink, portalMuted, portalPrimaryButton } from "../../styles";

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
      reviewOpen: sql<boolean>`${schema.introducerInvoices.status} = 'pending_review' and (${schema.introducerInvoices.reviewDeadlineAt} is null or ${schema.introducerInvoices.reviewDeadlineAt} > now())`,
    })
    .from(schema.introducerInvoices)
    .where(and(eq(schema.introducerInvoices.id, id), eq(schema.introducerInvoices.introducerId, introducer.id)))
    .limit(1);
  if (!invoice) notFound();
  const reviewOpen = Boolean(invoice.reviewOpen);
  return (
    <PortalShell name={introducer.legalName || introducer.name}>
      <Link href="/introducer/invoices" className={portalLink}>All invoices</Link>
      <h1 className={`mt-3 ${portalHeading}`}>{invoice.invoiceNumber}</h1>
      <p className={`mt-2 ${portalMuted}`}>{invoice.status.replaceAll("_", " ")} · {formatCurrency(invoice.totalIncVat / 100)} incl. VAT</p>
      {invoice.status === "pending_review" && invoice.reviewDeadlineAt ? <div className="mt-3"><ReviewCountdown deadline={invoice.reviewDeadlineAt.toISOString()} /></div> : null}
      <p className="mt-4"><a className={portalLink} href={`/api/introducer/invoices/${invoice.id}/pdf`}>Download PDF</a></p>
      <div className={`mt-6 overflow-x-auto ${portalCard}`}>
        <table className="min-w-full text-left font-sans text-[14px] text-[#ffffff]">
          <thead className="font-sans text-[11px] tracking-[0.16em] text-[#d4bc7d] uppercase">
            <tr className="border-b border-white/15">
              <th className="px-4 py-3 font-semibold">Company</th>
              <th className="px-4 py-3 font-semibold">Rate</th>
              <th className="px-4 py-3 font-semibold">Net paid</th>
              <th className="px-4 py-3 font-semibold">Commission</th>
            </tr>
          </thead>
          <tbody>
            {invoice.lineItems.map((line, index) => (
              <tr key={`${line.corporateAccountId}-${index}`} className="border-t border-white/10">
                <td className="px-4 py-3">{line.kind === "adjustment" ? `Credit · ${line.companyName}` : line.companyName}</td>
                <td className="px-4 py-3 text-slate-300">Year {line.accountYear} · {formatRate(line.rateBp)}</td>
                <td className="px-4 py-3">{formatCurrency(line.netPaidCents / 100)}</td>
                <td className="px-4 py-3">{formatCurrency(line.commissionCents / 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {reviewOpen ? (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <form action={approveInvoice} className={`${portalCard} p-4`}>
            <input type="hidden" name="id" value={invoice.id} />
            <button className={portalPrimaryButton}>Approve Now</button>
          </form>
          <div className={`${portalCard} p-4`}>
            <DiscrepancyModal invoiceId={invoice.id} />
          </div>
        </div>
      ) : null}
      {invoice.discrepancyNote ? <p className={`mt-4 ${portalMuted}`}>Reported note: {invoice.discrepancyNote}</p> : null}
    </PortalShell>
  );
}
