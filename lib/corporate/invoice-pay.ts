import "server-only";
import { consolidatedInvoiceFor, hostedPaymentUrl } from "./portal-invoices";
import type { CorporatePaymentTerms } from "./portal-session";

/** Hosted Moneybird receipt for this period, after any missing link has been filled in. */
export async function invoiceReceiptUrl(accountId: string, paymentTermsDays: CorporatePaymentTerms | null, period: string) {
  const invoice = await consolidatedInvoiceFor(accountId, paymentTermsDays, period);
  if (!invoice) return { error: "Invoice not found", status: 404 } as const;
  const receipt = hostedPaymentUrl(invoice.receiptUrl) ?? hostedPaymentUrl(invoice.paymentUrl);
  if (!receipt) return { error: "Receipt is not available", status: 404, invoice } as const;
  return { url: receipt, invoice } as const;
}
