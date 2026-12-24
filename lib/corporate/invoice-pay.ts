import "server-only";
import { ensureConsolidatedPaymentUrl } from "./period-invoice";
import type { CorporatePaymentTerms } from "./portal-session";

/** Hosted Moneybird receipt for this period, creating and sending the sales invoice when needed. */
export async function invoiceReceiptUrl(accountId: string, paymentTermsDays: CorporatePaymentTerms | null, period: string) {
  return ensureConsolidatedPaymentUrl(accountId, paymentTermsDays, period);
}
