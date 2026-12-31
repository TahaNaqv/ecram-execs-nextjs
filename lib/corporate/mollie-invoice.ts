import "server-only";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { CorporatePeriodSettlement } from "@/lib/db/schema";
import { amountOf, mollie, MollieError, type MolliePayment } from "@/lib/mollie/client";
import { isLoopbackOrigin, mollieConfig, mollieLiveSite, safeCheckoutUrl } from "@/lib/mollie/config";
import { recordPayment } from "@/lib/moneybird/payments";
import { syncBookingPaymentStatus } from "@/lib/mollie/pay";
import { notifyTeamSupersededConsolidatedPayment } from "@/lib/email";
import { billingMonthOf, consolidatedInvoiceFor, listConsolidatedInvoicesFor, payableLinesForPeriod, type SettlementBooking } from "./portal-invoices";
import { corporateMonthlyTerms, corporatePaymentTerms, type CorporatePaymentTerms } from "./portal-session";
import { billingMonth, canonicalPeriod, isBillingPeriod } from "./period-invoice";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { syncCompanyBookings } from "@/lib/introducers/revenue";

const OPEN = new Set(["open", "pending", "authorized"]);

export const CORPORATE_CONSOLIDATED_TYPE = "corporate_consolidated_invoice";

type PeriodRow = typeof schema.corporatePeriodInvoices.$inferSelect;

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

async function periodRow(accountId: string, period: string) {
  const [row] = await db
    .select()
    .from(schema.corporatePeriodInvoices)
    .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
    .limit(1);
  return row ?? null;
}

function snapshotOf(lines: SettlementBooking[]): CorporatePeriodSettlement {
  return { bookings: lines.map((line) => ({ requestId: line.requestId, reference: line.reference, unpaidCents: line.unpaidCents })) };
}

function sameSnapshot(stored: CorporatePeriodSettlement | null | undefined, lines: SettlementBooking[]) {
  const current = snapshotOf(lines).bookings;
  const previous = stored?.bookings ?? [];
  if (previous.length !== current.length) return false;
  return previous.every((row, index) => row.requestId === current[index]?.requestId && row.unpaidCents === current[index]?.unpaidCents);
}

async function ensurePeriodRow(
  accountId: string,
  period: string,
  invoiceNumber: string,
  totalCents: number,
  settlement: CorporatePeriodSettlement,
) {
  const existing = await periodRow(accountId, period);
  if (existing) {
    const reopen = totalCents > 0 && (existing.state === "paid" || Boolean(existing.paidAt));
    const amountChanged = (existing.totalCents ?? 0) !== totalCents || !sameSnapshot(existing.settlement, settlement.bookings);
    if ((amountChanged || reopen) && existing.molliePaymentId) {
      await cancelOpenCheckout(existing.molliePaymentId, period);
    }
    if (amountChanged || reopen || existing.number !== invoiceNumber || existing.reference !== invoiceNumber) {
      await db
        .update(schema.corporatePeriodInvoices)
        .set({
          totalCents,
          settlement,
          number: invoiceNumber,
          reference: invoiceNumber,
          ...(reopen ? { state: "open" } : {}),
          ...(amountChanged || reopen ? { molliePaymentId: null, paymentUrl: null } : {}),
          updatedAt: new Date(),
        })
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
      settlement,
    })
    .onConflictDoNothing()
    .returning();
  return created ?? (await periodRow(accountId, period))!;
}

async function bookingsToSettle(row: PeriodRow, accountId: string, period: string): Promise<SettlementBooking[]> {
  const live = await payableLinesForPeriod(accountId, null, period);
  const stored = row.settlement?.bookings?.filter((line) => line.requestId && line.unpaidCents > 0) ?? [];
  if (stored.length === 0) return live;
  const storedIds = new Set(stored.map((line) => line.requestId));
  const matched = live.filter((line) => storedIds.has(line.requestId));
  // A later checkout must not resettle rides that an earlier payment already covered.
  return matched.length > 0 ? matched : live;
}

