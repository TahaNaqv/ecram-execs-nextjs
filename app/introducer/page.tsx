import Link from "next/link";
import { eq } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { monthCommission } from "@/lib/introducers/revenue";
import { amsterdamToday } from "@/lib/drivers/time";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "./shell";
import { portalCard, portalHeading, portalLabel, portalLink, portalMuted } from "./styles";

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
      <h1 className={portalHeading}>Commission</h1>
      <p className={`mt-2 max-w-2xl ${portalMuted}`}>Figures use only bookings paid in full, aggregated by company. Passenger names, addresses, and trip logs are never shown here.</p>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, cents]) => (
          <section key={label} className={`${portalCard} p-4`}>
            <p className={`m-0 ${portalLabel}`}>{label}</p>
            <p className="mt-2 mb-0 font-serif text-[28px] leading-snug text-[#ffffff]">{formatCurrency(cents / 100)}</p>
          </section>
        ))}
      </div>
      <div className={`mt-8 overflow-x-auto ${portalCard}`}>
        <table className="min-w-full text-left font-sans text-[14px] text-[#ffffff]">
          <thead className="font-sans text-[11px] tracking-[0.16em] text-[#d4bc7d] uppercase">
            <tr className="border-b border-white/15">
              <th className="px-4 py-3 font-semibold">Company</th>
              <th className="px-4 py-3 font-semibold">Account year</th>
              <th className="px-4 py-3 font-semibold">Net paid revenue</th>
              <th className="px-4 py-3 font-semibold">Commission</th>
              <th className="px-4 py-3 font-semibold">Payout</th>
            </tr>
          </thead>
          <tbody>
            {figures.companies.map((company) => (
              <tr key={company.linkId} className="border-t border-white/10">
                <td className="px-4 py-3"><Link className={portalLink} href={`/introducer/companies/${company.corporateAccountId}`}>{company.companyName}</Link></td>
                <td className="px-4 py-3 text-slate-300">{company.accountYearLabel}</td>
                <td className="px-4 py-3">{formatCurrency(company.netPaidCents / 100)}</td>
                <td className="px-4 py-3">{formatCurrency(company.commissionCents / 100)}</td>
                <td className="px-4 py-3">
                  <span className="inline-flex rounded-full bg-white/15 px-3 py-1 font-sans text-[11px] font-semibold tracking-[0.12em] text-[#ffffff] uppercase">In progress</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PortalShell>
  );
}
