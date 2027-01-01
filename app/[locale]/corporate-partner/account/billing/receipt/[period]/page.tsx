import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { billingDetails } from "@/lib/corporate/billing";
import { consolidatedVat } from "@/lib/corporate/invoice-receipt";
import { interpolate } from "@/lib/i18n/interpolate";
import { requirePartner } from "@/lib/corporate/portal";
import { companyBillingProfile } from "@/lib/corporate/portal-data";
import { consolidatedInvoiceFor, isBillingPeriod } from "@/lib/corporate/portal-invoices";
import { requireCompanyAdmin } from "@/lib/corporate/portal-session";
import { rethrowControlFlow } from "@/lib/errors/report";
import { getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { corporateMetadata, PanelSkeleton } from "../../../../../_components/corporate-shell";
import { FileDownloadButton, InvoicePayForm } from "../../../../../_components/invoice-pay-form";
import { PortalPage } from "../../../../../_components/portal-shell";

const payButton =
  "inline-flex min-h-10 cursor-pointer items-center justify-center border border-solid border-[#F5F2EB] bg-[#F5F2EB] px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-[#0A1638] uppercase no-underline hover:border-[#08184A] hover:bg-[#08184A] hover:text-[#ffffff]";
const pdfButton =
  "inline-flex min-h-10 items-center justify-center border border-solid border-[#ffffff] bg-[#0A1638] px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-[#ffffff] uppercase no-underline hover:bg-[#ffffff] hover:text-[#0A1638]";

function euros(cents: number, locale: string) {
  return new Intl.NumberFormat(locale === "nl" ? "nl-NL" : "en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);
}

function paidStamp(value: Date, locale: string) {
  return new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Amsterdam",
  }).format(value);
}