type BookingPayState = {
  id: string;
  status: string;
  paymentStatus: string | null;
  declinedAt: Date | null;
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

/** Amount still open on a booking, ignoring whether the consolidated invoice is already labelled paid. */
async function stillDue(lines: SettlementBooking[]): Promise<SettlementBooking[]> {
  const due: SettlementBooking[] = [];
  for (const line of lines) {
    const booking = await bookingPayState(line.requestId);
    if (!booking || booking.declinedAt || booking.status === "cancelled" || fullyRefunded(booking)) continue;
    const total = bookingTotalCents(booking);
    const remaining = total > 0 ? Math.max(0, total - booking.paidCents) : line.unpaidCents;
    const unpaidCents = Math.min(line.unpaidCents, remaining > 0 ? remaining : 0);
    if (unpaidCents > 0) due.push({ ...line, unpaidCents });
  }
  return due;
}

async function writeSettledBooking(
  tx: Pick<typeof db, "insert" | "select" | "update">,
  line: SettlementBooking,
  paidAt: Date,
  settledId: string,
  settledMode: "test" | "live",
) {
  const booking = await bookingPayState(line.requestId);
  if (!booking || booking.declinedAt || booking.status === "cancelled" || fullyRefunded(booking)) return;
  const mollieId = allocationId(settledId, line.requestId);
  if (line.unpaidCents > 0) {
    await tx
      .insert(schema.payments)
      .values({
        requestId: line.requestId,
        reference: line.reference,
        mollieId,
        mode: settledMode,
        purpose: "pay",
        status: "paid",
        amountCents: line.unpaidCents,
        paidAt,
      })
      .onConflictDoNothing();
    await tx
      .update(schema.payments)
      .set({ status: "paid", paidAt, updatedAt: new Date() })
      .where(and(eq(schema.payments.mollieId, mollieId), sql`${schema.payments.refundedCents} + ${schema.payments.chargedBackCents} < ${schema.payments.amountCents}`));
  }
  await tx
    .update(schema.quoteRequests)
    .set({
      paymentStatus: "PAID",
      ...(booking.status === "confirmed" ? { status: "paid" as const } : {}),
      updatedAt: new Date(),
    })
    .where(eq(schema.quoteRequests.id, line.requestId));
  await tx
    .update(schema.moneybirdInvoices)
    .set({ state: "paid", unpaidCents: 0, paidAt, updatedAt: new Date() })
    .where(
      and(
        eq(schema.moneybirdInvoices.requestId, line.requestId),
        eq(schema.moneybirdInvoices.kind, "invoice"),
        isNull(schema.moneybirdInvoices.creditedAt),
      ),
    );
}

async function paymentAlreadySettled(paymentId: string) {
  const [row] = await db
    .select({ id: schema.payments.id })
    .from(schema.payments)
    .where(sql`${schema.payments.mollieId} like ${`${paymentId}:%`}`)
    .limit(1);
  return Boolean(row);
}

/** Keep the month row OPEN while a balance remains, and PAID only when nothing is left to pay. */
async function syncMonthInvoiceState(accountId: string, period: string, paidAt: Date) {
  const month = canonicalPeriod(period);
  const invoice = await consolidatedInvoiceFor(accountId, null, month);
  const unpaid = invoice?.unpaidCents ?? 0;
  const rows = await db
    .select({
      id: schema.corporatePeriodInvoices.id,
      period: schema.corporatePeriodInvoices.period,
      paidAt: schema.corporatePeriodInvoices.paidAt,
    })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId));
  for (const row of rows) {
    if (billingMonth(row.period) !== month) continue;
    await db
      .update(schema.corporatePeriodInvoices)
      .set(
        unpaid > 0
          ? { state: "open", updatedAt: new Date() }
          : { state: "paid", paidAt: row.paidAt ?? paidAt, lastError: null, updatedAt: new Date() },
      )
      .where(eq(schema.corporatePeriodInvoices.id, row.id));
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

/** Re-apply booking paidAt and paid amounts for an invoice that is already marked paid. Refunded bookings stay untouched. */
async function repairSettledBookings(row: PeriodRow, paidAt: Date, settledId: string, mode: "test" | "live") {
  const snapshot = row.settlement?.bookings?.filter((line) => line.requestId && line.unpaidCents > 0) ?? [];
  if (snapshot.length === 0 || !settledId) return;
  const lines = await stillDue(snapshot);
  const already = snapshot.filter((line) => !lines.some((due) => due.requestId === line.requestId));
  await db.transaction(async (tx) => {
    for (const line of [...lines, ...already]) {
      const booking = await bookingPayState(line.requestId);
      if (!booking || fullyRefunded(booking) || booking.declinedAt || booking.status === "cancelled") continue;
      const due = lines.find((item) => item.requestId === line.requestId);
      await writeSettledBooking(tx, due ?? { ...line, unpaidCents: 0 }, paidAt, settledId, mode);
    }
  });
  await recordSettledInvoices(lines, paidAt, settledId);
  await refreshIntroducerClock(row.corporateAccountId);
}

async function recordSettledInvoices(lines: SettlementBooking[], paidAt: Date, paymentId: string) {
  for (const line of lines) {
    const mollieId = allocationId(paymentId, line.requestId);
    const outcome = await recordPayment(line.requestId, line.unpaidCents, paidAt, mollieId).catch((err) => {
      console.error("[corporate] Moneybird settlement failed", line.reference, err instanceof Error ? err.message : err);
      return "failed" as const;
    });
    if (outcome === "done") {
      await db
        .update(schema.payments)
        .set({ moneybirdRegisteredAt: new Date(), updatedAt: new Date() })
        .where(and(eq(schema.payments.mollieId, mollieId), isNull(schema.payments.moneybirdRegisteredAt)));
    }
    const status = await syncBookingPaymentStatus(line.requestId).catch(() => null);
    if (status !== "PAID") {
      const booking = await bookingPayState(line.requestId);
      if (booking && !fullyRefunded(booking) && !booking.declinedAt && booking.status !== "cancelled" && booking.paidCents > 0) {
        await db
          .update(schema.quoteRequests)
          .set({ paymentStatus: "PAID", updatedAt: new Date() })
          .where(eq(schema.quoteRequests.id, line.requestId));
      }
    }
  }
}

export async function markConsolidatedPaid(
  accountId: string,
  period: string,
  paidAt: Date,
  paymentUrl?: string | null,
  paymentId?: string | null,
  mode?: "test" | "live",
) {
  const current = await periodRow(accountId, period);
  if (!current) return;
  const settledId = paymentId || current.molliePaymentId;
  if (!settledId) return;
  const settledMode = mode ?? mollieConfig()?.mode ?? "live";
  if (await paymentAlreadySettled(settledId)) {
    await repairSettledBookings(current, current.paidAt ?? paidAt, settledId, settledMode);
    await syncMonthInvoiceState(accountId, period, current.paidAt ?? paidAt);
    return;
  }
  const snapshot = await bookingsToSettle(current, accountId, period);
  const lines = await stillDue(snapshot);
  let surplusCents = 0;
  for (const line of snapshot) {
    const due = lines.find((item) => item.requestId === line.requestId)?.unpaidCents ?? 0;
    if (due < line.unpaidCents) surplusCents += line.unpaidCents - due;
  }
  if (surplusCents > 0) {
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ lastError: `Surplus of ${surplusCents} cents: a booking was paid or cancelled while checkout was open.`, updatedAt: new Date() })
      .where(eq(schema.corporatePeriodInvoices.id, current.id));
    await notifyTeamSupersededConsolidatedPayment({
      accountId,
      period,
      paymentId: settledId,
      currentPaymentId: current.molliePaymentId,
      status: `surplus ${surplusCents}`,
    }).catch((err) => console.error("[corporate] settlement surplus alert failed", err instanceof Error ? err.message : err));
  }
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(schema.corporatePeriodInvoices)
      .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
      .for("update")
      .limit(1);
    if (!row) return;
    if (row.molliePaymentId && row.molliePaymentId !== settledId) return;
    await tx
      .update(schema.corporatePeriodInvoices)
      .set({
        state: "paid",
        paidAt: row.paidAt ?? paidAt,
        molliePaymentId: settledId,
        lastError: null,
        ...(paymentUrl ? { paymentUrl, url: paymentUrl } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.corporatePeriodInvoices.id, row.id));

    for (const line of lines) {
      await writeSettledBooking(tx, line, paidAt, settledId, settledMode);
    }
  });

  await recordSettledInvoices(lines, paidAt, settledId);
  await syncMonthInvoiceState(accountId, period, paidAt);
  await refreshIntroducerClock(accountId);
}

