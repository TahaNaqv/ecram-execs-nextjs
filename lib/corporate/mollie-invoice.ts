import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amountOf, centsOf, mollie, MollieError, type MolliePayment } from "@/lib/mollie/client";
import { isLoopbackOrigin, mollieConfig, safeCheckoutUrl } from "@/lib/mollie/config";
import { recordPayment } from "@/lib/moneybird/payments";
import { syncBookingPaymentStatus } from "@/lib/mollie/pay";
import { consolidatedInvoiceFor } from "./portal-invoices";
import { billingMonth, isBillingPeriod, periodInvoiceReference } from "./period-invoice";
import type { CorporatePaymentTerms } from "./portal-session";

const OPEN = new Set(["open", "pending", "authorized"]);

export const CORPORATE_CONSOLIDATED_TYPE = "corporate_consolidated_invoice";

async function invoiceNumberFor(accountId: string, period: string, stored?: string | null) {
  const month = billingMonth(period).replace("-", "");
  const sequence = period.length > 7 ? period.slice(8) : "";
  const shared = sequence ? `C-${month}-${sequence}` : `C-${month}`;
  if (stored?.trim().startsWith(`${shared}-`)) return stored.trim();
  const [contact] = await db
    .select({ kvkNumber: schema.corporateContacts.kvkNumber })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  return periodInvoiceReference(accountId, period, contact?.kvkNumber);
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
    if (existing.state === "paid" || existing.paidAt) return existing;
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

async function settleIncludedBookings(accountId: string, period: string, paidAt: Date, paymentId: string, mode: "test" | "live") {
  const invoice = await consolidatedInvoiceFor(accountId, null, period);
  if (!invoice) return;
  for (const line of invoice.lines) {
    if (line.paid || line.unpaidCents <= 0) continue;
    const mollieId = `${paymentId}:${line.requestId}`;
    const [existing] = await db
      .select({ id: schema.payments.id })
      .from(schema.payments)
      .where(eq(schema.payments.mollieId, mollieId))
      .limit(1);
    if (!existing) {
      await db.insert(schema.payments).values({
        requestId: line.requestId,
        reference: line.reference,
        mollieId,
        mode,
        purpose: "pay",
        status: "paid",
        amountCents: line.unpaidCents,
        paidAt,
      });
    }
    await db
      .update(schema.quoteRequests)
      .set({ paymentStatus: "PAID" })
      .where(eq(schema.quoteRequests.id, line.requestId));
    await db
      .update(schema.moneybirdInvoices)
      .set({ state: "paid", unpaidCents: 0, paidAt, updatedAt: new Date() })
      .where(and(eq(schema.moneybirdInvoices.requestId, line.requestId), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)));
    await recordPayment(line.requestId, line.unpaidCents, paidAt, mollieId).catch((err) =>
      console.error("[corporate] Moneybird settlement failed", line.reference, err instanceof Error ? err.message : err),
    );
    await syncBookingPaymentStatus(line.requestId).catch(() => undefined);
  }
}

export async function markConsolidatedPaid(accountId: string, period: string, paidAt: Date, paymentUrl?: string | null, paymentId?: string | null, mode?: "test" | "live") {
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
  const row = await periodRow(accountId, period);
  const settledId = paymentId || row?.molliePaymentId;
  if (settledId) {
    await settleIncludedBookings(accountId, period, paidAt, settledId, mode ?? mollieConfig()?.mode ?? "live");
  }
}

async function readPayment(id: string) {
  return mollie<MolliePayment>("GET", `payments/${encodeURIComponent(id)}`);
}

function paymentMatches(
  payment: MolliePayment,
  accountId: string,
  period: string,
  expectedCents: number,
) {
  const config = mollieConfig();
  if (!config) return false;
  if (process.env.NODE_ENV === "production" && (config.mode !== "live" || payment.mode !== "live")) return false;
  if (payment.mode !== config.mode) return false;
  if (payment.metadata?.type !== CORPORATE_CONSOLIDATED_TYPE) return false;
  if (payment.metadata?.corporateAccountId !== accountId) return false;
  if (payment.metadata?.period !== period) return false;
  return centsOf(payment.amount) === expectedCents;
}

