import { Suspense } from "react";
import { connection } from "next/server";
import { billingDetails } from "@/lib/corporate/billing";
import { requirePartner } from "@/lib/corporate/portal";
import { companyBillingProfile } from "@/lib/corporate/portal-data";
import { listConsolidatedInvoices } from "@/lib/corporate/portal-invoices";
import { localizedPath } from "@/lib/i18n/pathnames";
import { requireCompanyAdmin } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { getDict } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { corporateMetadata, PanelSkeleton } from "../../../_components/corporate-shell";
import { FileDownloadButton, InvoicePayForm } from "../../../_components/invoice-pay-form";
import { PortalPage } from "../../../_components/portal-shell";

const exportButton =
  "inline-flex min-h-10 items-center justify-center border border-solid border-[#ffffff]/30 bg-[#ffffff]/10 px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-[#ffffff] uppercase no-underline hover:bg-[#ffffff]/20";
const exportDisabled =
  "inline-flex min-h-10 cursor-not-allowed items-center justify-center border border-solid border-[#ffffff]/30 bg-[#ffffff]/10 px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-[#ffffff] uppercase opacity-75";
const actionButton =
  "box-border inline-flex h-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap px-3 font-sans text-[10px] leading-none font-semibold tracking-[0.08em] uppercase no-underline";
const payButton = `${actionButton} border border-solid border-[#F4EFE6] bg-[#F4EFE6] text-[#0B1736] hover:bg-[#ffffff]`;
const secondaryButton = `${actionButton} border border-solid border-[#ffffff]/30 bg-transparent text-[#ffffff] hover:bg-[#ffffff]/10`;
const summaryValue = "mt-2 mb-0 font-sans text-[18px] leading-snug font-medium text-[#ffffff]";

