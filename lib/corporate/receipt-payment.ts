import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { configuredOrigin } from "@/lib/site-origin";
import { amountOf, centsOf, mollie, type MolliePayment } from "@/lib/mollie/client";
import { isLoopbackOrigin, mollieConfig, safeCheckoutUrl, webhookOrigin } from "@/lib/mollie/config";
import { publicOrigin } from "@/lib/mollie/origin";

const OPEN = ["creating", "open", "pending", "authorized"] as const;

async function notifyUrl() {
  const configured = webhookOrigin();
  if (configured) return configured;
  const origin = await publicOrigin();
  return origin && !isLoopbackOrigin(origin) ? origin : null;
}

async function checkoutFromRow(row: typeof schema.payments.$inferSelect) {
  const site = await publicOrigin();
  const saved = safeCheckoutUrl(row.checkoutUrl, site);
  if (row.status === "open" && saved) return saved;
  if (!row.mollieId) return null;
  const payment = await mollie<MolliePayment>("GET", `payments/${encodeURIComponent(row.mollieId)}`);
  await db
    .update(schema.payments)
    .set({
      status: payment.status,
      method: payment.method ?? null,
      checkoutUrl: payment._links?.checkout?.href ?? null,
      dashboardUrl: payment._links?.dashboard?.href ?? null,
      paidAt: payment.paidAt ? new Date(payment.paidAt) : null,
      updatedAt: new Date(),
    })
    .where(eq(schema.payments.id, row.id));
  return payment.status === "open" ? safeCheckoutUrl(payment._links?.checkout?.href, site) : null;
}

/**
 * Pay from the local Moneybird receipt. Real Moneybird receipts collect the payment themselves.
 * Corporate credit terms hide the booking Pay button, so this checkout is opened from the receipt.
 */
function mockReceipt(moneybirdId: string) {
  const origin = configuredOrigin() ?? "http://localhost:3000";
  return `${origin}/api/moneybird/external/${encodeURIComponent(moneybirdId)}/sales_invoice`;
}

export async function startReceiptPayment(moneybirdId: string): Promise<{ url: string } | { error: string; status: number }> {
  const token = process.env.MONEYBIRD_TOKEN?.trim() || process.env.MONEYBIRD_API_TOKEN?.trim() || "";
  const mock = token === "mock" || token.startsWith("mock");
  if (!mock || !moneybirdId.startsWith("mock_")) return { error: "Receipt payment is not available", status: 404 };
  const [invoice] = await db
    .select()
    .from(schema.moneybirdInvoices)
    .where(and(eq(schema.moneybirdInvoices.moneybirdId, moneybirdId), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)))
    .limit(1);
  if (!invoice?.requestId) return { error: "Invoice not found", status: 404 };
  if (invoice.state === "paid" || invoice.paidAt || (invoice.unpaidCents ?? invoice.totalCents ?? 0) <= 0) {
    return { url: mockReceipt(moneybirdId) };
  }

  const config = mollieConfig();
  const origin = await publicOrigin();
  if (!config || !origin) return { error: "Payment could not be started", status: 503 };

  const amountCents = invoice.unpaidCents ?? invoice.totalCents ?? 0;
  if (amountCents <= 0) return { error: "Nothing to pay", status: 409 };

  const [booking] = await db
    .select({ id: schema.quoteRequests.id, reference: schema.quoteRequests.reference, locale: schema.quoteRequests.locale })
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, invoice.requestId))
    .limit(1);
  if (!booking) return { error: "Invoice not found", status: 404 };

  const [existing] = await db
    .select()
    .from(schema.payments)
    .where(and(eq(schema.payments.requestId, booking.id), eq(schema.payments.mode, config.mode), inArray(schema.payments.status, [...OPEN])))
    .orderBy(desc(schema.payments.createdAt))
    .limit(1);
  if (existing) {
    const reused = await checkoutFromRow(existing);
    if (reused) return { url: reused };
  }

  const [row] = await db
    .insert(schema.payments)
    .values({
      requestId: booking.id,
      reference: booking.reference,
      mode: config.mode,
      purpose: "pay",
      status: "creating",
      amountCents,
      claimedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return { error: "Payment is already being started", status: 409 };

  const returnUrl = `${origin}/api/mollie/return?${new URLSearchParams({ for: "moneybird-receipt", id: moneybirdId })}`;
  try {
    const webhook = await notifyUrl();
    const payment = await mollie<MolliePayment>(
      "POST",
      "payments",
      {
        amount: amountOf(amountCents),
        description: `Ecram Execs invoice ${invoice.number ?? booking.reference}`,
        redirectUrl: returnUrl,
        ...(webhook ? { webhookUrl: `${webhook}/api/mollie/webhook` } : {}),
        metadata: { requestId: booking.id },
        locale: booking.locale === "nl" ? "nl_NL" : "en_GB",
      },
      row.id,
    );
    if (payment.mode !== config.mode || centsOf(payment.amount) !== amountCents) throw new Error("Mollie payment did not match the invoice");
    await db
      .update(schema.payments)
      .set({
        mollieId: payment.id,
        status: payment.status,
        method: payment.method ?? null,
        checkoutUrl: payment._links?.checkout?.href ?? null,
        dashboardUrl: payment._links?.dashboard?.href ?? null,
        claimedAt: null,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.payments.id, row.id));
    const url = safeCheckoutUrl(payment._links?.checkout?.href, origin);
    if (!url) return { error: "Payment could not be started", status: 502 };
    return { url };
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 500) : "Payment could not be started";
    console.error("[corporate] receipt payment failed", message);
    await db.update(schema.payments).set({ status: "failed", claimedAt: null, lastError: message, updatedAt: new Date() }).where(eq(schema.payments.id, row.id));
    return { error: "Payment could not be started", status: 502 };
  }
}
