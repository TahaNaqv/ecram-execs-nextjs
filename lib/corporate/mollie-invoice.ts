import "server-only";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amountOf, centsOf, mollie, MollieError, type MolliePayment } from "@/lib/mollie/client";
import { isLoopbackOrigin, mollieConfig, safeCheckoutUrl } from "@/lib/mollie/config";
import { consolidatedInvoiceFor } from "./portal-invoices";
import type { CorporatePaymentTerms } from "./portal-session";

const OPEN = new Set(["open", "pending", "authorized"]);

export const CORPORATE_CONSOLIDATED_TYPE = "corporate_consolidated_invoice";

function invoiceNumberOf(period: string, stored?: string | null) {
  return stored?.trim() || `C-${period.replace("-", "")}`;
}

async function periodRow(accountId: string, period: string) {
  const [row] = await db
    .select()
    .from(schema.corporatePeriodInvoices)
    .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
    .limit(1);
  return row ?? null;
}

async function ensurePeriodRow(accountId: string, period: string, invoiceNumber: string, totalCents: number) {
  const existing = await periodRow(accountId, period);
  if (existing) {
    if ((existing.totalCents ?? 0) !== totalCents || existing.number !== invoiceNumber) {
      await db
        .update(schema.corporatePeriodInvoices)
        .set({ totalCents, number: invoiceNumber, reference: invoiceNumber, updatedAt: new Date() })
        .where(eq(schema.corporatePeriodInvoices.id, existing.id));
    }
    return (await periodRow(accountId, period))!;
  }
  const [created] = await db
    .insert(schema.corporatePeriodInvoices)
    .values({
      corporateAccountId: accountId,
      period,
      reference: invoiceNumber,
      number: invoiceNumber,
      state: "open",
      totalCents,
    })
    .onConflictDoNothing()
    .returning();
  return created ?? (await periodRow(accountId, period))!;
}

export async function markConsolidatedPaid(accountId: string, period: string, paidAt: Date, paymentUrl?: string | null) {
  await db
    .update(schema.corporatePeriodInvoices)
    .set({
      state: "paid",
      paidAt,
      lastError: null,
      ...(paymentUrl ? { paymentUrl, url: paymentUrl } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)));
}

async function readPayment(id: string) {
  return mollie<MolliePayment>("GET", `payments/${encodeURIComponent(id)}`);
}

/** Ask Mollie whether this consolidated payment is paid, and store that before the webhook arrives. */
export async function refreshConsolidatedPayment(accountId: string, period: string, paymentId?: string | null) {
  const row = await periodRow(accountId, period);
  if (!row) return row;
  if (row.state === "paid" || row.paidAt) return row;
  const id = paymentId?.trim() || row.molliePaymentId;
  if (!id || !/^tr_\w{4,40}$/.test(id)) return row;
  if (row.molliePaymentId && row.molliePaymentId !== id) return row;
  try {
    const payment = await readPayment(id);
    if (payment.metadata?.type && payment.metadata.type !== CORPORATE_CONSOLIDATED_TYPE) return row;
    if (payment.metadata?.corporateAccountId && payment.metadata.corporateAccountId !== accountId) return row;
    if (payment.metadata?.period && payment.metadata.period !== period) return row;
    const expected = row.totalCents ?? 0;
    if (expected > 0 && centsOf(payment.amount) !== expected) return row;
    if (payment.status === "paid") {
      await markConsolidatedPaid(accountId, period, payment.paidAt ? new Date(payment.paidAt) : new Date());
    } else {
      await db
        .update(schema.corporatePeriodInvoices)
        .set({
          molliePaymentId: payment.id,
          paymentUrl: payment._links?.checkout?.href ?? row.paymentUrl,
          updatedAt: new Date(),
        })
        .where(eq(schema.corporatePeriodInvoices.id, row.id));
    }
  } catch (err) {
    console.error("[corporate] consolidated Mollie refresh failed", period, err instanceof Error ? err.message : err);
  }
  return periodRow(accountId, period);
}

export async function refreshConsolidatedPayments(accountId: string) {
  const rows = await db
    .select({ period: schema.corporatePeriodInvoices.period, molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId, state: schema.corporatePeriodInvoices.state, paidAt: schema.corporatePeriodInvoices.paidAt })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId));
  for (const row of rows) {
    if (!row.molliePaymentId || row.state === "paid" || row.paidAt) continue;
    await refreshConsolidatedPayment(accountId, row.period, row.molliePaymentId);
  }
}

