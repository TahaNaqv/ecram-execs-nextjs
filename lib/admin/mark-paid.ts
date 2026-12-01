import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { bookingReceivedCents, paidNet, syncBookingPaymentStatus } from "@/lib/mollie/pay";
import { mollieConfig } from "@/lib/mollie/config";
import { invoiceCents } from "@/lib/moneybird/invoice";
import { recordPayment } from "@/lib/moneybird/payments";
import { db, schema } from "@/lib/db";

const q = schema.quoteRequests;
const mb = schema.moneybirdInvoices;
const pay = schema.payments;

/**
 * Records the booking as fully settled for badges and Financials (actual received amounts).
 * Prefer clearing the live Moneybird invoice's unpaid balance (and registering it there when
 * recording is on); otherwise insert a manual payments row for any remainder. Never treats
 * booking Status alone as money received — this writes the receipt rows Financials sums.
 *
 * When Moneybird rejects a payment update, the local Moneybird invoice copy is left unchanged;
 * settlement still lands in the local payments table so Financials stay accurate.
 */
export async function settleBookingAsPaid(
  requestId: string,
  adminId: string | null,
): Promise<{ ok: true; cents: number } | { error: string }> {
  const [r] = await db.select().from(q).where(eq(q.id, requestId)).limit(1);
  if (!r) return { error: "Request not found." };

  const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null }) ?? 0;
  if (!(total > 0)) return { error: "Set an amount on the booking before marking it Paid." };

  const already = await bookingReceivedCents(requestId);
  const due = Math.max(0, total - already);
  const now = new Date();

  const [live] = await db
    .select()
    .from(mb)
    .where(and(eq(mb.requestId, requestId), eq(mb.kind, "invoice"), isNull(mb.creditedAt)))
    .orderBy(desc(mb.createdAt))
    .limit(1);

  if (live) {
    // Push settlement to Moneybird when possible. On reject/busy/failure, leave the local invoice
    // copy untouched so a later refresh can still see the true remote unpaid balance.
    let moneybirdOk = true;
    if (due > 0 && live.moneybirdId) {
      try {
        const outcome = await recordPayment(requestId, due, now, `admin-paid-${requestId}`);
        if (outcome === "failed" || outcome === "busy") {
          moneybirdOk = false;
          console.error(`[mark-paid] Moneybird record for ${r.reference}: ${outcome}`);
        }
      } catch (err) {
        moneybirdOk = false;
        console.error(`[mark-paid] Moneybird record for ${r.reference}:`, err instanceof Error ? err.message : err);
      }
    }
    if (moneybirdOk) {
      await db
        .update(mb)
        .set({
          unpaidCents: 0,
          state: "paid",
          paidAt: live.paidAt ?? now,
          totalCents: total,
          updatedAt: now,
        })
        .where(eq(mb.id, live.id));
    }
  }

  // Always keep a local receipt row too: Financials can take Mollie/manual paid when a Moneybird
  // refresh later reopens unpaid on the invoice copy.
  const mode = mollieConfig()?.mode ?? "test";
  const recorded = await paidNet(requestId, mode);
  const gap = Math.max(0, total - recorded);
  if (gap > 0) {
    await db.insert(pay).values({
      requestId,
      reference: r.reference,
      mode,
      purpose: "pay",
      status: "paid",
      amountCents: gap,
      method: "manual",
      paidAt: now,
    });
  }

  await syncBookingPaymentStatus(requestId);
  // Activity for the status change is logged by updateRequest; note the settlement amount here.
  await db.insert(schema.requestEvents).values({
    requestId,
    adminId,
    event: "paid",
    params: { amount: (total / 100).toFixed(2), method: "manual" },
  });

  return { ok: true, cents: total };
}