function euros(cents: number, locale: string) {
  return new Intl.NumberFormat(locale === "nl" ? "nl-NL" : "en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);
}

/** Invoices for the company admin. Authorised bookers receive 403. */
async function Billing({ searchParams }: { searchParams: Promise<{ pay?: string; receipt?: string }> }) {
  const { locale, contact } = await requirePartner("/corporate-partner/account/billing");
  const payQuery = await searchParams;
  const payState = payQuery.pay;
  const receiptPeriod = typeof payQuery.receipt === "string" ? payQuery.receipt : "";
  const admin = await requireCompanyAdmin();
  await connection();
  const d = await getDict();
  let invoices: Awaited<ReturnType<typeof listConsolidatedInvoices>> = [];
  let profile: Awaited<ReturnType<typeof companyBillingProfile>> = null;
  let details: Awaited<ReturnType<typeof billingDetails>> = null;
  try {
    // Reading only: a month payment is recorded by Mollie's webhook, the return from Mollie and the sweep
    [invoices, profile, details] = await Promise.all([listConsolidatedInvoices(), companyBillingProfile(), billingDetails(contact.id)]);
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] billing details failed", err);
  }
  const copy = d.corporatePartner;
  const p = d.portal;
  // Null: the company has no payment window, it pays at booking
  const terms = profile ? profile.paymentTermsDays : admin.paymentTermsDays;
  const open = invoices.filter((invoice) => invoice.status === "Open");
  const openTotal = open.reduce((sum, invoice) => sum + invoice.unpaidCents, 0);
  const billingEmail = profile?.billingEmail || details?.invoiceEmail || p.notAvailable;
  const canExport = invoices.length > 0;

  return (
    <div className="flex w-full flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5">
          <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">{copy.paymentTerms}</p>
          <p className={summaryValue}>{terms == null ? p.paymentTermsAtBooking : interpolate(p.paymentTermsNet, { days: terms })}</p>
        </article>
        <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5">
          <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">{copy.billingEmail}</p>
          <p className={`${summaryValue} break-all`}>{billingEmail}</p>
        </article>
        <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5">
          <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">{p.openInvoices}</p>
          <p className={summaryValue}>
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
                <FileDownloadButton href="/api/corporate/invoices/export?format=csv" className={exportButton}>{copy.invoiceExportCsv}</FileDownloadButton>
                <FileDownloadButton href="/api/corporate/invoices/export?format=pdf" className={exportButton}>{copy.invoiceExportPdf}</FileDownloadButton>
              </>
            ) : (
              <>
                <span className={exportDisabled} aria-disabled="true">{copy.invoiceExportCsv}</span>
                <span className={exportDisabled} aria-disabled="true">{copy.invoiceExportPdf}</span>
              </>
            )}
          </div>
        </div>
        <p className="mt-3 mb-0 max-w-3xl text-[13px] leading-relaxed text-slate-300">{copy.statementNotInvoice}</p>
        {payState === "failed" ? <p className="mt-4 mb-0 text-[14px] text-[#ffffff]">{copy.invoicePayFailed}</p> : null}
        {receiptPeriod ? (
          <p id={`invoice-receipt-${receiptPeriod}`} className="mt-4 mb-0 border-l-4 border-[#d4bc7d] bg-[#ffffff]/10 px-4 py-3 text-[15px] text-[#ffffff]">
            {interpolate(copy.invoiceReceiptReturned, { period: receiptPeriod })}{" "}
            <a href={`${localizedPath("/corporate-partner/account/billing/receipt", locale)}/${receiptPeriod}`} className="text-[#ffffff] underline underline-offset-4">
              {copy.invoiceViewReceipt}
            </a>
          </p>
        ) : null}
        {invoices.length === 0 ? <p className="mt-4 mb-0 text-[14px] text-slate-300">{copy.invoicesEmpty}</p> : null}
        {invoices.length > 0 ? (
          <div className="mt-5 min-w-0 overflow-x-auto">
            <table className="w-full table-auto border-collapse text-left font-sans text-[12px] text-slate-300">
              <thead>
                <tr className="border-b border-[#ffffff]/20 text-[10px] tracking-[0.06em] text-[#d4bc7d] uppercase">
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColPeriod}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColNumber}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColIssued}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColDue}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColTotal}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColPaid}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColToPay}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">{p.invoiceColStatus}</th>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap"><span className="sr-only">{copy.invoicePayNow}</span></th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.period} id={`invoice-${invoice.period}`} className={`border-b border-[#ffffff]/10 text-[#ffffff] ${receiptPeriod === invoice.period ? "bg-[#d4bc7d]/20" : ""}`}>
                    <td className="px-3 py-3 whitespace-nowrap">{invoice.period}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{invoice.invoiceNumber}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{invoice.invoiceDate}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{invoice.dueDate || p.notAvailable}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{euros(invoice.totalCents, locale)}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{euros(invoice.paidAmountCents, locale)}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{euros(invoice.unpaidCents, locale)}</td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-semibold tracking-[0.08em] uppercase ${invoice.status === "Paid" ? "bg-[#ffffff]/15 text-[#ffffff]" : "bg-[#d4bc7d] text-[#0A1638]"}`}>
                        {invoice.status === "Paid" ? p.invoiceStatusPaid : p.invoiceStatusOpen}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-nowrap items-center justify-end gap-2 whitespace-nowrap">
                        {invoice.unpaidCents > 0 ? (
                          <InvoicePayForm action={`/api/corporate/invoices/${invoice.period}/pay?locale=${locale}`} label={copy.invoicePayNow} className={payButton} />
                        ) : null}
                        <a href={`${localizedPath("/corporate-partner/account/billing/receipt", locale)}/${invoice.period}`} className={secondaryButton}>{copy.invoiceViewReceipt}</a>
                        <FileDownloadButton href={`/api/corporate/invoices/${invoice.period}/pdf`} className={secondaryButton} newTab>
                          {copy.invoiceDownload}
                        </FileDownloadButton>
                      </div>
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

export default async function BillingPage({ searchParams }: PageProps<"/[locale]/corporate-partner/account/billing">) {
  const p = (await getDict()).portal;
  return (
    <PortalPage route="/corporate-partner/account/billing" current="billing" heading={p.invoicesPageHeading}>
      <Suspense fallback={<PanelSkeleton />}>
        <Billing searchParams={searchParams} />
      </Suspense>
    </PortalPage>
  );
}

export async function generateMetadata() {
  const d = await getDict();
  return corporateMetadata("/corporate-partner/account/billing", d.portal.invoicesMetaTitle, d.corporatePartner.metaDescription, false);
}
