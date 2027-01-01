import "server-only";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { CorporatePeriodSettlement } from "@/lib/db/schema";
import { amountOf, mollie, MollieError, type MolliePayment } from "@/lib/mollie/client";
import { isLoopbackOrigin, mollieConfig, mollieLiveSite, safeCheckoutUrl } from "@/lib/mollie/config";
import { recordingOn, recordPayment } from "@/lib/moneybird/payments";
import { syncBookingPaymentStatus } from "@/lib/mollie/pay";
import { notifyTeamSupersededConsolidatedPayment } from "@/lib/email";
import { allocatePaidAmount, checkoutIsDead, oldestFirst, type Allocation } from "./allocation";
import { consolidatedInvoiceFor, listConsolidatedInvoicesFor, payableLinesForPeriod, type SettlementBooking } from "./portal-invoices";
import { corporateMonthlyTerms, type CorporatePaymentTerms } from "./portal-session";
import { billingMonth, canonicalPeriod, isBillingPeriod } from "./period-invoice";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { syncCompanyBookings } from "@/lib/introducers/revenue";

/**
 * "Pay now" on a month of the company's statement: one Mollie payment for everything the month's invoices have open.
 *
 * The statement is a convenience (the client, 30 Dec 2026): each booking keeps its own Moneybird invoices, and a month's
 * payment is split into one payment per booking (`payments.mollie_id = "<tr_id>:<bookingId>"`), each recorded on that
 * booking's invoices. The rules that keep money from going missing:
 *
 * - Every paid Mollie payment that carries our metadata for this account, month and mode is recorded, whatever the
 *   month row says now. What was ACTUALLY paid is spread over the lines still due (the checkout's own lines first,
 *   oldest first); anything left over is kept on the row and reported to the team, never dropped.
 * - A stored checkout id is forgotten only when Mollie says it is canceled, expired or failed. A checkout that had to
 *   be replaced while it could still be paid stays on the row's watch list.
 * - A booking is marked paid only when what was received covers its whole total (lib/mollie/pay.ts), and its Moneybird
 *   rows change only through what Moneybird answers when the payment is recorded.
 */

const OPEN = new Set(["open", "pending", "authorized"]);

export const CORPORATE_CONSOLIDATED_TYPE = "corporate_consolidated_invoice";

type PeriodRow = typeof schema.corporatePeriodInvoices.$inferSelect;
const t = schema.corporatePeriodInvoices;

function expectedMode(config: { mode: "test" | "live" }): "test" | "live" {
  if (mollieLiveSite() || config.mode === "live") return "live";
  return "test";
}

function paidCentsOf(payment: MolliePayment) {
  if (payment.amount?.currency !== "EUR") return null;
  const cents = Math.round(Number(payment.amount.value) * 100);
  return Number.isInteger(cents) ? cents : null;
}

function allocationId(paymentId: string, requestId: string) {
  return `${paymentId}:${requestId}`;
}

const euro = (cents: number) => (cents / 100).toFixed(2);

async function periodRow(accountId: string, period: string) {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.corporateAccountId, accountId), eq(t.period, period)))
    .limit(1);
  return row ?? null;
}

function snapshotLines(lines: SettlementBooking[]): CorporatePeriodSettlement["bookings"] {
  return lines.map((line) => ({ requestId: line.requestId, reference: line.reference, unpaidCents: line.unpaidCents, pickupAt: line.pickupAt ?? null }));
}

function sameSnapshot(stored: CorporatePeriodSettlement | null | undefined, lines: SettlementBooking[]) {
  const previous = stored?.bookings ?? [];
  if (previous.length !== lines.length) return false;
  return previous.every((row, index) => row.requestId === lines[index]?.requestId && row.unpaidCents === lines[index]?.unpaidCents);
}

const supersededIds = (row: Pick<PeriodRow, "settlement">) => (row.settlement?.supersededPaymentIds ?? []).filter((id) => /^tr_\w{4,40}$/.test(id));
const settledList = (row: Pick<PeriodRow, "settlement">) => row.settlement?.settled ?? [];

/** The month row, made when it is missing. It never touches a stored checkout: that is startConsolidatedCheckout's. */
async function ensurePeriodRow(accountId: string, period: string, statementNumber: string) {
  const existing = await periodRow(accountId, period);
  if (existing) {
    if (existing.number !== statementNumber || existing.reference !== statementNumber) {
      await db.update(t).set({ number: statementNumber, reference: statementNumber, updatedAt: new Date() }).where(eq(t.id, existing.id));
      return (await periodRow(accountId, period))!;
    }
    return existing;
  }
  const [created] = await db
    .insert(t)
    .values({ corporateAccountId: accountId, period, reference: statementNumber, number: statementNumber, state: "open", totalCents: 0 })
    .onConflictDoNothing()
    .returning();
  return created ?? (await periodRow(accountId, period))!;
}