/** Webhook: Mollie sent only the payment id. Look the payment up and mark the matching consolidated invoice paid. */
export async function refreshCorporatePaymentByMollieId(mollieId: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.molliePaymentId, mollieId))
    .limit(1);
  let payment: MolliePayment;
  try {
    payment = await readPayment(mollieId);
  } catch (err) {
    if (err instanceof MollieError && err.status === 404) return Boolean(row);
    throw err;
  }
  if (payment.metadata?.type !== CORPORATE_CONSOLIDATED_TYPE) return Boolean(row);
  const accountId = row?.corporateAccountId || payment.metadata.corporateAccountId;
  const period = row?.period || payment.metadata.period;
  if (!accountId || !period || !/^\d{4}-\d{2}$/.test(period)) return false;
  if (row && payment.metadata.corporateAccountId && payment.metadata.corporateAccountId !== row.corporateAccountId) return true;
  if (!row) {
    await ensurePeriodRow(accountId, period, invoiceNumberOf(period, payment.metadata.invoiceNumber), centsOf(payment.amount));
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ molliePaymentId: payment.id, updatedAt: new Date() })
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)));
  }
  await refreshConsolidatedPayment(accountId, period, payment.id);
  return true;
}

export function receiptPath(locale: string, period: string, paymentId?: string | null) {
  const path = `/${locale}/corporate-partner/account/billing/receipt/${period}`;
  return paymentId ? `${path}?paymentId=${encodeURIComponent(paymentId)}` : path;
}

/** Create or reuse a Mollie checkout for this consolidated invoice. */
export async function startConsolidatedCheckout(
  accountId: string,
  paymentTermsDays: CorporatePaymentTerms | null,
  period: string,
  origin: string,
  locale: "en" | "nl",
): Promise<{ url: string } | { receipt: true } | { error: string; status: number }> {
  if (!/^\d{4}-\d{2}$/.test(period)) return { error: "Invoice not found", status: 404 };
  const invoice = await consolidatedInvoiceFor(accountId, paymentTermsDays, period);
  if (!invoice) return { error: "Invoice not found", status: 404 };

  const row = await ensurePeriodRow(accountId, period, invoice.invoiceNumber, invoice.totalCents);
  if (invoice.status === "Paid" || row.state === "paid" || row.paidAt) return { receipt: true };

  if (row.molliePaymentId) {
    const refreshed = await refreshConsolidatedPayment(accountId, period, row.molliePaymentId);
    if (refreshed?.state === "paid" || refreshed?.paidAt) return { receipt: true };
    try {
      const payment = await readPayment(row.molliePaymentId);
      const checkout = safeCheckoutUrl(payment._links?.checkout?.href, origin);
      if (OPEN.has(payment.status) && checkout && centsOf(payment.amount) === invoice.totalCents) return { url: checkout };
    } catch (err) {
      console.error("[corporate] could not reuse Mollie checkout", period, err instanceof Error ? err.message : err);
    }
  }

  const config = mollieConfig();
  if (!config) return { error: "Mollie is not connected. Set MOLLIE_API_KEY.", status: 503 };
  if (invoice.totalCents <= 0) return { error: "Nothing is left to pay on this invoice.", status: 409 };

  const redirectUrl = `${origin}/api/corporate/invoices/${encodeURIComponent(period)}/mollie-return?locale=${locale}`;
  const webhookUrl = isLoopbackOrigin(origin) ? null : `${origin}/api/mollie/webhook`;
  try {
    const payment = await mollie<MolliePayment>(
      "POST",
      "payments",
      {
        amount: amountOf(invoice.totalCents),
        description: `Ecram Execs Consolidated Invoice ${invoice.invoiceNumber}`,
        redirectUrl,
        ...(webhookUrl ? { webhookUrl } : {}),
        metadata: {
          type: CORPORATE_CONSOLIDATED_TYPE,
          period,
          invoiceNumber: invoice.invoiceNumber,
          corporateAccountId: accountId,
        },
        locale: locale === "nl" ? "nl_NL" : "en_GB",
      },
      `${accountId}:${period}:${invoice.totalCents}:${Date.now()}`,
    );
    if (payment.mode !== config.mode || centsOf(payment.amount) !== invoice.totalCents) {
      return { error: "Mollie payment did not match this invoice.", status: 502 };
    }
    const checkout = safeCheckoutUrl(payment._links?.checkout?.href, origin);
    if (!checkout) return { error: "Mollie did not return a checkout URL.", status: 502 };
    await db
      .update(schema.corporatePeriodInvoices)
      .set({
        molliePaymentId: payment.id,
        paymentUrl: checkout,
        state: "open",
        totalCents: invoice.totalCents,
        number: invoice.invoiceNumber,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)));
    return { url: checkout };
  } catch (err) {
    const error = err instanceof Error ? err.message.slice(0, 500) : "Payment could not be started.";
    console.error("[corporate] consolidated Mollie checkout failed", period, error);
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ lastError: error, updatedAt: new Date() })
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
      .catch(() => undefined);
    return { error, status: 502 };
  }
}
