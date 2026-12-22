import Link from "next/link";
import { notFound } from "next/navigation";
import { requireIntroducer } from "@/lib/introducers/session";
import { monthCommission } from "@/lib/introducers/revenue";
import { amsterdamToday } from "@/lib/drivers/time";
import { formatCurrency } from "@/lib/pricing/rates";
import { PortalShell } from "../../shell";

export const instant = false;

export default async function CompanyCommissionPage({ params }: { params: Promise<{ id: string }> }) {
  const introducer = await requireIntroducer();
  const { id } = await params;
  const figures = await monthCommission(introducer.id, amsterdamToday().slice(0, 7));
  const company = figures.companies.find((row) => row.corporateAccountId === id);
  if (!company) notFound();
  return (
    <PortalShell name={introducer.legalName || introducer.name}>
      <Link href="/introducer" className="text-sm underline">Back to dashboard</Link>
      <h1 className="mt-3 font-display text-3xl text-[#000f4d]">{company.companyName}</h1>
      <dl className="mt-6 grid gap-4 rounded-2xl border border-[#d7dae2] bg-white p-5 sm:grid-cols-2">
        <div><dt className="text-xs uppercase text-[#556080]">Account year</dt><dd className="mt-1">{company.accountYearLabel}</dd></div>
        <div><dt className="text-xs uppercase text-[#556080]">Commission rate</dt><dd className="mt-1">{company.rate}</dd></div>
        <div><dt className="text-xs uppercase text-[#556080]">Next step-down</dt><dd className="mt-1">{company.nextStepDown ?? "—"}</dd></div>
        <div><dt className="text-xs uppercase text-[#556080]">Net paid revenue ex. VAT</dt><dd className="mt-1">{formatCurrency(company.netPaidCents / 100)}</dd></div>
        <div><dt className="text-xs uppercase text-[#556080]">Commission earned</dt><dd className="mt-1">{formatCurrency(company.commissionCents / 100)}</dd></div>
        <div><dt className="text-xs uppercase text-[#556080]">Payout status</dt><dd className="mt-1">In progress</dd></div>
      </dl>
    </PortalShell>
  );
}
