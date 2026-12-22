import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Introducer, IntroducerInvoice, IntroducerInvoiceLine } from "@/lib/db/schema";
import { formatRate } from "./tier";

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const euro = (cents: number) =>
  (cents / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const longDate = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));

function vatCopy(status: Introducer["vatStatus"]) {
  if (status === "eu_reverse_charge") {
    return {
      label: "VAT (0% reverse charge)",
      note: "VAT reverse-charged to the customer under Article 196 of Council Directive 2006/112/EC. No Dutch VAT is charged on this self-billing invoice.",
    };
  }
  if (status === "non_vat") {
    return {
      label: "VAT (0%)",
      note: "The supplier is not registered for VAT. No VAT is charged on this self-billing invoice.",
    };
  }
  return {
    label: "VAT (21% BTW)",
    note: "Dutch domestic VAT applied at 21% BTW (NL_VAT_21) in accordance with Wet op de omzetbelasting 1968. Supplier is VAT-registered in the Netherlands.",
  };
}

function lineRow(line: IntroducerInvoiceLine) {
  const title =
    line.kind === "adjustment"
      ? `Adjustment / Credit (Art. 4.3) — ${esc(line.note ?? "Prior-period booking refund")}<br><span style="font-weight:400">${esc(line.companyName)}</span>`
      : esc(line.companyName);
  return `<tr>
    <td>${title}</td>
    <td>Account Year ${line.accountYear} · ${esc(formatRate(line.rateBp))}</td>
    <td class="num">€ ${euro(line.netPaidCents)}</td>
    <td class="num">€ ${euro(line.commissionCents)}</td>
  </tr>`;
}

export async function renderInvoiceHtml(input: {
  invoice: IntroducerInvoice;
  introducer: Introducer;
  draft: boolean;
  issueDate: string;
}) {
  const template = await readFile(path.join(process.cwd(), "templates/invoices/ecram_execs_self_billing_invoice_template_v2.html"), "utf8");
  const vat = vatCopy(input.introducer.vatStatus);
  const company = input.introducer.companyName?.trim() || input.introducer.legalName || input.introducer.name;
  const legal = input.introducer.legalName?.trim() || input.introducer.name;
  const banner = input.draft
    ? `<div class="sample-banner"><span class="sample-banner-badge">DRAFT — PENDING REVIEW</span><span>Figures are open for review for 48 hours. This draft is not a final tax document.</span></div>`
    : "";
  const due = input.invoice.dueDate ? `By ${longDate(input.invoice.dueDate)}` : "Within 5 banking days of approval";
  const values: Record<string, string> = {
    invoice_number: esc(input.invoice.invoiceNumber),
    issue_date: esc(longDate(input.issueDate)),
    commission_period: esc(`${longDate(input.invoice.billingPeriodStart)} – ${longDate(input.invoice.billingPeriodEnd)}`),
    payment_terms: "Within 5 banking days of approval",
    introducer_company_name: esc(company),
    introducer_legal_name: esc(legal === company ? (input.introducer.titlePosition ?? "") : `Attn: ${legal}`),
    introducer_address: esc(input.introducer.legalBillingAddress ?? ""),
    introducer_kvk: esc(input.introducer.registrationNumber ?? "—"),
    introducer_vat_number: esc(input.introducer.vatNumber ?? "—"),
    ecram_vat_number: esc(process.env.ECRAM_BTW_NUMBER?.trim() || "[TO BE FILLED — ECRAM EXECS BTW NO.]"),
    line_items_rows: input.invoice.lineItems.map(lineRow).join("\n") || `<tr><td colspan="4">No commission in this period.</td></tr>`,
    adjustment_row: "",
    introducer_bank_account_holder: esc(input.introducer.accountHolderName ?? ""),
    introducer_iban: esc(input.introducer.iban ?? ""),
    introducer_bic: esc(input.introducer.bicSwift ?? ""),
    payout_due_date: esc(due),
    subtotal_ex_vat: euro(input.invoice.subtotalExVat),
    vat_label: esc(vat.label),
    vat_amount: euro(input.invoice.vatAmount),
    total_payable_eur: euro(input.invoice.totalIncVat),
    vat_legal_note: esc(vat.note),
    sample_banner: banner,
  };
  return template.replace(/\{\{([a-z0-9_]+)\}\}/g, (_, key: string) => values[key] ?? "");
}