/** Ask Mollie whether this consolidated payment is paid, using only the payment id stored on our row. */
export async function refreshConsolidatedPayment(accountId: string, period: string, _ignoredPaymentId?: string | null) {
  const row = await periodRow(accountId, period);
  if (!row) return row;
  if (row.state === "paid" || row.paidAt) {
    if (row.molliePaymentId) {
      await settleIncludedBookings(accountId, period, row.paidAt ?? new Date(), row.molliePaymentId, mollieConfig()?.mode ?? "live");
    }
    return periodRow(accountId, period);
  }
  const id = row.molliePaymentId;
  if (!id || !/^tr_\w{4,40}$/.test(id)) return row;
  try {
    const payment = await readPayment(id);
    const expected = row.totalCents ?? 0;
    if (!paymentMatches(payment, accountId, period, expected)) return row;
    if (payment.status === "paid") {
      await markConsolidatedPaid(accountId, period, payment.paidAt ? new Date(payment.paidAt) : new Date(), payment._links?.checkout?.href ?? row.paymentUrl, payment.id, payment.mode);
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
    await refreshConsolidatedPayment(accountId, row.period);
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
  if (!accountId || !period || !isBillingPeriod(period)) return false;
  if (row && payment.metadata.corporateAccountId && payment.metadata.corporateAccountId !== row.corporateAccountId) return true;
  if (!row) {
    const invoice = await consolidatedInvoiceFor(accountId, null, period);
    if (!invoice) return false;
    const number = await invoiceNumberFor(accountId, period, payment.metadata.invoiceNumber);
    await ensurePeriodRow(accountId, period, number, invoice.unpaidCents);
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ molliePaymentId: payment.id, updatedAt: new Date() })
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)));
  }
  await refreshConsolidatedPayment(accountId, period);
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
  if (!isBillingPeriod(period)) return { error: "Invoice not found", status: 404 };
  const invoice = await consolidatedInvoiceFor(accountId, paymentTermsDays, period);
  if (!invoice) return { error: "Invoice not found", status: 404 };

  const chargeCents = Math.round(Number(invoice.unpaidCents));
  if (!Number.isInteger(chargeCents) || chargeCents < 0) return { error: "Invoice amount is not valid.", status: 409 };
  const row = await ensurePeriodRow(accountId, period, invoice.invoiceNumber, chargeCents);
  if (invoice.status === "Paid" || row.state === "paid" || row.paidAt || chargeCents <= 0) return { receipt: true };

  const reusable = async (paymentId: string | null | undefined) => {
    if (!paymentId) return null;
    try {
      const payment = await readPayment(paymentId);
      const checkout = safeCheckoutUrl(payment._links?.checkout?.href, origin);
      if (OPEN.has(payment.status) && checkout && paymentMatches(payment, accountId, period, chargeCents)) return checkout;
    } catch (err) {
      console.error("[corporate] could not reuse Mollie checkout", period, err instanceof Error ? err.message : err);
    }
    return null;
  };

  if (row.molliePaymentId) {
    const refreshed = await refreshConsolidatedPayment(accountId, period);
    if (refreshed?.state === "paid" || refreshed?.paidAt) return { receipt: true };
    const existing = await reusable(refreshed?.molliePaymentId ?? row.molliePaymentId);
    if (existing) return { url: existing };
  }

  const config = mollieConfig();
  if (!config) return { error: "Mollie is not connected. Set MOLLIE_API_KEY.", status: 503 };
  if (process.env.NODE_ENV === "production" && config.mode !== "live") return { error: "Live payments are required.", status: 503 };
  if (chargeCents <= 0) return { error: "Nothing is left to pay on this invoice.", status: 409 };

  const redirectUrl = `${origin}/api/corporate/invoices/${encodeURIComponent(period)}/mollie-return?locale=${locale}`;
  const webhookUrl = isLoopbackOrigin(origin) ? null : `${origin}/api/mollie/webhook`;
  const amount = amountOf(chargeCents);
  const body = {
    amount,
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
  };
  const usableCheckout = (payment: MolliePayment) => {
    if (!paymentMatches(payment, accountId, period, chargeCents)) return null;
    if (!OPEN.has(payment.status)) return null;
    return safeCheckoutUrl(payment._links?.checkout?.href, origin);
  };
  try {
    const baseKey = `${accountId}:${period}:${chargeCents}`;
    let payment = await mollie<MolliePayment>("POST", "payments", body, baseKey);
    let checkout = usableCheckout(payment);
    // The first key returns the original payment. Once that checkout has expired, open a new one.
    if (!checkout) {
      payment = await mollie<MolliePayment>("POST", "payments", body, `${baseKey}:${payment.id || row.molliePaymentId || "retry"}`);
      checkout = usableCheckout(payment);
    }
    if (!checkout) {
      return { error: paymentMatches(payment, accountId, period, chargeCents) ? "Mollie did not return a checkout URL." : "Mollie payment did not match this invoice.", status: 502 };
    }
    await db
      .update(schema.corporatePeriodInvoices)
      .set({
        molliePaymentId: payment.id,
        paymentUrl: checkout,
        state: "open",
        totalCents: chargeCents,
        number: invoice.invoiceNumber,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)));
    return { url: checkout };
  } catch (err) {
    const error = err instanceof Error ? err.message.slice(0, 500) : "Payment could not be started.";
    console.error("[corporate] consolidated Mollie checkout failed", period, amount.value, error);
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ lastError: error, updatedAt: new Date() })
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
      .catch(() => undefined);
    return { error, status: 502 };
  }
}