type BookingPayState = {
  id: string;
  status: string;
  paymentStatus: string | null;
  declinedAt: Date | null;
  pickupAt: string | null;
  quotedAmount: string | null;
  priceEstimate: { total?: unknown } | null;
  paidCents: number;
  refundedCents: number;
};

async function bookingPayState(requestId: string): Promise<BookingPayState | null> {
  const [booking] = await db
    .select({
      id: schema.quoteRequests.id,
      status: schema.quoteRequests.status,
      paymentStatus: schema.quoteRequests.paymentStatus,
      declinedAt: schema.quoteRequests.declinedAt,
      pickupAt: schema.quoteRequests.pickupAt,
      quotedAmount: schema.quoteRequests.quotedAmount,
      priceEstimate: schema.quoteRequests.priceEstimate,
    })
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, requestId))
    .limit(1);
  if (!booking) return null;
  const pays = await db
    .select({
      status: schema.payments.status,
      amountCents: schema.payments.amountCents,
      refundedCents: schema.payments.refundedCents,
      chargedBackCents: schema.payments.chargedBackCents,
    })
    .from(schema.payments)
    .where(eq(schema.payments.requestId, requestId));
  let paidCents = 0;
  let refundedCents = 0;
  for (const pay of pays) {
    if (pay.status !== "paid") continue;
    refundedCents += pay.refundedCents + pay.chargedBackCents;
    paidCents += Math.max(0, pay.amountCents - pay.refundedCents - pay.chargedBackCents);
  }
  return { ...booking, paidCents, refundedCents };
}

function bookingTotalCents(booking: BookingPayState) {
  const euros = bookingTotalEuros(booking);
  return euros ? Math.round(Number(euros) * 100) : 0;
}

function fullyRefunded(booking: BookingPayState) {
  return booking.refundedCents > 0 && booking.paidCents <= 0;
}

/** What each line still has open now: never more than the line asked for, nor than the booking's total less what it has received. */
async function stillDue(lines: SettlementBooking[]): Promise<SettlementBooking[]> {
  const due: SettlementBooking[] = [];
  for (const line of lines) {
    const booking = await bookingPayState(line.requestId);
    if (!booking || booking.declinedAt || booking.status === "cancelled" || fullyRefunded(booking)) continue;
    const total = bookingTotalCents(booking);
    const remaining = total > 0 ? Math.max(0, total - booking.paidCents) : line.unpaidCents;
    const unpaidCents = Math.min(line.unpaidCents, remaining);
    if (unpaidCents > 0) due.push({ ...line, unpaidCents, pickupAt: line.pickupAt ?? booking.pickupAt });
  }
  return due;
}

/** Whether this Mollie payment was recorded for the month already: it has a booking's share, or the row lists it. */
async function paymentAlreadySettled(paymentId: string, row?: Pick<PeriodRow, "settlement"> | null) {
  if (row && settledList(row).some((item) => item.paymentId === paymentId)) return true;
  const [share] = await db
    .select({ id: schema.payments.id })
    .from(schema.payments)
    .where(sql`${schema.payments.mollieId} like ${`${paymentId}:%`}`)
    .limit(1);
  return Boolean(share);
}

/** Keep the month row OPEN while a balance remains, and PAID only when nothing is left to pay. */
async function syncMonthInvoiceState(accountId: string, period: string, paidAt: Date) {
  const month = canonicalPeriod(period);
  const invoice = await consolidatedInvoiceFor(accountId, null, month);
  const unpaid = invoice?.unpaidCents ?? 0;
  const rows = await db.select({ id: t.id, period: t.period, paidAt: t.paidAt }).from(t).where(eq(t.corporateAccountId, accountId));
  for (const row of rows) {
    if (billingMonth(row.period) !== month) continue;
    await db
      .update(t)
      .set(unpaid > 0 ? { state: "open", totalCents: unpaid, updatedAt: new Date() } : { state: "paid", totalCents: 0, paidAt: row.paidAt ?? paidAt, updatedAt: new Date() })
      .where(eq(t.id, row.id));
  }
}

async function refreshIntroducerClock(accountId: string) {
  const [contact] = await db
    .select({ introducerId: schema.corporateContacts.introducerId })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  if (contact?.introducerId) await syncCompanyBookings(contact.introducerId).catch(() => undefined);
}

/**
 * Records one booking's share on its Moneybird invoices, then works the booking's payment status out again. The status is
 * PAID only when what was received covers the booking's whole total (syncBookingPaymentStatus): a paid booking fee
 * leaves the booking part-paid until the rest of the fare is paid too. The booking's Moneybird rows are not touched
 * here: recordPayment stores what Moneybird answers, and the sweep refreshes the rows it could not reach.
 */