async function readPayment(id: string) {
  return mollie<MolliePayment>("GET", `payments/${encodeURIComponent(id)}`);
}

/** Cancel a checkout that no longer matches the invoice. Paid or already-cancelled payments are left alone. */
async function cancelOpenCheckout(paymentId: string, period: string) {
  try {
    const stale = await readPayment(paymentId);
    if (OPEN.has(stale.status) && stale.isCancelable) {
      await mollie("DELETE", `payments/${encodeURIComponent(paymentId)}`);
    }
  } catch (err) {
    console.error("[corporate] could not cancel a superseded consolidated checkout", period, err instanceof Error ? err.message : err);
  }
}

function paymentMatches(payment: MolliePayment, row: PeriodRow) {
  const config = mollieConfig();
  if (!config) return false;
  const mode = expectedMode(config);
  if (payment.mode !== mode || payment.mode !== config.mode) return false;
  if (!payment.metadata) return false;
  if (payment.metadata.requestId) return false;
  if (payment.metadata.type !== CORPORATE_CONSOLIDATED_TYPE) return false;
  if (String(payment.metadata.corporateAccountId ?? "") !== String(row.corporateAccountId)) return false;
  if (String(payment.metadata.period ?? "") !== String(row.period)) return false;
  if (row.totalCents == null || row.totalCents <= 0) return false;
  const paidCents = paidCentsOf(payment);
  return paidCents === row.totalCents;
}

