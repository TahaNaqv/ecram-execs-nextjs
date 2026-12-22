import Link from "next/link";
import { asc, isNull, sql } from "drizzle-orm";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { amsterdamToday } from "@/lib/drivers/time";
import { PageBody, PageHeader } from "../../../_components/ui";
import { IntroducerRecordForm } from "../record-form";

export const instant = false;

export default async function NewIntroducerPage() {
  const admin = await requireArea("/admin/introducers");
  const secrets = admin.role === "owner" || admin.role === "manager";
  if (!secrets) {
    return (
      <PageBody>
        <PageHeader title="Add introducer" description="Only an admin can create an introducer from a signed agreement." />
      </PageBody>
    );
  }
  const partners = await db
    .select({
      id: schema.corporateContacts.id,
      company: schema.corporateContacts.companyName,
      name: schema.corporateContacts.name,
    })
    .from(schema.corporateContacts)
    .where(isNull(schema.corporateContacts.archivedAt))
    .orderBy(asc(sql`coalesce(nullif(${schema.corporateContacts.companyName}, ''), ${schema.corporateContacts.name})`));
  const today = amsterdamToday();
  return (
    <PageBody>
      <PageHeader title="Add introducer" description="Create the account from the signed agreement. The introducer sets their own password from the setup email." />
      <p className="mt-3 text-sm"><Link href="/admin/introducers" className="underline">Back to introducers</Link></p>
      <div className="mt-6 rounded-xl border border-zinc-200 bg-white p-5">
        <IntroducerRecordForm
          secrets={secrets}
          today={today}
          values={{ startDate: today, agreementEffectiveDate: today, country: "NL", bankCountry: "NL", status: "active", introducerType: "company" }}
          partners={partners.map((partner) => ({ id: partner.id, label: partner.company?.trim() || partner.name, linked: false }))}
        />
      </div>
    </PageBody>
  );
}