async function recordShare(requestId: string, reference: string, cents: number, paidAt: Date, mollieId: string) {
  const outcome = await recordPayment(requestId, cents, paidAt, mollieId).catch((err) => {
    console.error("[corporate] Moneybird settlement failed", reference, err instanceof Error ? err.message : err);
    return "failed" as const;
  });
  if (outcome === "done") {
    await db
      .update(schema.payments)
      .set({ moneybirdRegisteredAt: new Date(), updatedAt: new Date() })
      .where(and(eq(schema.payments.mollieId, mollieId), isNull(schema.payments.moneybirdRegisteredAt)));
  }
  await syncBookingPaymentStatus(requestId).catch((err) => console.error("[corporate] payment status failed", reference, err instanceof Error ? err.message : err));
}

/** Finishes the Moneybird recording of a month payment's shares that could not be recorded when it was settled. */
async function finishRecording(paymentId: string) {
  const shares = await db
    .select({
      requestId: schema.payments.requestId,
      reference: schema.payments.reference,
      amountCents: schema.payments.amountCents,
      paidAt: schema.payments.paidAt,
      mollieId: schema.payments.mollieId,
    })
    .from(schema.payments)
    .where(and(sql`${schema.payments.mollieId} like ${`${paymentId}:%`}`, eq(schema.payments.status, "paid"), isNull(schema.payments.moneybirdRegisteredAt)));
  for (const share of shares) {
    if (!share.requestId || !share.mollieId) continue;
    await recordShare(share.requestId, share.reference, share.amountCents, share.paidAt ?? new Date(), share.mollieId);
  }
}

async function readPayment(id: string) {
  return mollie<MolliePayment>("GET", `payments/${encodeURIComponent(id)}`);
}

/**
 * Whether this Mollie payment is ours for this month row: our metadata, this account and period, the key's mode. The
 * amount is deliberately not compared: a paid payment is recorded for what was paid, whatever the month asks for now.
 */
function paymentIsFor(payment: MolliePayment, row: Pick<PeriodRow, "corporateAccountId" | "period">) {
  const config = mollieConfig();
  if (!config) return false;
  const mode = expectedMode(config);
  if (payment.mode !== mode || payment.mode !== config.mode) return false;
  if (!payment.metadata) return false;
  if (payment.metadata.requestId) return false;
  if (payment.metadata.type !== CORPORATE_CONSOLIDATED_TYPE) return false;
  if (String(payment.metadata.corporateAccountId ?? "") !== String(row.corporateAccountId)) return false;
  return String(payment.metadata.period ?? "") === String(row.period);
}

async function alertTeam(row: Pick<PeriodRow, "corporateAccountId" | "period">, paymentId: string, currentPaymentId: string | null, status: string) {
  console.error("[corporate] month payment needs the team", row.period, paymentId, status);
  await notifyTeamSupersededConsolidatedPayment({ accountId: row.corporateAccountId, period: row.period, paymentId, currentPaymentId, status }).catch((err) =>
    console.error("[corporate] month payment alert failed", err instanceof Error ? err.message : err),
  );
}

/**
 * Records a PAID month payment, once. Under the month row's lock: what was actually paid is spread over the lines that
 * are still due (the lines this checkout was opened for first, when it is the row's own checkout; then the month's other
 * open lines; oldest first, each capped at what it has open), one payment row per booking. Then each share is recorded
 * on Moneybird. A surplus, a payment on a checkout the row no longer points at, or an amount other than the one asked
 * for is reported to the team and kept on the row; the money is recorded all the same.
 */
