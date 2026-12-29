import Link from "next/link";
import { notFound } from "next/navigation";
import { requireIntroducer } from "@/lib/introducers/session";
import { monthCommission } from "@/lib/introducers/revenue";
import { amsterdamToday } from "@/lib/drivers/time";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "../../shell";
import { portalCard, portalHeading, portalLabel, portalLink, portalMuted, portalValue } from "../../styles";

export const instant = false;

export default async function CompanyCommissionPage({ params }: { params: Promise<{ id: string }> }) {
  const introducer = await requireIntroducer();
  const { id } = await params;
  const figures = await monthCommission(introducer.id, amsterdamToday().slice(0, 7));
  const company = figures.companies.find((row) => row.corporateAccountId === id);
  if (!company) notFound();
  const stepDown = !company.firstCompletedBookingDate
    ? "Starts after 1st booking"
    : (company.nextStepDown ?? "Final tier (0.5%)");
  const rows: [string, string][] = [
    ["Account year", company.accountYearLabel],
    ["Commission rate", company.rate],
    ["Next step-down", stepDown],
    ["Net paid revenue ex. VAT", formatCurrency(company.netPaidCents / 100)],
    ["Commission earned", formatCurrency(company.commissionCents / 100)],
    ["Payout status", "In progress"],
  ];
  return (
    <PortalShell name={introducer.legalName || introducer.name}>
      <Link href="/introducer" className={portalLink}>Back to dashboard</Link>
      <h1 className={`mt-3 ${portalHeading}`}>{company.companyName}</h1>
      <dl className={`mt-6 grid gap-4 p-5 sm:grid-cols-2 ${portalCard}`}>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className={portalLabel}>{label}</dt>
            <dd className={`${label === "Next step-down" && !company.firstCompletedBookingDate ? portalMuted : portalValue} ${label === "Next step-down" ? "whitespace-nowrap" : ""}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </PortalShell>
  );
}
