import "server-only";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { centsFromMoney, moneybird, moneyFromCents, MoneybirdError } from "./client";
import { moneybirdConfig } from "./config";
import { fromInvoice, getInvoice, isSent, lease, liveFeeInvoice, liveInvoice, release } from "./sync";
import { allocatePayment } from "./terms";

/**
 * Online payments (lib/mollie) in the books: a payment the customer made is recorded on the booking's Moneybird invoice,
 * and a refund on its credit invoice, each exactly once. Moneybird has no idempotency key, so every write is checked
 * against the invoice's own payments first (by Mollie's transaction id), under the invoice row's lease.
 *
 * Recorded as a payment "without proof": the client's Moneybird has no bank or Mollie account connected (14 Nov 2026).
 * When the accountant connects Mollie in Moneybird (which then matches payments itself), set MOLLIE_MONEYBIRD_RECORD=off.
 */

type MbPayment = { transaction_identifier?: string | null; price?: string };
type Outcome = "done" | "off" | "no_invoice" | "busy" | "failed";

export { recordingOn } from "./recording";
import { recordingOn } from "./recording";

const amsterdamDate = (at: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

type Sent = { id: string; moneybirdId: string; reference: string };
const sentRow = (row: Awaited<ReturnType<typeof liveInvoice>>): Sent | null =>
  row && isSent(row) && row.moneybirdId ? { id: row.id, moneybirdId: row.moneybirdId, reference: row.reference } : null;

/**
 * What the booking's sent invoices still have open, asked of Moneybird now (the sweep's copy can be ten minutes old):
 * the main invoice, plus the booking fee's own for a company on a payment window. Null without a sent invoice.
 */
export async function invoiceOpenCents(requestId: string): Promise<number | null> {
  const parts = await invoiceOpenParts(requestId);
  return parts ? (parts.fee ?? 0) + (parts.main ?? 0) : null;
}

/**
 * The same, per invoice: what the booking fee's own invoice has open (null: there is none, or it is not sent) and what
 * the main invoice has open. "Pay now" pays the booking fee's invoice first, then the rest (the client, 31 Dec 2026).
 * Null without a sent invoice.
 */
export async function invoiceOpenParts(requestId: string): Promise<{ fee: number | null; main: number | null } | null> {
  if (!moneybirdConfig()) return null;
  const open = async (row: Sent | null, stored?: { totalCents: number | null; unpaidCents: number | null } | null) => {
    if (!row) return null;
    const inv = await getInvoice(row.moneybirdId);
    if (!inv) return null;
    const unpaid = Math.max(0, centsFromMoney(inv.total_unpaid));
    // The in-memory mock forgets invoices after a restart and answers with zeros. The stored invoice still has the open amount.
    if (unpaid === 0 && centsFromMoney(inv.total_price_incl_tax) === 0 && (stored?.totalCents ?? 0) > 0) {
      return stored?.unpaidCents ?? stored?.totalCents ?? 0;
    }
    return unpaid;
  };
  const feeRow = await liveFeeInvoice(requestId);
  const mainRow = await liveInvoice(requestId);
  const fee = await open(sentRow(feeRow), feeRow);
  const main = await open(sentRow(mainRow), mainRow);
  return fee == null && main == null ? null : { fee, main };
}

/** What this online payment (Mollie's id) has already put on the invoice, and what the invoice still has open. */
function slot(inv: { total_unpaid: string }, transactionId: string): { open: number; already: number } {
  const mine = ((inv as unknown as { payments?: MbPayment[] }).payments ?? []).filter((p) => p.transaction_identifier === transactionId);
  return { open: Math.max(0, centsFromMoney(inv.total_unpaid)), already: mine.reduce((sum, p) => sum + centsFromMoney(p.price), 0) };
}

async function recordOn(rowId: string, moneybirdId: string, cents: number, at: Date, transactionId: string, capAtOpen = false): Promise<Outcome> {
  try {
    const inv = await getInvoice(moneybirdId);
    if (!inv) {
      await release(rowId);
      return "no_invoice";
    }
    const known = ((inv as unknown as { payments?: MbPayment[] }).payments ?? []).some((p) => p.transaction_identifier === transactionId);
    // A kept service fee's own invoice takes only the fee, whatever was paid (plan C paid everything; the rest is refunded)
    if (capAtOpen && cents > 0) cents = Math.min(cents, Math.max(0, centsFromMoney(inv.total_unpaid)));
    if (!known && cents !== 0) {
      await moneybird("POST", `sales_invoices/${moneybirdId}/payments.json`, {
        payment: {
          payment_date: amsterdamDate(at),
          price: moneyFromCents(cents),
          transaction_identifier: transactionId,
          manual_payment_action: "payment_without_proof",
        },
      });
    }
    const fresh = await getInvoice(moneybirdId);
    await release(rowId, fresh ? { ...fromInvoice(fresh), lastError: null } : {});
    return "done";
  } catch (err) {
    console.error(`[moneybird] recording ${transactionId} failed:`, err instanceof Error ? err.message : err);
    await release(rowId, { lastError: err instanceof MoneybirdError ? err.message.slice(0, 500) : "recording a payment failed" });
    return "failed";
  }
}

/** Records a customer's payment on the booking's invoice. "no_invoice" when there is none (yet): the sweep tries again. */
export async function recordPayment(requestId: string, cents: number, paidAt: Date, transactionId: string): Promise<Outcome> {
  if (!recordingOn()) return "off";
  const fee = sentRow(await liveFeeInvoice(requestId));
  const main = sentRow(await liveInvoice(requestId));
  if (!fee && !main) return "no_invoice";
  if (!fee) {
    if (!(await lease(main!.id))) return "busy";
    return recordOn(main!.id, main!.moneybirdId, cents, paidAt, transactionId, main!.reference.endsWith("-FEE"));
  }
  // A company on a payment window has two invoices: the payment settles the booking fee's first, then the rest of the
  // fare. Each invoice is checked for this payment before anything is written, so a run that stopped half-way is finished
  // and never written twice.
  if (!(await lease(fee.id))) return "busy";
  let toMain = 0;
  let left = 0;
  try {
    const feeInv = await getInvoice(fee.moneybirdId);
    if (!feeInv) {
      await release(fee.id);
      return "no_invoice";
    }
    const mainInv = main ? await getInvoice(main.moneybirdId) : null;
    const mainSlot = mainInv ? slot(mainInv, transactionId) : null;
    const split = allocatePayment(cents, slot(feeInv, transactionId), mainSlot);
    if (split.fee > 0) {
      await moneybird("POST", `sales_invoices/${fee.moneybirdId}/payments.json`, {
        payment: { payment_date: amsterdamDate(paidAt), price: moneyFromCents(split.fee), transaction_identifier: transactionId, manual_payment_action: "payment_without_proof" },
      });
    }
    const fresh = split.fee > 0 ? await getInvoice(fee.moneybirdId) : feeInv;
    await release(fee.id, fresh ? { ...fromInvoice(fresh), lastError: null } : {});
    toMain = mainSlot && mainSlot.already === 0 ? split.main : 0;
    left = main && mainInv ? 0 : split.left;
  } catch (err) {
    console.error(`[moneybird] recording ${transactionId} failed:`, err instanceof Error ? err.message : err);
    await release(fee.id, { lastError: err instanceof MoneybirdError ? err.message.slice(0, 500) : "recording a payment failed" });
    return "failed";
  }
  // More than the booking fee's invoice had open, and the rest of the fare is not invoiced yet: tried again once it is
  if (left > 0) return "no_invoice";
  if (!main || toMain <= 0) return "done";
  if (!(await lease(main.id))) return "busy";
  return recordOn(main.id, main.moneybirdId, toMain, paidAt, transactionId);
}

/** Records a refund on the credit invoice that gave the money back (a negative payment settles it). */
export async function recordRefund(requestId: string, cents: number, at: Date, transactionId: string): Promise<Outcome> {
  if (!recordingOn()) return "off";
  const t = schema.moneybirdInvoices;
  const [credit] = await db
    .select()
    .from(t)
    .where(and(eq(t.requestId, requestId), eq(t.kind, "credit"), isNotNull(t.number)))
    .orderBy(desc(t.createdAt))
    .limit(1);
  if (!credit?.moneybirdId) return "no_invoice";
  if (!(await lease(credit.id))) return "busy";
  return recordOn(credit.id, credit.moneybirdId, -cents, at, transactionId);
}