async function settlePaidPayment(payment: MolliePayment, row: PeriodRow): Promise<void> {
  const accountId = row.corporateAccountId;
  const period = row.period;
  const paidAt = payment.paidAt ? new Date(payment.paidAt) : new Date();
  const paidCents = paidCentsOf(payment);
  if (paidCents == null || paidCents <= 0) {
    if (!(await paymentAlreadySettled(payment.id, await periodRow(accountId, period)))) {
      await db.update(t).set({ lastError: `Payment ${payment.id} is paid in ${payment.amount?.currency ?? "an unknown currency"}: record it by hand.`, updatedAt: new Date() }).where(eq(t.id, row.id));
    }
    await alertTeam(row, payment.id, row.molliePaymentId, "paid, but not in EUR: not recorded");
    return;
  }

  type Outcome = { allocations: Allocation[]; surplusCents: number; currentId: string | null; askedCents: number | null; own: boolean };
  const outcome = await db.transaction(async (tx): Promise<Outcome | null> => {
    // The reads below go through the pool while this row is locked: a second caller waits 5 s at most, then fails and is
    // retried (Mollie resends the webhook, the return page and the cron look again), so it never starves the holder.
    await tx.execute(sql`set local lock_timeout = '5s'`);
    const [locked] = await tx.select().from(t).where(eq(t.id, row.id)).for("update").limit(1);
    if (!locked) return null;
    if (settledList(locked).some((item) => item.paymentId === payment.id)) return null;
    const [share] = await tx
      .select({ id: schema.payments.id })
      .from(schema.payments)
      .where(sql`${schema.payments.mollieId} like ${`${payment.id}:%`}`)
      .limit(1);
    if (share) return null;

    const own = locked.molliePaymentId === payment.id;
    const snapshot = own ? (locked.settlement?.bookings ?? []).filter((line) => line.requestId && line.unpaidCents > 0) : [];
    // What is open now decides: a line of the checkout that was paid, cancelled or lowered meanwhile takes no more than that
    const live = await stillDue(await payableLinesForPeriod(accountId, null, canonicalPeriod(period)));
    const asked = new Map(snapshot.map((line) => [line.requestId, line.unpaidCents]));
    const first = oldestFirst(live.filter((line) => asked.has(line.requestId)).map((line) => ({ ...line, unpaidCents: Math.min(line.unpaidCents, asked.get(line.requestId) ?? 0) })));
    const others = oldestFirst(live.filter((line) => !asked.has(line.requestId)));
    const { allocations, surplusCents } = allocatePaidAmount(paidCents, [...first, ...others]);

    for (const share of allocations) {
      await tx
        .insert(schema.payments)
        .values({
          requestId: share.requestId,
          reference: share.reference,
          mollieId: allocationId(payment.id, share.requestId),
          mode: payment.mode,
          purpose: "pay",
          status: "paid",
          amountCents: share.cents,
          method: payment.method ?? null,
          paidAt,
        })
        .onConflictDoNothing();
    }
    const allocatedCents = allocations.reduce((sum, share) => sum + share.cents, 0);
    const settlement: CorporatePeriodSettlement = {
      bookings: locked.settlement?.bookings ?? [],
      supersededPaymentIds: supersededIds(locked).filter((id) => id !== payment.id),
      settled: [...settledList(locked), { paymentId: payment.id, paidCents, allocatedCents, surplusCents, at: paidAt.toISOString() }],
    };
    const note =
      surplusCents > 0
        ? `Payment ${payment.id}: EUR ${euro(paidCents)} paid, EUR ${euro(allocatedCents)} placed on bookings, EUR ${euro(surplusCents)} left over. Refund or place the rest by hand.`
        : null;
    await tx
      .update(t)
      .set({
        settlement,
        // The row points at this payment when it pointed at none. A newer checkout that is still open keeps the row.
        ...(locked.molliePaymentId ? {} : { molliePaymentId: payment.id }),
        ...(note ? { lastError: note } : own ? { lastError: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(t.id, locked.id));
    return { allocations, surplusCents, currentId: locked.molliePaymentId, askedCents: own ? locked.totalCents : null, own };
  });

  if (!outcome) {
    // Recorded before: only finish what Moneybird could not take then
    await finishRecording(payment.id);
    await syncMonthInvoiceState(accountId, period, paidAt);
    return;
  }

  for (const share of outcome.allocations) {
    await recordShare(share.requestId, share.reference, share.cents, paidAt, allocationId(payment.id, share.requestId));
  }
  await syncMonthInvoiceState(accountId, period, paidAt);
  await refreshIntroducerClock(accountId);

  const notes: string[] = [];
  if (outcome.surplusCents > 0) notes.push(`surplus EUR ${euro(outcome.surplusCents)} of EUR ${euro(paidCents)} could not be placed on a booking: refund or place it by hand`);
  if (!outcome.own && outcome.currentId) notes.push("paid on an earlier checkout, recorded on the bookings still open");
  if (outcome.own && outcome.askedCents != null && outcome.askedCents !== paidCents) notes.push(`EUR ${euro(paidCents)} paid, the month asked for EUR ${euro(outcome.askedCents)} by then`);
  if (notes.length > 0) await alertTeam(row, payment.id, outcome.currentId, `paid; ${notes.join("; ")}`);
}

/** Forgets a checkout Mollie has confirmed can never be paid. */
async function forgetCheckout(rowId: string, paymentId: string) {
  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(t).where(eq(t.id, rowId)).for("update").limit(1);
    if (!locked) return;
    const current = locked.molliePaymentId === paymentId;
    const listed = supersededIds(locked).includes(paymentId);
    if (!current && !listed) return;
    await tx
      .update(t)
      .set({
        ...(current ? { molliePaymentId: null, paymentUrl: null } : {}),
        ...(listed && locked.settlement ? { settlement: { ...locked.settlement, supersededPaymentIds: supersededIds(locked).filter((id) => id !== paymentId) } } : {}),
        updatedAt: new Date(),
      })
      .where(eq(t.id, locked.id));
  });
}

/**
 * Asks Mollie about one checkout of this month row. Paid: recorded. Canceled, expired or failed: forgotten. Anything
 * else (still open, pending, or Mollie could not be asked): kept exactly as it is.
 */
async function checkCheckout(row: PeriodRow, paymentId: string): Promise<"paid" | "dead" | "open" | "unknown"> {
  if (!/^tr_\w{4,40}$/.test(paymentId)) return "unknown";
  if (await paymentAlreadySettled(paymentId, row)) {
    await finishRecording(paymentId);
    if (supersededIds(row).includes(paymentId)) await forgetCheckout(row.id, paymentId).catch(() => undefined);
    return "paid";
  }
  let payment: MolliePayment;
  try {
    payment = await readPayment(paymentId);
  } catch (err) {
    console.error("[corporate] month payment could not be read", row.period, paymentId, err instanceof Error ? err.message : err);
    return "unknown";
  }
  if (payment.id !== paymentId || !paymentIsFor(payment, row)) {
    console.error("[corporate] stored month payment is not this month's", row.period, paymentId);
    return "unknown";
  }
  if (payment.status === "paid") {
    await settlePaidPayment(payment, row);
    return "paid";
  }
  if (checkoutIsDead(payment.status)) {
    await forgetCheckout(row.id, paymentId);
    return "dead";
  }
  if (row.molliePaymentId === paymentId && payment._links?.checkout?.href && payment._links.checkout.href !== row.paymentUrl) {
    await db.update(t).set({ paymentUrl: payment._links.checkout.href, updatedAt: new Date() }).where(and(eq(t.id, row.id), eq(t.molliePaymentId, paymentId)));
  }
  return "open";
}

/** Asks Mollie about every checkout this month row still watches: its current one, and earlier ones not confirmed dead. */
export async function refreshConsolidatedPayment(accountId: string, period: string) {
  const row = await periodRow(accountId, period);
  if (!row) return row;
  const ids = [...new Set([row.molliePaymentId, ...supersededIds(row)].filter((id): id is string => Boolean(id)))];
  for (const id of ids) {
    await checkCheckout(row, id).catch((err) => console.error("[corporate] month payment refresh failed", period, id, err instanceof Error ? err.message : err));
  }
  return ids.length > 0 ? periodRow(accountId, period) : row;
}

/**
 * Rewrites the stored month row from the live total of what the month's invoices have open. It reads and writes only our
 * own row: a stored checkout is never cancelled or forgotten here (Mollie decides that, see checkCheckout).
 */
export async function refreshCorporatePeriodInvoice(accountId: string, period: string) {
  if (!isBillingPeriod(period)) return null;
  const month = canonicalPeriod(period);
  const invoice = await consolidatedInvoiceFor(accountId, null, month);
  const existing = await periodRow(accountId, month);
  if (!invoice) {
    if (!existing) return null;
    if ((existing.totalCents ?? 0) !== 0) {
      await db.update(t).set({ totalCents: 0, updatedAt: new Date() }).where(eq(t.id, existing.id));
      return periodRow(accountId, month);
    }
    return existing;
  }
  const unpaid = Math.max(0, invoice.unpaidCents);
  const paid = unpaid <= 0;
  if (!existing) {
    await db
      .insert(t)
      .values({
        corporateAccountId: accountId,
        period: month,
        reference: invoice.invoiceNumber,
        number: invoice.invoiceNumber,
        state: paid ? "paid" : "open",
        totalCents: unpaid,
        paidAt: paid ? new Date() : null,
      })
      .onConflictDoNothing();
    return periodRow(accountId, month);
  }
  if ((existing.totalCents ?? 0) !== unpaid || existing.state !== (paid ? "paid" : "open") || existing.number !== invoice.invoiceNumber || existing.reference !== invoice.invoiceNumber) {
    await db
      .update(t)
      .set({
        totalCents: unpaid,
        state: paid ? "paid" : "open",
        number: invoice.invoiceNumber,
        reference: invoice.invoiceNumber,
        paidAt: paid ? (existing.paidAt ?? new Date()) : null,
        updatedAt: new Date(),
      })
      .where(eq(t.id, existing.id));
    return periodRow(accountId, month);
  }
  return existing;
}

/**
 * Gives a company's bookings its payment window where they have none. Only for a company that has a window (3 or 7
 * days): one whose terms were withdrawn pays at booking, and its bookings are left alone. And only a booking without a
 * payment plan and without a payment of its own: one made to be paid at booking keeps its plan and stays paid online.
 */
async function stampCorporateMonthlyTerms(accountId: string, requestId?: string) {
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  if (!contact) return;
  const monthly = corporateMonthlyTerms(contact.paymentTermsDays);
  if (monthly !== 3 && monthly !== 7) return;
  await db
    .update(schema.quoteRequests)
    .set({ invoiceTermsDays: monthly, updatedAt: new Date() })
    .where(
      and(
        eq(schema.quoteRequests.corporateContactId, accountId),
        or(isNull(schema.quoteRequests.invoiceTermsDays), sql`${schema.quoteRequests.invoiceTermsDays} not in (3, 7)`),
        isNull(schema.quoteRequests.paymentPlan),
        sql`not exists (select 1 from ${schema.payments} where ${schema.payments.requestId} = ${schema.quoteRequests.id})`,
        ...(requestId ? [eq(schema.quoteRequests.id, requestId)] : []),
      ),
    );
}

/** Stamp monthly terms on a corporate booking when they were left unset, then refresh that pickup month. */
export async function refreshCorporateInvoiceForRequest(requestId: string) {
  const [booking] = await db
    .select({
      id: schema.quoteRequests.id,
      corporateContactId: schema.quoteRequests.corporateContactId,
      pickupAt: schema.quoteRequests.pickupAt,
      createdAt: schema.quoteRequests.createdAt,
      invoiceTermsDays: schema.quoteRequests.invoiceTermsDays,
    })
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, requestId))
    .limit(1);
  if (!booking?.corporateContactId) return;
  await stampCorporateMonthlyTerms(booking.corporateContactId, booking.id);
  // A confirmed ride can land in a month whose invoice is already paid, and a changed pick-up can leave the old month.
  await refreshCorporateAccountInvoices(booking.corporateContactId);
}

