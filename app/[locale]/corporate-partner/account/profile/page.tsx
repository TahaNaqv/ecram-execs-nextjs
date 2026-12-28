import { Suspense } from "react";
import { billingDetails } from "@/lib/corporate/billing";
import { requirePartner } from "@/lib/corporate/portal";
import { companyBillingProfile } from "@/lib/corporate/portal-data";
import { corporatePaymentTerms, requireCompanyAdmin } from "@/lib/corporate/portal-session";
import { getDict } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { corporateMetadata, PanelSkeleton } from "../../../_components/corporate-shell";
import { CompanyDetailsCard } from "../../../_components/company-details-card";
import { BillingForm } from "../../../_components/portal-billing-form";
import { PortalPage } from "../../../_components/portal-shell";

/** Company profile for the company admin. Authorised bookers receive 403. */
async function Profile() {
  const { locale, contact } = await requirePartner("/corporate-partner/account/profile");
  const admin = await requireCompanyAdmin();
  const [d, details, profile] = await Promise.all([getDict(), billingDetails(contact.id), companyBillingProfile()]);
  const copy = d.corporatePartner;
  const p = d.portal;
  const t = p.billing;
  const terms = corporatePaymentTerms(profile?.paymentTermsDays ?? admin.paymentTermsDays);
  const statusLabel = (status: string) =>
    status === "active" ? p.statusActive : status === "invited" ? p.statusInvited : status === "suspended" ? p.statusSuspended : status;
  const managers = profile?.users.filter((user) => user.role === "company_admin") ?? [];
  const bookers = profile?.users.filter((user) => user.role === "authorised_booker") ?? [];
  const na = p.notAvailable;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <section className="border border-ink-225 bg-white p-5 lg:col-span-7 md:p-6">
        <CompanyDetailsCard
          locale={locale}
          canEdit
          heading={copy.companyDetailsHeading}
          na={na}
          paymentTerms={terms === 0 ? p.paymentTermsImmediate : terms ? interpolate(p.paymentTermsShort, { days: terms }) : na}
          initial={{
            companyName: profile?.companyName ?? "",
            kvkNumber: profile?.kvkNumber ?? "",
            vatNumber: profile?.vatNumber || details?.vatNumber || "",
            billingEmail: profile?.billingEmail || details?.invoiceEmail || "",
          }}
          labels={{
            companyName: copy.companyName,
            kvkNumber: p.kvkNumber,
            vat: copy.vat,
            billingEmail: copy.billingEmail,
            paymentTerms: copy.paymentTerms,
            edit: p.profileEdit,
            save: p.profileSave,
            cancel: p.profileCancel,
          }}
          copy={t}
        />
        <div className="my-6 border-t border-ink-225" />
        <h3 className="m-0 font-serif text-[22px] font-normal text-ink-950">{p.billingAddressHeading}</h3>
        {!details?.complete ? <p className="mt-2 mb-4 text-[14px] text-ink-700">{t.introMissing}</p> : <p className="mt-2 mb-4 text-[14px] text-ink-700">{t.intro}</p>}
        <BillingForm
          locale={locale}
          initial={details ?? { street: "", postcode: "", city: "", country: "NL", vatNumber: "", invoiceEmail: "", complete: false }}
          phone={contact.phone}
          loginEmail={contact.email}
          copy={t}
          addressOnly
          saveLabel={p.saveBillingDetails}
        />
      </section>

      <section className="border border-ink-225 bg-white p-5 lg:col-span-5 md:p-6">
        <h2 className="m-0 font-serif text-[28px] font-normal text-ink-950">{copy.authorisedUsersHeading}</h2>
        <ul className="mt-5 mb-0 grid list-none gap-3 p-0">
          {[...managers, ...bookers].map((user) => (
            <li key={user.id} className="border border-ink-225 bg-ink-50 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="m-0 font-medium text-ink-950">{user.name}</p>
                  <p className="m-0 text-[13px] text-ink-700">{user.email}</p>
                </div>
                <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-[0.08em] uppercase ${user.status === "active" ? "bg-emerald-100 text-emerald-900" : user.status === "suspended" ? "bg-red-100 text-red-900" : "bg-amber-100 text-amber-950"}`}>
                  {statusLabel(user.status)}
                </span>
              </div>
              <p className="mt-3 mb-0">
                <span className={`inline-flex rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-[0.08em] uppercase ${user.role === "company_admin" ? "border-amber-300/30 bg-amber-400/15 text-amber-200" : "border-[#ffffff]/20 bg-[#ffffff]/10 text-slate-200"}`}>
                  {user.role === "company_admin" ? copy.roleManager : copy.roleBooker}
                </span>
              </p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default async function ProfilePage() {
  const p = (await getDict()).portal;
  return (
    <PortalPage route="/corporate-partner/account/profile" current="profile" heading={p.profileHeading}>
      <Suspense fallback={<PanelSkeleton />}>
        <Profile />
      </Suspense>
    </PortalPage>
  );
}

export async function generateMetadata() {
  const d = await getDict();
  return corporateMetadata("/corporate-partner/account/profile", d.portal.profileMetaTitle, d.corporatePartner.metaDescription, false);
}
