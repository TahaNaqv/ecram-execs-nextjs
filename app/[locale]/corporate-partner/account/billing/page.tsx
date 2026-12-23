import { Suspense } from "react";
import { billingDetails } from "@/lib/corporate/billing";
import { requirePartner } from "@/lib/corporate/portal";
import { companyBillingProfile } from "@/lib/corporate/portal-data";
import { listConsolidatedInvoices } from "@/lib/corporate/portal-invoices";
import { corporatePaymentTerms, requireCompanyAdmin } from "@/lib/corporate/portal-session";
import { getDict } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { corporateMetadata, PanelSkeleton } from "../../../_components/corporate-shell";
import { PortalPage } from "../../../_components/portal-shell";

const exportButton =
  "inline-flex min-h-10 items-center justify-center border border-solid border-[#ffffff]/30 bg-[#ffffff]/10 px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-[#ffffff] uppercase no-underline hover:bg-[#ffffff]/20";
const exportDisabled =
  "inline-flex min-h-10 cursor-not-allowed items-center justify-center border border-solid border-[#ffffff]/30 bg-[#ffffff]/10 px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-[#ffffff] uppercase opacity-75";

function euros(cents: number, locale: string) {
  return new Intl.NumberFormat(locale === "nl" ? "nl-NL" : "en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);
}

/** Invoices for the company admin. Authorised bookers receive 403. */
async function Billing() {
  const { locale, contact } = await requirePartner("/corporate-partner/account/billing");
  const admin = await requireCompanyAdmin();
  const [d, invoices, profile, details] = await Promise.all([getDict(), listConsolidatedInvoices(), companyBillingProfile(), billingDetails(contact.id)]);
  const copy = d.corporatePartner;
  const p = d.portal;
  const terms = corporatePaymentTerms(profile?.paymentTermsDays ?? admin.paymentTermsDays);
  const open = invoices.filter((invoice) => invoice.status === "Open");
  const openTotal = open.reduce((sum, invoice) => sum + invoice.totalCents, 0);
  const billingEmail = profile?.billingEmail || details?.invoiceEmail || "—";
  const canExport = invoices.length > 0;

  return (
    <div className="flex w-full flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5">
          <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">{copy.paymentTerms}</p>
          <p className="mt-2 mb-0 font-serif text-[22px] leading-snug font-medium text-[#ffffff]">{terms ? interpolate(p.paymentTermsNet, { days: terms }) : "—"}</p>
        </article>
        <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5">
          <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">{copy.billingEmail}</p>
          <p className="mt-2 mb-0 break-all font-serif text-[22px] leading-snug font-medium text-[#ffffff]">{billingEmail}</p>
        </article>
        <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5">
          <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">{p.openInvoices}</p>
          <p className="mt-2 mb-0 font-serif text-[22px] leading-snug font-medium text-[#ffffff]">
            {interpolate(p.openInvoicesValue, { count: open.length, amount: euros(openTotal, locale) })}
          </p>
        </article>
      </div>

      <section className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 font-serif text-[28px] font-normal text-[#ffffff]">{copy.invoicesHeading}</h2>
          <div className="flex flex-wrap gap-3">
            {canExport ? (
              <>
                <a href="/api/corporate/invoices/export?format=csv" className={exportButton}>{copy.invoiceExportCsv}</a>
                <a href="/api/corporate/invoices/export?format=pdf" className={exportButton}>{copy.invoiceExportPdf}</a>
              </>
            ) : (
              <>
                <span className={exportDisabled} aria-disabled="true">{copy.invoiceExportCsv}</span>
                <span className={exportDisabled} aria-disabled="true">{copy.invoiceExportPdf}</span>
              </>
            )}
          </div>
        </div>
        {invoices.length === 0 ? <p className="mt-4 mb-0 text-[14px] text-slate-300">{copy.invoicesEmpty}</p> : null}
        {invoices.length > 0 ? (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-[14px] text-slate-300">
              <thead>
                <tr className="border-b border-[#ffffff]/20 text-[11px] tracking-[0.16em] text-[#d4bc7d] uppercase">
                  <th className="py-3 pr-4 font-semibold">{p.invoiceColPeriod}</th>
                  <th className="py-3 pr-4 font-semibold">{p.invoiceColNumber}</th>
                  <th className="py-3 pr-4 font-semibold">{p.invoiceColIssued}</th>
                  <th className="py-3 pr-4 font-semibold">{p.invoiceColDue}</th>
                  <th className="py-3 pr-4 font-semibold">{p.invoiceColTotal}</th>
                  <th className="py-3 pr-4 font-semibold">{p.invoiceColStatus}</th>
                  <th className="py-3 font-semibold"><span className="sr-only">{copy.invoiceDownload}</span></th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.period} className="border-b border-[#ffffff]/10 text-[#ffffff]">
                    <td className="py-3 pr-4">{invoice.period}</td>
                    <td className="py-3 pr-4">{invoice.invoiceNumber}</td>
                    <td className="py-3 pr-4">{invoice.invoiceDate}</td>
                    <td className="py-3 pr-4">{invoice.dueDate ?? "—"}</td>
                    <td className="py-3 pr-4">{euros(invoice.totalCents, locale)}</td>
                    <td className="py-3 pr-4">
                      <span className={`inline-flex rounded-full px-3 py-1 text-[11px] font-semibold tracking-[0.12em] uppercase ${invoice.status === "Paid" ? "bg-[#ffffff]/15 text-[#ffffff]" : "bg-[#d4bc7d] text-[#0A1638]"}`}>
                        {invoice.status === "Paid" ? p.invoiceStatusPaid : p.invoiceStatusOpen}
                      </span>
                    </td>
                    <td className="py-3">
                      <a href={`/api/corporate/invoices/${invoice.period}/pdf`} className={exportButton}>{copy.invoiceDownload}</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </div>
  );
}

export default async function BillingPage() {
  const p = (await getDict()).portal;
  return (
    <PortalPage route="/corporate-partner/account/billing" current="billing" heading={p.invoicesPageHeading}>
      <Suspense fallback={<PanelSkeleton />}>
        <Billing />
      </Suspense>
    </PortalPage>
  );
}

export async function generateMetadata() {
  const d = await getDict();
  return corporateMetadata("/corporate-partner/account/billing", d.portal.invoicesMetaTitle, d.corporatePartner.metaDescription, false);
}
