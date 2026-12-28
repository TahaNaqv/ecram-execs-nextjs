import Link from "next/link";
import { and, desc, eq, isNull } from "drizzle-orm";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { previousMonth } from "@/lib/introducers/banking";
import { amsterdamToday } from "@/lib/drivers/time";
import { PageBody, PageHeader, btn, field } from "../../../_components/ui";
import { ActionForm } from "../../../_components/action-feedback";
import { generateMonthlyDrafts, markInvoicePaid, resolveDiscrepancy } from "../actions";

export const instant = false;

export default async function IntroducerInvoicesPage() {
  await requireArea("/admin/introducers");
  const rows = await db
    .select({
      invoice: schema.introducerInvoices,
      name: schema.introducers.legalName,
      fallback: schema.introducers.name,
    })
    .from(schema.introducerInvoices)
    .innerJoin(schema.introducers, eq(schema.introducers.id, schema.introducerInvoices.introducerId))
    .orderBy(desc(schema.introducerInvoices.createdAt));
  const month = previousMonth(amsterdamToday());
  const missingVat = await db
    .select({ id: schema.introducers.id, name: schema.introducers.legalName, fallback: schema.introducers.name })
    .from(schema.introducers)
    .where(and(eq(schema.introducers.status, "active"), isNull(schema.introducers.vatStatus)));
  return (
    <PageBody>
      <PageHeader title="Introducer invoices" description="Self-billing invoices stay out of Moneybird until they are approved or the 48-hour review ends." />
      {missingVat.length > 0 ? (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          VAT status must be set before invoicing: {missingVat.map((row) => row.name || row.fallback).join(", ")}.
        </p>
      ) : null}
      <p className="mt-3 text-sm"><Link href="/admin/introducers" className="underline">Back to introducers</Link></p>
      <ActionForm action={generateMonthlyDrafts} success="Monthly drafts generated." className="mt-5 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Month
          <input type="month" name="month" defaultValue={month} className={`${field} h-10`} />
        </label>
        <button className={`${btn.base} ${btn.primary} ${btn.md}`}>Generate Monthly Drafts</button>
      </ActionForm>
      <div className="mt-6 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="px-4 py-3">Invoice</th>
              <th className="px-4 py-3">Introducer</th>
              <th className="px-4 py-3">Period</th>
              <th className="px-4 py-3">Total</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ invoice, name, fallback }) => (
              <tr key={invoice.id} className="border-t border-zinc-100 align-top">
                <td className="px-4 py-3">
                  {invoice.invoiceNumber}
                  {invoice.pdfUrl ? <div><a className="text-xs underline" href={`/api/admin/introducers/file?key=${encodeURIComponent(invoice.pdfUrl)}`}>PDF</a></div> : null}
                </td>
                <td className="px-4 py-3">{name || fallback}</td>
                <td className="px-4 py-3">{invoice.billingPeriodStart} – {invoice.billingPeriodEnd}</td>
                <td className="px-4 py-3">{formatCurrency(invoice.totalIncVat / 100)}</td>
                <td className="px-4 py-3">
                  {invoice.status.replaceAll("_", " ")}
                  {invoice.discrepancyNote ? <p className="mt-1 max-w-xs text-xs text-zinc-500">{invoice.discrepancyNote}</p> : null}
                </td>
                <td className="px-4 py-3">
                  {invoice.status === "discrepancy_reported" ? (
                    <div className="flex flex-col gap-2">
                      <ActionForm action={resolveDiscrepancy} success="Review reopened."><input type="hidden" name="id" value={invoice.id} /><input type="hidden" name="action" value="reopen" /><button className={`${btn.base} ${btn.secondary} ${btn.sm}`}>Reopen review</button></ActionForm>
                      <ActionForm action={resolveDiscrepancy} success="Invoice approved."><input type="hidden" name="id" value={invoice.id} /><input type="hidden" name="action" value="approve" /><button className={`${btn.base} ${btn.primary} ${btn.sm}`}>Approve</button></ActionForm>
                    </div>
                  ) : null}
                  {invoice.status === "approved" ? (
                    <ActionForm action={markInvoicePaid} success="Marked paid."><input type="hidden" name="id" value={invoice.id} /><button className={`${btn.base} ${btn.primary} ${btn.sm}`}>Mark paid</button></ActionForm>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PageBody>
  );
}
