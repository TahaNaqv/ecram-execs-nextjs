import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "../shell";

export const instant = false;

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
      <h1 className="font-display text-3xl text-[#000f4d]">Self-billing invoices</h1>
      <div className="mt-6 grid gap-3">
        {invoices.length === 0 ? <p className="text-sm text-[#556080]">No invoices have been generated yet.</p> : null}
        {invoices.map((invoice) => (
          <Link key={invoice.id} href={`/introducer/invoices/${invoice.id}`} className="rounded-2xl border border-[#d7dae2] bg-white p-4">
            <p className="font-medium text-[#000f4d]">{invoice.invoiceNumber}</p>
            <p className="mt-1 text-sm text-[#556080]">{invoice.billingPeriodStart} – {invoice.billingPeriodEnd} · {invoice.status.replaceAll("_", " ")} · {formatCurrency(invoice.totalIncVat / 100)}</p>
          </Link>
        ))}
      </div>
    </PortalShell>
  );
}
