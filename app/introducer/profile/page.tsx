import { eq } from "drizzle-orm";
import { requireIntroducer } from "@/lib/introducers/session";
import { db, schema } from "@/lib/db";
import { PortalShell } from "../shell";
import { portalCard, portalHeading, portalLabel, portalMuted, portalValue } from "../styles";

export const instant = false;

export default async function IntroducerProfilePage() {
  const session = await requireIntroducer();
  const [person] = await db
    .select({
      name: schema.introducers.name,
      legalName: schema.introducers.legalName,
      introducerType: schema.introducers.introducerType,
      companyName: schema.introducers.companyName,
      company: schema.introducers.company,
      vatNumber: schema.introducers.vatNumber,
      vatStatus: schema.introducers.vatStatus,
      legalBillingAddress: schema.introducers.legalBillingAddress,
      email: schema.introducers.email,
      phone: schema.introducers.phone,
      accountHolderName: schema.introducers.accountHolderName,
      bankName: schema.introducers.bankName,
      iban: schema.introducers.iban,
      bicSwift: schema.introducers.bicSwift,
    })
    .from(schema.introducers)
    .where(eq(schema.introducers.id, session.id))
    .limit(1);
  if (!person) return null;
  const rows: [string, string][] = [
    ["Legal name", person.legalName || person.name],
    ["Type", person.introducerType ?? "—"],
    ["Company", person.companyName || person.company || "—"],
    ["VAT number", person.vatNumber || "—"],
    ["VAT status", person.vatStatus ?? "—"],
    ["Billing address", person.legalBillingAddress || "—"],
    ["Email", person.email || "—"],
    ["Phone", person.phone || "—"],
    ["Account holder", person.accountHolderName || "—"],
    ["Bank", person.bankName || "—"],
    ["IBAN", person.iban || "—"],
    ["BIC / SWIFT", person.bicSwift || "—"],
  ];
  return (
    <PortalShell name={person.legalName || person.name}>
      <h1 className={portalHeading}>Profile</h1>
      <p className={`mt-2 ${portalMuted}`}>These details are read-only. Contact Ecram Execs to update your identity, VAT, or bank information.</p>
      <dl className={`mt-6 grid gap-4 p-5 sm:grid-cols-2 ${portalCard}`}>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className={portalLabel}>{label}</dt>
            <dd className={portalValue}>{value}</dd>
          </div>
        ))}
      </dl>
    </PortalShell>
  );
}