/** Refresh every stored month for one company from the live booking totals. */
export async function refreshCorporateAccountInvoices(accountId: string) {
  await stampCorporateMonthlyTerms(accountId);
  const invoices = await listConsolidatedInvoicesFor(accountId, null);
  const periods = new Set(invoices.map((invoice) => invoice.period));
  const stored = await db
    .select({ period: schema.corporatePeriodInvoices.period })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId));
  for (const row of stored) periods.add(canonicalPeriod(row.period));
  for (const period of periods) await refreshCorporatePeriodInvoice(accountId, period);
}

/** Pick up confirmed corporate rides that are not yet on their month's invoice. */
export async function refreshAllCorporateAccountInvoices() {
  const accounts = await db
    .selectDistinct({ id: schema.quoteRequests.corporateContactId })
    .from(schema.quoteRequests)
    .where(sql`${schema.quoteRequests.corporateContactId} is not null and ${schema.quoteRequests.status} in ('confirmed', 'paid', 'completed')`);
  for (const account of accounts) {
    if (!account.id) continue;
    await refreshCorporateAccountInvoices(account.id).catch((err) => console.error("[corporate] monthly invoice backfill failed", account.id, err));
  }
}

/** Asks Mollie about the checkouts every month row of this company still watches. */
export async function refreshConsolidatedPayments(accountId: string) {
  const rows = await db.select({ period: t.period }).from(t).where(eq(t.corporateAccountId, accountId));
  for (const row of rows) await refreshConsolidatedPayment(accountId, row.period);
}