async function Receipt({
  params,
  searchParams,
}: {
  params: Promise<{ period: string }>;
  searchParams: Promise<{ paymentId?: string }>;
}) {
  const { period } = await params;
  // Any paymentId on the URL is ignored, and this page only reads: a month payment is recorded by Mollie's webhook,
  // the return from Mollie and the sweep.
  await searchParams;
  await connection();
  const { locale, contact } = await requirePartner("/corporate-partner/account/billing/receipt", `/${period}`);
  const admin = await requireCompanyAdmin();
  const d = await getDict();
  const copy = d.corporatePartner;
  const p = d.portal;
  if (!isBillingPeriod(period)) notFound();

  let invoice: Awaited<ReturnType<typeof consolidatedInvoiceFor>> = null;
  let profile: Awaited<ReturnType<typeof companyBillingProfile>> = null;
  let details: Awaited<ReturnType<typeof billingDetails>> = null;
  try {
    [invoice, profile, details] = await Promise.all([
      consolidatedInvoiceFor(admin.id, admin.paymentTermsDays, period),
      companyBillingProfile(),
      billingDetails(contact.id),
    ]);
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] receipt failed", err);
  }
  if (!invoice) notFound();

  const vat = await consolidatedVat(invoice);
  const company = profile?.companyName || admin.companyName || "Corporate account";
  const address = [details?.street || profile?.billingStreet, details?.postcode || profile?.billingPostcode, details?.city || profile?.billingCity, details?.country || profile?.billingCountry]
    .filter(Boolean)
    .join(", ");

  return (
    <article className="border border-solid border-[#ffffff]/15 bg-[#ffffff]/[0.04] p-5 md:p-6">
      <p className="m-0 font-sans text-[11px] tracking-[0.2em] text-[#d4bc7d] uppercase">Ecram Execs</p>
      <h2 className="mt-2 mb-0 font-serif text-[28px] font-normal text-[#ffffff]">{copy.invoiceReceiptHeading}</h2>
      <p className="mt-2 mb-0 text-[14px] text-slate-300">
        {p.invoiceColNumber} {invoice.invoiceNumber} · {p.invoiceColPeriod} {invoice.period}
      </p>
      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <p className="m-0 font-serif text-[20px] text-[#ffffff]">{company}</p>
          {address ? <p className="mt-1 mb-0 text-[14px] text-slate-300">{address}</p> : null}
          {profile?.vatNumber || details?.vatNumber ? <p className="mt-1 mb-0 text-[14px] text-slate-300">{copy.vat}: {profile?.vatNumber || details?.vatNumber}</p> : null}
          {profile?.kvkNumber ? <p className="mt-1 mb-0 text-[14px] text-slate-300">{copy.kvk}: {profile.kvkNumber}</p> : null}
        </div>
        <div className="text-[14px] text-slate-300">
          <p className="m-0">{p.invoiceColIssued}: {invoice.invoiceDate}</p>
          {invoice.dueDate ? <p className="mt-1 mb-0">{p.invoiceColDue}: {invoice.dueDate}</p> : null}
          <p className="mt-1 mb-0">{p.invoiceColStatus}: {invoice.status === "Paid" ? p.invoiceStatusPaid : p.invoiceStatusOpen}</p>
          {invoice.status === "Paid" && invoice.paidAt ? <p className="mt-1 mb-0">{copy.invoicePaidAt}: {paidStamp(new Date(invoice.paidAt), locale)}</p> : null}
          {invoice.status !== "Paid" ? <p className="mt-1 mb-0">{copy.invoiceReceiptPending}</p> : null}
        </div>
      </div>
      <p className="mt-5 mb-0 max-w-3xl text-[13px] leading-relaxed text-slate-300">{copy.statementNotInvoice}</p>
      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[820px] border-collapse text-left text-[14px] text-slate-300">
          <thead>
            <tr className="border-b border-[#ffffff]/20 text-[11px] tracking-[0.16em] text-[#d4bc7d] uppercase">
              <th className="py-3 pr-4 font-semibold">{copy.invoiceColReference}</th>
              <th className="py-3 pr-4 font-semibold">{copy.invoiceColPickup}</th>
              <th className="py-3 pr-4 font-semibold">{copy.invoiceColRoute}</th>
              <th className="py-3 pr-4 font-semibold">{copy.invoiceColInvoices}</th>
              <th className="py-3 pr-4 font-semibold">{copy.invoiceColPayment}</th>
              <th className="py-3 font-semibold">{p.invoiceColTotal}</th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((line) => (
              <tr key={line.requestId} className="border-b border-[#ffffff]/10 text-[#ffffff]">
                <td className="py-3 pr-4">{line.reference}</td>
                <td className="py-3 pr-4">{line.pickupAt ?? p.notAvailable}</td>
                <td className="py-3 pr-4">{line.route}</td>
                <td className="py-3 pr-4">
                  {line.invoices.length === 0 ? p.invoiceNotYetInvoiced : null}
                  {line.invoices.map((row, index) => (
                    <span key={`${row.number ?? row.part}-${index}`} className="block whitespace-nowrap">
                      {row.number ?? p.invoiceNotYetInvoiced}
                      {row.dueOn ? ` · ${row.dueOn}` : ""} · {euros(row.unpaidCents, locale)}
                    </span>
                  ))}
                </td>
                <td className="py-3 pr-4">
                  <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-[0.08em] uppercase ${line.paid ? "bg-[#14532d] text-[#bbf7d0]" : "bg-[#78350f] text-[#fde68a]"}`}>
                    {line.paid ? copy.invoiceLinePaid : copy.invoiceLineToPay}
                  </span>
                </td>
                <td className="py-3">{euros(line.amountCents, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="mt-5 ml-auto w-full max-w-lg text-[14px] text-[#ffffff]">
        <p className="m-0 pb-1 text-[12px] text-slate-300">{copy.statementVatInfo}</p>
        <div className="flex justify-between gap-6 py-1"><dt>{copy.invoiceAmountExcl}</dt><dd className="m-0">{euros(vat.exclCents, locale)}</dd></div>
        <div className="flex justify-between gap-6 py-1"><dt>{copy.invoiceVatLow}</dt><dd className="m-0">{euros(vat.vatLowCents, locale)}</dd></div>
        <div className="flex justify-between gap-6 py-1"><dt>{copy.invoiceVatHigh}</dt><dd className="m-0">{euros(vat.vatHighCents, locale)}</dd></div>
        <div className="flex justify-between gap-6 border-t border-[#ffffff]/20 py-2 font-semibold"><dt>{copy.invoiceTotalMonthly}</dt><dd className="m-0">{euros(vat.inclCents, locale)}</dd></div>
        <div className="flex justify-between gap-6 py-1"><dt>{copy.invoiceAmountPaid}</dt><dd className="m-0">- {euros(invoice.paidAmountCents, locale)}</dd></div>
        <div className="mt-1 flex justify-between gap-6 border border-solid border-[#d4bc7d] bg-[#d4bc7d]/15 px-3 py-3 text-[16px] font-semibold text-[#ffffff]"><dt>{copy.invoiceBalanceDue}</dt><dd className="m-0">{euros(invoice.unpaidCents, locale)}</dd></div>
      </dl>
      <div className="mt-6 flex flex-wrap gap-3">
        {invoice.unpaidCents > 0 ? (
          <InvoicePayForm action={`/api/corporate/invoices/${invoice.period}/pay?locale=${locale}`} label={interpolate(copy.invoicePayAmountNow, { amount: euros(invoice.unpaidCents, locale) })} className={payButton} />
        ) : null}
        <FileDownloadButton href={`/api/corporate/invoices/${invoice.period}/pdf`} className={pdfButton}>{copy.invoiceDownload}</FileDownloadButton>
        <a href={localizedPath("/corporate-partner/account/billing", locale)} className={pdfButton}>{copy.invoiceBackToBilling}</a>
      </div>
    </article>
  );
}

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ period: string }>;
  searchParams: Promise<{ paymentId?: string }>;
}) {
  const d = await getDict();
  return (
    <PortalPage route="/corporate-partner/account/billing" current="billing" heading={d.corporatePartner.invoiceReceiptHeading}>
      <Suspense fallback={<PanelSkeleton />}>
        <Receipt params={params} searchParams={searchParams} />
      </Suspense>
    </PortalPage>
  );
}

export async function generateMetadata() {
  const d = await getDict();
  return corporateMetadata("/corporate-partner/account/billing/receipt", d.corporatePartner.invoiceReceiptMetaTitle, d.corporatePartner.metaDescription, false);
}
