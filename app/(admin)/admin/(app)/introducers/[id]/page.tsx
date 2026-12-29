import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq, isNull, sql } from "drizzle-orm";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { monthCommission } from "@/lib/introducers/revenue";
import { amsterdamToday } from "@/lib/drivers/time";
import { ArrowLeftIcon } from "../../../_components/icons";
import { PageBody, PageHeader, btn } from "../../../_components/ui";
import { IntroducerRecordForm } from "../record-form";
import { ScheduleAUpload } from "../schedule-a-upload";
import { SetupInviteButton } from "../setup-invite-button";

export const instant = false;

export default async function IntroducerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireArea("/admin/introducers");
  const secrets = admin.role === "owner" || admin.role === "manager";
  const { id } = await params;
  const [person] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, id)).limit(1);
  if (!person) notFound();
  const [partners, figures] = await Promise.all([
    db
      .select({
        id: schema.corporateContacts.id,
        company: schema.corporateContacts.companyName,
        name: schema.corporateContacts.name,
        introducerId: schema.corporateContacts.introducerId,
      })
      .from(schema.corporateContacts)
      .where(isNull(schema.corporateContacts.archivedAt))
      .orderBy(asc(sql`coalesce(nullif(${schema.corporateContacts.companyName}, ''), ${schema.corporateContacts.name})`)),
    monthCommission(id, amsterdamToday().slice(0, 7)),
  ]);
  const values: Record<string, string> = {
    name: person.name,
    legalName: person.legalName ?? person.name,
    introducerType: person.introducerType ?? "",
    titlePosition: person.titlePosition ?? "",
    company: person.companyName ?? person.company ?? "",
    registrationNumber: person.registrationNumber ?? "",
    vatNumber: person.vatNumber ?? "",
    vatStatus: person.vatStatus ?? "",
    email: person.email ?? "",
    phone: person.phone ?? "",
    country: person.country ?? "NL",
    legalBillingAddress: person.legalBillingAddress ?? "",
    agreementEffectiveDate: person.agreementEffectiveDate ?? person.startDate ?? "",
    startDate: person.startDate ?? "",
    status: person.status,
    accountHolderName: person.accountHolderName ?? "",
    bankName: person.bankName ?? "",
    bankAddress: person.bankAddress ?? "",
    bankCountry: person.bankCountry ?? "",
    iban: person.iban ?? "",
    bicSwift: person.bicSwift ?? "",
    paymentReference: person.paymentReference ?? "",
    notes: secrets ? (person.notes ?? "") : "",
  };
  return (
    <PageBody>
      <Link href="/admin/introducers" className={`${btn.base} ${btn.secondary} ${btn.md} mb-4`}>
        <ArrowLeftIcon size={16} />
        Back to introducers
      </Link>
      <PageHeader
        title={person.legalName || person.name}
        description="Identity, payout details, referred companies, and the account setup link."
        actions={<Link href="/admin/introducers/invoices" className={`${btn.base} ${btn.secondary} ${btn.md}`}>Invoices</Link>}
      />
      {secrets ? <SetupInviteButton id={person.id} email={person.email ?? ""} passwordSet={Boolean(person.passwordSetAt)} /> : null}
      {secrets && person.agreementPdfUrl ? (
        <p className="mt-3 text-sm"><a className="underline" href={`/api/admin/introducers/file?key=${encodeURIComponent(person.agreementPdfUrl)}`}>View signed agreement</a></p>
      ) : null}
      <div className="mt-6 rounded-xl border border-zinc-200 bg-white p-5">
        <IntroducerRecordForm
          id={person.id}
          secrets={secrets}
          today={amsterdamToday()}
          hasAgreement={Boolean(person.agreementPdfUrl)}
          values={values}
          partners={partners.map((partner) => ({
            id: partner.id,
            label: partner.company?.trim() || partner.name,
            linked: partner.introducerId === person.id,
          }))}
        />
      </div>
      <section className="mt-8 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="px-4 py-3">Company</th>
              <th className="px-4 py-3">Introduced</th>
              <th className="px-4 py-3">First completed booking</th>
              <th className="px-4 py-3">Account year</th>
              <th className="px-4 py-3">Next step-down</th>
              <th className="px-4 py-3">Schedule A</th>
            </tr>
          </thead>
          <tbody>
            {figures.companies.map((company) => (
              <tr key={company.linkId} className="border-t border-zinc-100">
                <td className="px-4 py-3">{company.companyName}</td>
                <td className="px-4 py-3">{company.dateOfIntroduction}</td>
                <td className="px-4 py-3">{company.firstCompletedBookingDate ?? "Pending First Booking"}</td>
                <td className="px-4 py-3">{company.accountYearLabel}</td>
                <td className="px-4 py-3">
                  {!company.firstCompletedBookingDate ? (
                    <span className="text-zinc-500">Starts after 1st booking</span>
                  ) : company.nextStepDown ? (
                    <span className="whitespace-nowrap">{company.nextStepDown}</span>
                  ) : (
                    "Final tier (0.5%)"
                  )}
                </td>
                <td className="px-4 py-3">
                  {secrets && company.scheduleAPdfUrl ? (
                    <a className="underline" href={`/api/admin/introducers/file?key=${encodeURIComponent(company.scheduleAPdfUrl)}`}>View</a>
                  ) : null}
                  {secrets ? (
                    <ScheduleAUpload linkId={company.linkId} />
                  ) : (
                    <span className="text-zinc-400">Admin only</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </PageBody>
  );
}