/**
 * The sweep (app/api/cron/moneybird): asks Mollie about every checkout a month row still watches, and finishes the
 * Moneybird recording of shares that could not be recorded. With the webhook and the return from Mollie, this is what
 * settles a month payment: pages only read.
 */
export async function refreshAllConsolidatedPayments() {
  const rows = await db
    .select({ accountId: t.corporateAccountId, period: t.period })
    .from(t)
    .where(sql`${t.molliePaymentId} is not null or jsonb_array_length(coalesce(${t.settlement} -> 'supersededPaymentIds', '[]'::jsonb)) > 0`);
  for (const row of rows) {
    await refreshConsolidatedPayment(row.accountId, row.period).catch((err) => console.error("[corporate] month payment sweep failed", row.period, err instanceof Error ? err.message : err));
  }  // Shares of a month payment that Moneybird could not take when it was settled (no invoice yet, busy, an error)
  if (!recordingOn()) return;
  const waiting = await db
    .select({
      requestId: schema.payments.requestId,
      reference: schema.payments.reference,
      amountCents: schema.payments.amountCents,
      paidAt: schema.payments.paidAt,
      mollieId: schema.payments.mollieId,
    })
    .from(schema.payments)
    .where(and(sql`${schema.payments.mollieId} like 'tr_%:%'`, eq(schema.payments.status, "paid"), isNull(schema.payments.moneybirdRegisteredAt)))
    .limit(50);
  for (const share of waiting) {
    if (!share.requestId || !share.mollieId) continue;
    await recordShare(share.requestId, share.reference, share.amountCents, share.paidAt ?? new Date(), share.mollieId);
  }
}