/** Ask Mollie whether this consolidated payment is paid, using only the payment id stored on our row. */
export async function refreshConsolidatedPayment(accountId: string, period: string) {
  const row = await periodRow(accountId, period);
  if (!row) return row;
  if (!row.molliePaymentId || !/^tr_\w{4,40}$/.test(row.molliePaymentId)) return row;
  if (row.totalCents == null || row.totalCents <= 0) {
    if (row.state === "paid" || row.paidAt) {
      await markConsolidatedPaid(accountId, period, row.paidAt ?? new Date(), row.paymentUrl, row.molliePaymentId);
      return periodRow(accountId, period);
    }
    return row;
  }
  try {
    const payment = await readPayment(row.molliePaymentId);
    if (payment.id !== row.molliePaymentId) return row;
    if (!paymentMatches(payment, row)) return row;
    if (payment.status === "paid") {
      await markConsolidatedPaid(
        accountId,
        period,
        payment.paidAt ? new Date(payment.paidAt) : new Date(),
        payment._links?.checkout?.href ?? row.paymentUrl,
        payment.id,
        payment.mode,
      );
    } else {
      await db
        .update(schema.corporatePeriodInvoices)
        .set({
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

/** Rewrite the stored month row from the live booking total, and reopen it when a balance remains. */
export async function refreshCorporatePeriodInvoice(accountId: string, period: string) {
  if (!isBillingPeriod(period)) return null;
  const month = canonicalPeriod(period);
  const invoice = await consolidatedInvoiceFor(accountId, null, month);
  const existing = await periodRow(accountId, month);
  if (!invoice) {
    if (!existing) return null;
    if (existing.molliePaymentId) await cancelOpenCheckout(existing.molliePaymentId, month);
    if ((existing.totalCents ?? 0) !== 0 || existing.molliePaymentId || existing.paymentUrl) {
      await db
        .update(schema.corporatePeriodInvoices)
        .set({
          totalCents: 0,
          molliePaymentId: null,
          paymentUrl: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.corporatePeriodInvoices.id, existing.id));
    }
    return periodRow(accountId, month);
  }
  const unpaid = Math.max(0, invoice.unpaidCents);
  const paid = unpaid <= 0;
  if (!existing) {
    await db
      .insert(schema.corporatePeriodInvoices)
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
  const reopen = unpaid > 0 && (existing.state === "paid" || Boolean(existing.paidAt));
  const amountChanged = (existing.totalCents ?? 0) !== unpaid;
  if ((amountChanged || reopen) && existing.molliePaymentId) {
    await cancelOpenCheckout(existing.molliePaymentId, month);
  }
  if (amountChanged || reopen || existing.state !== (paid ? "paid" : "open")) {
    await db
      .update(schema.corporatePeriodInvoices)
      .set({
        totalCents: unpaid,
        state: paid ? "paid" : "open",
        number: invoice.invoiceNumber,
        reference: invoice.invoiceNumber,
        paidAt: paid ? (existing.paidAt ?? new Date()) : null,
        ...(amountChanged || reopen ? { molliePaymentId: null, paymentUrl: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.corporatePeriodInvoices.id, existing.id));
  }
  return periodRow(accountId, month);
}

/** Stamp the company's 3-day or 7-day terms on corporate bookings left unset or saved outside 3 and 7. */
async function stampCorporateMonthlyTerms(accountId: string, requestId?: string) {
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  const monthly = corporateMonthlyTerms(contact?.paymentTermsDays);
  if (monthly !== 3 && monthly !== 7) return;
  await db
    .update(schema.quoteRequests)
    .set({ invoiceTermsDays: monthly, paymentPlan: null, updatedAt: new Date() })
    .where(
      and(
        eq(schema.quoteRequests.corporateContactId, accountId),
        or(
          isNull(schema.quoteRequests.invoiceTermsDays),
          eq(schema.quoteRequests.invoiceTermsDays, 0),
          sql`${schema.quoteRequests.invoiceTermsDays} not in (3, 7)`,
          sql`${schema.quoteRequests.paymentPlan} is not null`,
        ),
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

export async function refreshConsolidatedPayments(accountId: string) {
  const rows = await db
    .select({
      period: schema.corporatePeriodInvoices.period,
      molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId,
    })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId));
  for (const row of rows) {
    if (!row.molliePaymentId) continue;
    await refreshConsolidatedPayment(accountId, row.period);
  }
}

/** Refresh every stored invoice row for this billing month, including older supplement rows. */
export async function refreshMonthPayments(accountId: string, period: string) {
  if (!isBillingPeriod(period)) return null;
  const month = canonicalPeriod(period);
  const rows = await db
    .select({ period: schema.corporatePeriodInvoices.period, molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId));
  for (const row of rows) {
    if (billingMonth(row.period) !== month || !row.molliePaymentId) continue;
    await refreshConsolidatedPayment(accountId, row.period);
  }
  return periodRow(accountId, month);
}

async function cancelSiblingCheckouts(accountId: string, month: string, keepPeriod: string) {
  const rows = await db
    .select({
      id: schema.corporatePeriodInvoices.id,
      period: schema.corporatePeriodInvoices.period,
      molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId,
    })
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId));
  for (const row of rows) {
    if (billingMonth(row.period) !== month || row.period === keepPeriod || !row.molliePaymentId) continue;
    await cancelOpenCheckout(row.molliePaymentId, row.period);
  }
}

/** Webhook: Mollie sent only the payment id. Look the payment up and mark the matching consolidated invoice paid. */
export async function refreshCorporatePaymentByMollieId(mollieId: string): Promise<boolean> {
  const [byId] = await db
    .select()
    .from(schema.corporatePeriodInvoices)
    .where(eq(schema.corporatePeriodInvoices.molliePaymentId, mollieId))
    .limit(1);
  let payment: MolliePayment;
  try {
    payment = await readPayment(mollieId);
  } catch (err) {
    if (err instanceof MollieError && err.status === 404) return Boolean(byId);
    throw err;
  }
  if (payment.metadata?.type !== CORPORATE_CONSOLIDATED_TYPE) return Boolean(byId);
  const accountId = byId?.corporateAccountId || payment.metadata.corporateAccountId;
  const period = byId?.period || payment.metadata.period;
  if (!accountId || !period || !isBillingPeriod(period)) return false;
  const row = byId ?? (await periodRow(accountId, period));
  if (!row) return false;
  if (row.corporateAccountId !== accountId || row.period !== period) return true;
  if (row.molliePaymentId && row.molliePaymentId !== payment.id) {
    console.error("[corporate] superseded consolidated payment", period, payment.id, payment.status);
    if (payment.status === "paid" || payment.status === "pending" || payment.status === "authorized") {
      await notifyTeamSupersededConsolidatedPayment({
        accountId,
        period,
        paymentId: payment.id,
        currentPaymentId: row.molliePaymentId,
        status: payment.status,
      }).catch((err) => console.error("[corporate] superseded payment alert failed", err instanceof Error ? err.message : err));
    }
    return true;
  }
  if (!paymentMatches(payment, row)) return true;
  if (!row.molliePaymentId) {
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ molliePaymentId: payment.id, updatedAt: new Date() })
      .where(
        and(
          eq(schema.corporatePeriodInvoices.id, row.id),
          isNull(schema.corporatePeriodInvoices.molliePaymentId),
          sql`${schema.corporatePeriodInvoices.totalCents} = ${row.totalCents}`,
        ),
      );
  }
  await refreshConsolidatedPayment(accountId, period);
  return true;
}

export function receiptPath(locale: string, period: string) {
  return `/${locale}/corporate-partner/account/billing/receipt/${canonicalPeriod(period)}`;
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
  period = canonicalPeriod(period);
  await refreshMonthPayments(accountId, period);
  await refreshCorporatePeriodInvoice(accountId, period);
  const invoice = await consolidatedInvoiceFor(accountId, paymentTermsDays, period);
  if (!invoice) return { error: "Invoice not found", status: 404 };

  const lines = await payableLinesForPeriod(accountId, paymentTermsDays, period);
  const chargeCents = lines.reduce((sum, line) => sum + line.unpaidCents, 0);
  const balanceDue = Math.max(0, invoice.unpaidCents);
  if (!Number.isInteger(chargeCents) || chargeCents < 0) return { error: "Invoice amount is not valid.", status: 409 };
  if (invoice.status === "Paid" || chargeCents <= 0 || balanceDue <= 0) return { receipt: true };
  // Charge only the unpaid rides. The month total includes rides that are already paid.
  if (chargeCents !== balanceDue) {
    console.error("[corporate] consolidated checkout balance mismatch", period, chargeCents, balanceDue);
  }
  if (chargeCents > balanceDue) return { error: "Invoice amount is not valid.", status: 409 };

  const settlement = snapshotOf(lines);
  let row = await ensurePeriodRow(accountId, period, invoice.invoiceNumber, chargeCents, settlement);
  await cancelSiblingCheckouts(accountId, period, period);

  const reusable = async (paymentId: string | null | undefined) => {
    if (!paymentId) return null;
    try {
      const payment = await readPayment(paymentId);
      const checkout = safeCheckoutUrl(payment._links?.checkout?.href, origin);
      if (OPEN.has(payment.status) && checkout && paymentMatches(payment, { ...row, totalCents: chargeCents, molliePaymentId: paymentId })) {
        return checkout;
      }
    } catch (err) {
      console.error("[corporate] could not reuse Mollie checkout", period, err instanceof Error ? err.message : err);
    }
    return null;
  };

  if (row.molliePaymentId) {
    const refreshed = await refreshConsolidatedPayment(accountId, period);
    const latest = await consolidatedInvoiceFor(accountId, paymentTermsDays, period);
    if (!latest || latest.unpaidCents <= 0) return { receipt: true };
    const existing = await reusable(refreshed?.molliePaymentId ?? row.molliePaymentId);
    if (existing) return { url: existing };
    try {
      const stale = await readPayment(row.molliePaymentId);
      if (OPEN.has(stale.status) && stale.isCancelable) {
        await mollie("DELETE", `payments/${encodeURIComponent(row.molliePaymentId)}`);
      }
    } catch (err) {
      console.error("[corporate] could not cancel a stale consolidated checkout", period, err instanceof Error ? err.message : err);
    }
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ molliePaymentId: null, paymentUrl: null, updatedAt: new Date() })
      .where(and(eq(schema.corporatePeriodInvoices.id, row.id), eq(schema.corporatePeriodInvoices.molliePaymentId, row.molliePaymentId)));
    row = (await periodRow(accountId, period))!;
  }

  const config = mollieConfig();
  if (!config) return { error: "Mollie is not connected. Set MOLLIE_API_KEY.", status: 503 };
  if (mollieLiveSite() && config.mode !== "live") return { error: "Live payments are required.", status: 503 };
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
    if (!paymentMatches(payment, { ...row, totalCents: chargeCents })) return null;
    if (!OPEN.has(payment.status)) return null;
    return safeCheckoutUrl(payment._links?.checkout?.href, origin);
  };
  try {
    const attempt = (row.attemptCount ?? 0) + 1;
    await db
      .update(schema.corporatePeriodInvoices)
      .set({ attemptCount: attempt, updatedAt: new Date() })
      .where(eq(schema.corporatePeriodInvoices.id, row.id));
    const baseKey = `${accountId}:${period}:${chargeCents}:${attempt}`;
    let payment = await mollie<MolliePayment>("POST", "payments", body, baseKey);
    let checkout = usableCheckout(payment);
    if (!checkout) {
      payment = await mollie<MolliePayment>("POST", "payments", body, `${baseKey}:${payment.id || "retry"}`);
      checkout = usableCheckout(payment);
    }
    if (!checkout) {
      return { error: paymentMatches(payment, { ...row, totalCents: chargeCents }) ? "Mollie did not return a checkout URL." : "Mollie payment did not match this invoice.", status: 502 };
    }
    await db
      .update(schema.corporatePeriodInvoices)
      .set({
        molliePaymentId: payment.id,
        paymentUrl: checkout,
        state: "open",
        totalCents: chargeCents,
        settlement,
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
