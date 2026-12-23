import { Suspense } from "react";
import { redirect } from "next/navigation";
import { billingDetails } from "@/lib/corporate/billing";
import { requirePartner } from "@/lib/corporate/portal";
import { companyBillingProfile } from "@/lib/corporate/portal-data";
import { listConsolidatedInvoices } from "@/lib/corporate/portal-invoices";
import { corporatePortalRole } from "@/lib/corporate/portal-session";
import { getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { corporateMetadata, PanelSkeleton } from "../../../_components/corporate-shell";
import { BillingForm } from "../../../_components/portal-billing-form";
import { PortalPage } from "../../../_components/portal-shell";

/** Billing and invoices for the company admin. Authorised bookers are sent back to bookings. */
async function Billing() {
  const { locale, contact } = await requirePartner("/corporate-partner/account/billing");
  if ((await corporatePortalRole()) !== "company_admin") redirect(localizedPath("/corporate-partner/account", locale));
  const [d, details, invoices, profile] = await Promise.all([getDict(), billingDetails(contact.id), listConsolidatedInvoices(), companyBillingProfile()]);
  const t = d.portal.billing;
  const copy = d.corporatePartner;
  const termsLabel = profile?.paymentTermsDays === 3 ? copy.optDays3 : profile?.paymentTermsDays === 7 ? copy.optDays7 : "—";
  const address = [profile?.billingStreet, profile?.billingPostcode, profile?.billingCity, profile?.billingCountry].filter(Boolean).join(", ");
  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col items-center gap-6 text-center">
      <p className="m-0 text-[15px] text-ink-700">{details?.complete ? t.intro : t.introMissing}</p>
      <BillingForm
        locale={locale}
        initial={details ?? { street: "", postcode: "", city: "", country: "NL", vatNumber: "", invoiceEmail: "", complete: false }}
        phone={contact.phone}
        loginEmail={contact.email}
        copy={t}
      />
      {profile ? (
        <section className="flex w-full flex-col gap-3 text-left">
          <h2 className="m-0 font-serif text-[24px] font-normal text-ink-950">{copy.companyDetailsHeading}</h2>
          <dl className="m-0 grid gap-2 border border-ink-225 bg-white p-4 text-[14px] text-ink-800">
            <div><dt className="text-ink-600">{copy.companyName}</dt><dd className="m-0 text-ink-950">{profile.companyName ?? "—"}</dd></div>
            <div><dt className="text-ink-600">{copy.kvk}</dt><dd className="m-0 text-ink-950">{profile.kvkNumber ?? "—"}</dd></div>
            <div><dt className="text-ink-600">{copy.vat}</dt><dd className="m-0 text-ink-950">{profile.vatNumber ?? "—"}</dd></div>
            <div><dt className="text-ink-600">{copy.billingEmail}</dt><dd className="m-0 text-ink-950">{profile.billingEmail ?? "—"}</dd></div>
            <div><dt className="text-ink-600">{copy.paymentTerms}</dt><dd className="m-0 text-ink-950">{termsLabel}</dd></div>
            {address ? <div><dt className="text-ink-600">{t.heading}</dt><dd className="m-0 text-ink-950">{address}</dd></div> : null}
          </dl>
          <h3 className="m-0 text-[15px] font-semibold text-ink-950">{copy.authorisedUsersHeading}</h3>
          <ul className="m-0 grid list-none gap-2 p-0">
            {profile.users.map((user) => (
              <li key={user.id} className="border border-ink-225 bg-white p-3 text-[14px]">
                <p className="m-0 font-medium text-ink-950">{user.name}</p>
                <p className="m-0 text-ink-700">{user.email} · {user.role === "company_admin" ? copy.roleManager : copy.roleBooker} · {user.status}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="flex w-full flex-col gap-3 text-left">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 font-serif text-[24px] font-normal text-ink-950">{copy.invoicesHeading}</h2>
          <div className="flex gap-3 text-[13px]">
            <a href="/api/corporate/invoices/export?format=csv" className="underline">{copy.invoiceExportCsv}</a>
            <a href="/api/corporate/invoices/export?format=pdf" className="underline">{copy.invoiceExportPdf}</a>
          </div>
        </div>
        {invoices.length === 0 ? <p className="m-0 text-[14px] text-ink-700">{copy.invoicesEmpty}</p> : null}
        <ul className="m-0 grid list-none gap-3 p-0">
          {invoices.map((invoice) => (
            <li key={invoice.period} className="flex flex-wrap items-center justify-between gap-3 border border-ink-225 bg-white p-4 text-[14px]">
              <div>
                <p className="m-0 font-medium text-ink-950">{invoice.period}</p>
                <p className="m-0 text-ink-700">{invoice.status} · {invoice.invoiceDate} · {invoice.dueDate ?? "—"}</p>
              </div>
              <div className="flex items-center gap-3">
                <p className="m-0">€ {(invoice.totalCents / 100).toFixed(2)}</p>
                <a href={`/api/corporate/invoices/${invoice.period}/pdf`} className="underline">{copy.invoiceDownload}</a>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default async function BillingPage() {
  const p = (await getDict()).portal;
  return (
    <PortalPage route="/corporate-partner/account/billing" current="billing" heading={p.billing.heading} centered>
      <Suspense fallback={<PanelSkeleton />}>
        <Billing />
      </Suspense>
    </PortalPage>
  );
}

export async function generateMetadata() {
  const d = await getDict();
  return corporateMetadata("/corporate-partner/account/billing", d.portal.billing.metaTitle, d.corporatePartner.metaDescription, false);
}