/** Asks Mollie about every checkout of this billing month, including older supplement rows. */
export async function refreshMonthPayments(accountId: string, period: string) {
  if (!isBillingPeriod(period)) return null;
  const month = canonicalPeriod(period);
  const rows = await db.select({ period: t.period }).from(t).where(eq(t.corporateAccountId, accountId));
  for (const row of rows) {
    if (billingMonth(row.period) !== month) continue;
    await refreshConsolidatedPayment(accountId, row.period);
  }
  return periodRow(accountId, month);
}

/**
 * Webhook: Mollie sent only the payment id. The payment's own metadata says which company and month it is for; a paid
 * one is recorded whatever the month row points at now.
 */
export async function refreshCorporatePaymentByMollieId(mollieId: string): Promise<boolean> {
  let payment: MolliePayment;
  try {
    payment = await readPayment(mollieId);
  } catch (err) {
    if (err instanceof MollieError && err.status === 404) return false;
    throw err;
  }
  if (payment.metadata?.type !== CORPORATE_CONSOLIDATED_TYPE) return false;
  const accountId = String(payment.metadata.corporateAccountId ?? "");
  const period = String(payment.metadata.period ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(accountId) || !isBillingPeriod(period)) return false;
  const row = await periodRow(accountId, period);
  if (!row || !paymentIsFor(payment, row)) {
    if (payment.status === "paid") {
      await alertTeam({ corporateAccountId: accountId, period }, payment.id, row?.molliePaymentId ?? null, row ? "paid, but in another mode than this site's key: not recorded" : "paid, but the month has no row: not recorded");
    }
    return Boolean(row);
  }
  if (payment.status === "paid") {
    await settlePaidPayment(payment, row);
    return true;
  }
  if (checkoutIsDead(payment.status)) {
    await forgetCheckout(row.id, payment.id);
    return true;
  }
  if (row.molliePaymentId && row.molliePaymentId !== payment.id && (payment.status === "pending" || payment.status === "authorized")) {
    await alertTeam(row, payment.id, row.molliePaymentId, payment.status);
  }
  return true;
}

export function receiptPath(locale: string, period: string) {
  return `/${locale}/corporate-partner/account/billing/receipt/${canonicalPeriod(period)}`;
}

/**
 * Takes the row's current checkout out of the way of a new one. True when it can never be paid again (Mollie says it is
 * canceled, expired or failed) or it was paid and is recorded; false when it may still be paid, so it has to be watched.
 */
async function retireCheckout(row: PeriodRow, paymentId: string): Promise<{ done: boolean; paid: boolean }> {
  try {
    let payment = await readPayment(paymentId);
    if (payment.status === "paid") {
      if (paymentIsFor(payment, row)) await settlePaidPayment(payment, row);
      return { done: await paymentAlreadySettled(paymentId, await periodRow(row.corporateAccountId, row.period)), paid: true };
    }
    if (OPEN.has(payment.status) && payment.isCancelable) {
      await mollie("DELETE", `payments/${encodeURIComponent(paymentId)}`);
      payment = await readPayment(paymentId);
    }
    return { done: checkoutIsDead(payment.status), paid: false };
  } catch (err) {
    console.error("[corporate] could not retire a month checkout", row.period, paymentId, err instanceof Error ? err.message : err);
    return { done: false, paid: false };
  }
}

