import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "../shell";
import { portalCard, portalHeading, portalMuted } from "../styles";

export const instant = false;

function statusClass(status: string) {
  if (status === "paid") return "bg-[#ffffff]/15 text-[#ffffff]";
  if (status === "pending_review" || status === "discrepancy_reported") return "bg-[#d4bc7d] text-[#0A1638]";
  return "bg-white/10 text-[#ffffff]";
}

export default async function IntroducerInvoicesPage() {
  const introducer = await requireIntroducer();
  const invoices = await db
    .select({
      id: schema.introducerInvoices.id,
      invoiceNumber: schema.introducerInvoices.invoiceNumber,
      billingPeriodStart: schema.introducerInvoices.billingPeriodStart,
      billingPeriodEnd: schema.introducerInvoices.billingPeriodEnd,
      status: schema.introducerInvoices.status,
      totalIncVat: schema.introducerInvoices.totalIncVat,
    })
    .from(schema.introducerInvoices)
    .where(eq(schema.introducerInvoices.introducerId, introducer.id))
    .orderBy(desc(schema.introducerInvoices.billingPeriodStart));
  return (
    <PortalShell name={introducer.legalName || introducer.name}>
      <h1 className={portalHeading}>Self-billing invoices</h1>
      <div className="mt-6 grid gap-3">
        {invoices.length === 0 ? <p className={portalMuted}>No invoices have been generated yet.</p> : null}
        {invoices.map((invoice) => (
          <Link key={invoice.id} href={`/introducer/invoices/${invoice.id}`} className={`${portalCard} block p-4 no-underline`}>
            <span className="flex flex-wrap items-center justify-between gap-3">
              <span className="font-sans text-[15px] font-semibold tracking-[0.04em] text-[#ffffff]">{invoice.invoiceNumber}</span>
              <span className={`inline-flex rounded-full px-3 py-1 font-sans text-[11px] font-semibold tracking-[0.12em] uppercase ${statusClass(invoice.status)}`}>
                {invoice.status.replaceAll("_", " ")}
              </span>
            </span>
            <span className={`mt-2 block ${portalMuted}`}>{invoice.billingPeriodStart} – {invoice.billingPeriodEnd} · {formatCurrency(invoice.totalIncVat / 100)}</span>
          </Link>
        ))}
      </div>
    </PortalShell>
  );
}
