import Link from "next/link";
import { eq } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { monthCommission } from "@/lib/introducers/revenue";
import { amsterdamToday } from "@/lib/drivers/time";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "./shell";

export const instant = false;

export default async function IntroducerDashboardPage() {
  const introducer = await requireIntroducer();
  const month = amsterdamToday().slice(0, 7);
  const [figures, invoices] = await Promise.all([
    monthCommission(introducer.id, month),
    db
      .select({ status: schema.introducerInvoices.status, subtotalExVat: schema.introducerInvoices.subtotalExVat })
      .from(schema.introducerInvoices)
      .where(eq(schema.introducerInvoices.introducerId, introducer.id)),
  ]);
  const sum = (status: string) => invoices.filter((invoice) => invoice.status === status).reduce((total, invoice) => total + invoice.subtotalExVat, 0);
  const cards = [
    ["In progress", figures.subtotalExVat],
    ["Pending review", sum("pending_review") + sum("discrepancy_reported")],
    ["Approved / sent to Moneybird", sum("approved")],
    ["Paid", sum("paid")],
  ] as const;
  return (
    <PortalShell name={introducer.legalName || introducer.name}>
      <h1 className="font-display text-3xl text-[#000f4d]">Commission</h1>
      <p className="mt-2 max-w-2xl text-sm text-[#556080]">Figures use only bookings paid in full, aggregated by company. Passenger names, addresses, and trip logs are never shown here.</p>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, cents]) => (
          <section key={label} className="rounded-2xl border border-[#d7dae2] bg-white p-4">
            <p className="text-xs uppercase tracking-wide text-[#556080]">{label}</p>
            <p className="mt-2 text-2xl text-[#000f4d]">{formatCurrency(cents / 100)}</p>
          </section>
        ))}
      </div>
      <div className="mt-8 overflow-x-auto rounded-2xl border border-[#d7dae2] bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f8f9fb] text-xs uppercase tracking-wide text-[#556080]">
            <tr>
              <th className="px-4 py-3">Company</th>
              <th className="px-4 py-3">Account year</th>
              <th className="px-4 py-3">Net paid revenue</th>
              <th className="px-4 py-3">Commission</th>
              <th className="px-4 py-3">Payout</th>
            </tr>
          </thead>
          <tbody>
            {figures.companies.map((company) => (
              <tr key={company.linkId} className="border-t border-[#eceef3]">
                <td className="px-4 py-3"><Link className="underline" href={`/introducer/companies/${company.corporateAccountId}`}>{company.companyName}</Link></td>
                <td className="px-4 py-3">{company.accountYearLabel}</td>
                <td className="px-4 py-3">{formatCurrency(company.netPaidCents / 100)}</td>
                <td className="px-4 py-3">{formatCurrency(company.commissionCents / 100)}</td>
                <td className="px-4 py-3">In progress</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PortalShell>
  );
}