/** Create or reuse a Mollie checkout for everything this month's invoices still have open. */
export async function startConsolidatedCheckout(
  accountId: string,
  paymentTermsDays: CorporatePaymentTerms | null,
  period: string,
  origin: string,
  locale: "en" | "nl",
): Promise<{ url: string } | { receipt: true } | { error: string; status: number }> {
  if (!isBillingPeriod(period)) return { error: "Statement not found", status: 404 };
  period = canonicalPeriod(period);
  // Anything already paid is recorded first, so it is not asked for again
  await refreshMonthPayments(accountId, period);
  await refreshCorporatePeriodInvoice(accountId, period);
  const invoice = await consolidatedInvoiceFor(accountId, paymentTermsDays, period);
  if (!invoice) return { error: "Statement not found", status: 404 };

  const lines = oldestFirst(await payableLinesForPeriod(accountId, paymentTermsDays, period));
  const chargeCents = lines.reduce((sum, line) => sum + line.unpaidCents, 0);
  const balanceDue = Math.max(0, invoice.unpaidCents);
  if (!Number.isInteger(chargeCents) || chargeCents < 0) return { error: "The amount is not valid.", status: 409 };
  if (invoice.status === "Paid" || chargeCents <= 0 || balanceDue <= 0) return { receipt: true };
  if (chargeCents !== balanceDue) console.error("[corporate] month checkout balance mismatch", period, chargeCents, balanceDue);
  if (chargeCents > balanceDue) return { error: "The amount is not valid.", status: 409 };

  const config = mollieConfig();
  if (!config) return { error: "Mollie is not connected. Set MOLLIE_API_KEY.", status: 503 };
  if (mollieLiveSite() && config.mode !== "live") return { error: "Live payments are required.", status: 503 };

  let row = await ensurePeriodRow(accountId, period, invoice.invoiceNumber);
  const watch = new Set(supersededIds(row));

  // A checkout that was paid and recorded (a month that got new bookings afterwards) is simply followed by a new one
  const currentId = row.molliePaymentId && !(await paymentAlreadySettled(row.molliePaymentId, row)) ? row.molliePaymentId : null;
  const handledId = row.molliePaymentId;
  if (currentId) {
    // An open checkout is used again only when it asks for exactly what is open now, for the same lines
    try {
      const payment = await readPayment(currentId);
      const checkout = safeCheckoutUrl(payment._links?.checkout?.href, origin);
      if (OPEN.has(payment.status) && checkout && paymentIsFor(payment, row) && paidCentsOf(payment) === chargeCents && sameSnapshot(row.settlement, lines)) {
        return { url: checkout };
      }
    } catch (err) {
      console.error("[corporate] could not reuse Mollie checkout", period, err instanceof Error ? err.message : err);
    }
    const retired = await retireCheckout(row, currentId);
    // Paid in the meantime: it is recorded now, and what is open has changed. The statement shows what is left.
    if (retired.paid) return { receipt: true };
    // Not confirmed dead (iDEAL and cards often cannot be cancelled): it may still be paid, so it stays watched
    if (!retired.done) watch.add(currentId);
    row = (await periodRow(accountId, period)) ?? row;
  }

  const redirectUrl = `${origin}/api/corporate/invoices/${encodeURIComponent(period)}/mollie-return?locale=${locale}`;
  const webhookUrl = isLoopbackOrigin(origin) ? null : `${origin}/api/mollie/webhook`;
  const amount = amountOf(chargeCents);
  const body = {
    amount,
    description: `Ecram Execs statement ${invoice.invoiceNumber}: open invoices ${period}`,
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
    if (!paymentIsFor(payment, row) || paidCentsOf(payment) !== chargeCents) return null;
    if (!OPEN.has(payment.status)) return null;
    return safeCheckoutUrl(payment._links?.checkout?.href, origin);
  };
  try {
    const attempt = (row.attemptCount ?? 0) + 1;
    await db.update(t).set({ attemptCount: attempt, updatedAt: new Date() }).where(eq(t.id, row.id));
    const baseKey = `${accountId}:${period}:${chargeCents}:${attempt}`;
    let payment = await mollie<MolliePayment>("POST", "payments", body, baseKey);
    let checkout = usableCheckout(payment);
    if (!checkout) {
      payment = await mollie<MolliePayment>("POST", "payments", body, `${baseKey}:${payment.id || "retry"}`);
      checkout = usableCheckout(payment);
    }
    if (!checkout) {
      return { error: paymentIsFor(payment, row) ? "Mollie did not return a checkout URL." : "Mollie payment did not match this statement.", status: 502 };
    }
    const newId = payment.id;
    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(t).where(eq(t.id, row.id)).for("update").limit(1);
      if (!locked) return;
      // A checkout another request stored meanwhile is not dropped either
      if (locked.molliePaymentId && locked.molliePaymentId !== newId && locked.molliePaymentId !== handledId) watch.add(locked.molliePaymentId);
      for (const id of supersededIds(locked)) watch.add(id);
      watch.delete(newId);
      await tx
        .update(t)
        .set({
          molliePaymentId: newId,
          paymentUrl: checkout,
          state: "open",
          totalCents: chargeCents,
          settlement: { bookings: snapshotLines(lines), supersededPaymentIds: [...watch], settled: settledList(locked) },
          number: invoice.invoiceNumber,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(t.id, locked.id));
    });
    return { url: checkout };
  } catch (err) {
    const error = err instanceof Error ? err.message.slice(0, 500) : "Payment could not be started.";
    console.error("[corporate] month Mollie checkout failed", period, amount.value, error);
    await db.update(t).set({ lastError: error, updatedAt: new Date() }).where(eq(t.id, row.id)).catch(() => undefined);
    return { error, status: 502 };
  }
}
