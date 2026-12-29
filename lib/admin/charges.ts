import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { BookingCharge } from "@/lib/db/schema";
import type { RequestEventChange } from "@/lib/admin/events";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { invoiceCents } from "@/lib/moneybird/invoice";
import { getInvoice, getInvoiceUrl, isSent, liveInvoice } from "@/lib/moneybird/sync";
import { moneybird } from "@/lib/moneybird/client";
import { mollieConfig } from "@/lib/mollie/config";
import { CLOSE_PROTECTION_VAT_BP, chargeBilling, vatSplit, withVat } from "@/lib/payments/charges";
import { closeProtectionNetCentsFromPrice } from "@/lib/pricing/close-protection";
import { bookingBalanceDueOn } from "@/lib/payments/schedule";
import {
  bookingTotalEuros,
  centsOf,
  hasPreGeneratedCloseProtection,
  removeCloseProtectionFromPrice,
} from "@/lib/pricing/rates";

const q = schema.quoteRequests;
const c = schema.bookingCharges;

export type ChargeView = Pick<
  BookingCharge,
  | "id"
  | "description"
  | "amountCents"
  | "vatBasisPoints"
  | "billing"
  | "status"
  | "acceptedAt"
  | "invoiceNumber"
  | "invoiceState"
  | "invoiceUrl"
  | "paidAt"
  | "lastError"
  | "createdAt"
>;

export type EmailAttachment = {
  filename: string;
  content: Buffer;
  contentType?: string;
};

export async function chargesFor(requestId: string): Promise<ChargeView[]> {
  return db
    .select({
      id: c.id,
      description: c.description,
      amountCents: c.amountCents,
      vatBasisPoints: c.vatBasisPoints,
      billing: c.billing,
      status: c.status,
      acceptedAt: c.acceptedAt,
      invoiceNumber: c.invoiceNumber,
      invoiceState: c.invoiceState,
      invoiceUrl: c.invoiceUrl,
      paidAt: c.paidAt,
      lastError: c.lastError,
      createdAt: c.createdAt,
    })
    .from(c)
    .where(eq(c.requestId, requestId))
    .orderBy(asc(c.createdAt));
}

const euros = (cents: number) => (cents / 100).toFixed(2);

/** Close protection that joined the booking's total (active "balance" charges), in cents. */
export async function balanceChargesCents(requestId: string): Promise<number> {
  const rows = await db
    .select({ amount: c.amountCents })
    .from(c)
    .where(and(eq(c.requestId, requestId), eq(c.billing, "balance"), eq(c.status, "active")));
  return rows.reduce((sum, row) => sum + row.amount, 0);
}

/**
 * A booking repriced from the rate card (its cars changed): the new rate-card total plus the close protection on it.
 */
export function repricedAmount(
  before: { quotedAmount: string | null; snapshotEuros: string | null },
  newSnapshotEuros: string | null,
  chargesCents: number,
): string | null {
  const plus = (value: string | null) => (value == null ? null : euros(Math.round(Number(value) * 100) + chargesCents));
  const fromRateCard = before.quotedAmount == null || Number(before.quotedAmount) === Number(plus(before.snapshotEuros));
  if (newSnapshotEuros == null) return before.quotedAmount;
  return fromRateCard ? plus(newSnapshotEuros) : before.quotedAmount;
}

/** Paid online so far, net of refunds and chargebacks, in the payment key's mode (0 without online payments). */
async function paidCents(requestId: string): Promise<number> {
  const mode = mollieConfig()?.mode;
  if (!mode) return 0;
  const rows = await db
    .select({
      amount: schema.payments.amountCents,
      refunded: schema.payments.refundedCents,
      back: schema.payments.chargedBackCents,
    })
    .from(schema.payments)
    .where(and(eq(schema.payments.requestId, requestId), eq(schema.payments.mode, mode), eq(schema.payments.status, "paid")));
  return rows.reduce((sum, row) => sum + row.amount - row.refunded - row.back, 0);
}

/** Downloads a Moneybird sales invoice PDF by ID for email attachment. */
async function fetchMoneybirdInvoicePdf(moneybirdId: string, filenameBase: string): Promise<EmailAttachment | null> {
  try {
    const raw = await moneybird<ArrayBuffer | Buffer | Uint8Array | string>(
      "GET",
      `sales_invoices/${encodeURIComponent(moneybirdId)}.pdf`,
    );
    const buffer =
      Buffer.isBuffer(raw)
        ? raw
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw)
          : raw instanceof Uint8Array
            ? Buffer.from(raw)
            : typeof raw === "string"
              ? Buffer.from(raw, "binary")
              : null;
    if (!buffer || buffer.byteLength === 0) return null;
    return {
      filename: `${filenameBase}.pdf`,
      content: buffer,
      contentType: "application/pdf",
    };
  } catch (err) {
    console.warn(`[charges] could not download Moneybird PDF ${moneybirdId}:`, err);
    return null;
  }
}

export type AddResult =
  | {
      ok: true;
      billing: "balance" | "separate";
      chargeId: string;
      invoiceNumber: string | null;
      invoiceState: string | null;
      invoiceUrl: string | null;
      invoiceError: string | null;
      emailed: boolean | null;
    }
  | { error: string };

const euroLabel = (cents: number) => `€${(Math.round(cents) / 100).toFixed(2)}`;

/**
 * Close Protection the customer has already paid, and the amount already on the booking, both excl. VAT.
 * A paid booking's price counts only when no paid charge already holds that amount.
 */
function closeProtectionCoverage(
  booking: { status: string; paymentStatus: string | null; priceEstimate: Parameters<typeof closeProtectionNetCentsFromPrice>[0] },
  charges: { status: string; billing: string; amountCents: number; vatBasisPoints: number; paidAt: Date | null; invoiceState: string | null }[],
): { paidNetCents: number; coveredNetCents: number } {
  const bookingPaid = booking.status === "paid" || booking.paymentStatus === "PAID";
  let paidFromCharges = 0;
  let activeNet = 0;
  for (const charge of charges) {
    if (charge.status !== "active") continue;
    const net = vatSplit(charge.amountCents, charge.vatBasisPoints).netCents;
    activeNet += net;
    const chargePaid = charge.paidAt != null || charge.invoiceState === "paid" || (charge.billing === "balance" && bookingPaid);
    if (chargePaid) paidFromCharges += net;
  }
  const priceNet = bookingPaid ? closeProtectionNetCentsFromPrice(booking.priceEstimate) : 0;
  const paidNetCents = paidFromCharges > 0 ? paidFromCharges : priceNet;
  const coveredNetCents = activeNet + (paidFromCharges > 0 ? 0 : priceNet);
  return { paidNetCents, coveredNetCents };
}

/** `amountCents` includes the VAT (the team types it excl. VAT; the action adds the 21%). */
export async function addCloseProtection(input: {
  requestId: string;
  /** Gross cents to invoice when `enteredNetCents` is omitted. */
  amountCents: number;
  /** The new Close Protection total excl. VAT, in cents. A later change invoices only the unpaid difference. */
  enteredNetCents?: number;
  description: string;
  /** Optional sentence for the customer email. Empty leaves the default email unchanged. */
  clientNote?: string | null;
  adminId: string;
  notify: boolean;
}): Promise<AddResult> {
  const paid = await paidCents(input.requestId);
  const { invoiceOpenParts } = await import("@/lib/moneybird/payments");
  // What the fare's own invoice has open: a paid booking fee invoice (a company on a payment window) says nothing about it
  const [open, currentInvoice] = await Promise.all([
    invoiceOpenParts(input.requestId).then((parts) => parts?.main ?? null).catch(() => null),
    liveInvoice(input.requestId).catch(() => null),
  ]);
  const invoiceAlreadySent = Boolean(currentInvoice && isSent(currentInvoice));

  const result = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(q).where(eq(q.id, input.requestId)).for("update").limit(1);
    if (!r) return { ok: false as const, error: "This booking no longer exists." };
    if (r.status === "cancelled" || r.declinedAt) return { ok: false as const, error: "This booking is cancelled." };
    if (r.status === "completed") return { ok: false as const, error: "Close protection cannot be added to a completed booking." };
    const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null });
    if (total == null) return { ok: false as const, error: "Give the booking its price first: close protection is added to it." };

    // Once the main booking's invoice is already sent or payment is settled, always bill Close Protection
    // separately so the already-sent invoice / booking total is never altered out of sync.
    const computedBilling = chargeBilling({
      pickupAt: r.pickupAt,
      today: amsterdamToday(),
      paidCents: paid,
      totalCents: total,
      balanceAttempted: r.balanceAttemptedAt != null,
      invoicePaid: open === 0 || r.status === "paid" || r.paymentStatus === "PAID",
    });
    const billing = invoiceAlreadySent ? "separate" : computedBilling;

    const canOverwriteExistingCp = !invoiceAlreadySent && paid === 0 && open !== 0 && r.status !== "paid" && r.paymentStatus !== "PAID";

    // Overwrite any pre-generated Close Protection on priceEstimate and cancel any prior un-invoiced
    // Close Protection charges so only one Close Protection charge exists on the booking.
    let strippedPrice = r.priceEstimate ?? null;
    let removedPreGenGrossCents = 0;
    let cancelledBalanceCents = 0;

    if (canOverwriteExistingCp) {
      if (r.priceEstimate && hasPreGeneratedCloseProtection(r.priceEstimate)) {
        const prevSnapTotal = centsOf(r.priceEstimate.total) ?? 0;
        strippedPrice = removeCloseProtectionFromPrice(r.priceEstimate);
        removedPreGenGrossCents = Math.max(0, prevSnapTotal - (centsOf(strippedPrice.total) ?? 0));
      }

      const priorUninvoiced = await tx
        .select({ id: c.id, amountCents: c.amountCents, billing: c.billing })
        .from(c)
        .where(
          and(
            eq(c.requestId, r.id),
            eq(c.kind, "close_protection"),
            eq(c.status, "active"),
            isNull(c.invoiceNumber),
            isNull(c.moneybirdId),
          ),
        );

      for (const prev of priorUninvoiced) {
        await tx
          .update(c)
          .set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: input.adminId })
          .where(eq(c.id, prev.id));
        if (prev.billing === "balance") cancelledBalanceCents += prev.amountCents;
      }
    }

    const baseTotalCents = Math.max(0, total - removedPreGenGrossCents - cancelledBalanceCents);

    const enteredNet = input.enteredNetCents ?? vatSplit(input.amountCents, CLOSE_PROTECTION_VAT_BP).netCents;
    const clientNote = input.clientNote?.trim().replace(/\s+/g, " ").slice(0, 500) || null;
    const priorCharges = await tx
      .select({
        status: c.status,
        billing: c.billing,
        amountCents: c.amountCents,
        vatBasisPoints: c.vatBasisPoints,
        paidAt: c.paidAt,
        invoiceState: c.invoiceState,
      })
      .from(c)
      .where(and(eq(c.requestId, r.id), eq(c.kind, "close_protection")));
    const { paidNetCents, coveredNetCents } = closeProtectionCoverage(r, priorCharges);
    let invoiceNet = enteredNet;
    let description = input.description;
    let priceDifference = false;
    if (!canOverwriteExistingCp && paidNetCents > 0) {
      const delta = enteredNet - coveredNetCents;
      if (delta <= 0) {
        return {
          ok: false as const,
          error: "This Close Protection amount is already covered by what the customer has paid. Enter a higher amount to invoice the difference.",
        };
      }
      if (delta < 100) {
        return { ok: false as const, error: "The Close Protection price difference must be at least €1.00 excl. VAT." };
      }
      invoiceNet = delta;
      priceDifference = true;
      description = `Close Protection price difference (adjusted from ${euroLabel(paidNetCents)} to ${euroLabel(enteredNet)} excl. VAT). This invoice covers the remaining ${euroLabel(delta)} excl. VAT.`;
      if (clientNote) description = `${description} ${clientNote}`.slice(0, 800);
    }
    const invoiceGross = withVat(invoiceNet, CLOSE_PROTECTION_VAT_BP);

    const [charge] = await tx
      .insert(c)
      .values({
        requestId: r.id,
        kind: "close_protection",
        description,
        amountCents: invoiceGross,
        vatBasisPoints: CLOSE_PROTECTION_VAT_BP,
        billing,
        createdBy: input.adminId,
      })
      .returning();

    const changes: RequestEventChange[] = [{ kind: "closeProtection", amount: euros(invoiceGross), billing }];
    const set: Partial<typeof q.$inferInsert> = {
      closeProtection: true,
      ...(strippedPrice !== r.priceEstimate ? { priceEstimate: strippedPrice } : {}),
      updatedAt: new Date(),
    };
    if (billing === "balance") {
      const before = bookingTotalEuros(r);
      const after = euros(baseTotalCents + invoiceGross);
      set.quotedAmount = after;
      if (before !== after) changes.push({ kind: "quote", from: before, to: after });
    } else if (removedPreGenGrossCents > 0 || cancelledBalanceCents > 0) {
      const before = bookingTotalEuros(r);
      const after = euros(baseTotalCents);
      set.quotedAmount = after;
      if (before !== after) changes.push({ kind: "quote", from: before, to: after });
    }

    await tx.update(q).set(set).where(eq(q.id, r.id));
    await tx.insert(schema.requestEvents).values({
      requestId: r.id,
      adminId: input.adminId,
      event: "changes",
      params: { changes },
    });

    return { ok: true, billing, charge, booking: { ...r, ...set }, priceDifference, clientNote } as const;
  });

  if (!result.ok) return { error: result.error };

  const { charge, booking } = result;
  let invoiceError: string | null = null;
  let attachments: EmailAttachment[] = [];
  let resolvedInvoiceUrl: string | null = null;

  try {
    if (result.billing === "separate") {
      const { issueChargeInvoice } = await import("@/lib/moneybird/charges");
      if (booking.status === "confirmed" || booking.status === "completed") {
        const invResult = await issueChargeInvoice(charge.id);
        if (invResult.status === "failed") invoiceError = invResult.error ?? "Invoice creation failed.";
      }

      const [updatedCharge] = await db
        .select({
          moneybirdId: c.moneybirdId,
          invoiceNumber: c.invoiceNumber,
          invoiceUrl: c.invoiceUrl,
        })
        .from(c)
        .where(eq(c.id, charge.id))
        .limit(1);

      resolvedInvoiceUrl = getInvoiceUrl({ url: updatedCharge?.invoiceUrl, moneybirdId: updatedCharge?.moneybirdId });
      if (updatedCharge?.moneybirdId) {
        const mbInv = await getInvoice(updatedCharge.moneybirdId).catch(() => null);
        resolvedInvoiceUrl = getInvoiceUrl(mbInv) || resolvedInvoiceUrl;
        const pdf = await fetchMoneybirdInvoicePdf(
          updatedCharge.moneybirdId,
          updatedCharge.invoiceNumber || `${booking.reference}-CP`,
        );
        if (pdf) attachments = [pdf];
      }
    } else if (booking.status === "confirmed" || booking.status === "completed") {
      const { syncBooking } = await import("@/lib/moneybird/sync");
      await syncBooking(booking.id);

      const currentBookingInv = await liveInvoice(booking.id).catch(() => null);
      resolvedInvoiceUrl = getInvoiceUrl(currentBookingInv);
      if (currentBookingInv?.moneybirdId) {
        const pdf = await fetchMoneybirdInvoicePdf(
          currentBookingInv.moneybirdId,
          currentBookingInv.number || booking.reference,
        );
        if (pdf) attachments = [pdf];
      }
    }
  } catch (err) {
    console.error(`[charges] ${booking.reference} close protection invoicing failed`, err);
    invoiceError = "Your payment could not be completed. Please try again or contact support.";
  }

  let emailed: boolean | null = null;
  if (input.notify) {
    const { emailCloseProtection } = await import("@/lib/email");
    emailed = await emailCloseProtection(
      booking,
      {
        description: charge.description,
        amountCents: charge.amountCents,
        vatBasisPoints: charge.vatBasisPoints,
        billing: charge.billing,
        invoiceUrl: resolvedInvoiceUrl,
        clientNote: result.clientNote,
        priceDifference: result.priceDifference,
      },
      result.billing === "balance" ? bookingBalanceDueOn(booking) : null,
      attachments,
    ).catch((err) => {
      console.error(`[charges] ${booking.reference} close protection email failed`, err);
      return false;
    });
  }

  const [fresh] = await db
    .select({
      moneybirdId: c.moneybirdId,
      invoiceNumber: c.invoiceNumber,
      invoiceState: c.invoiceState,
      invoiceUrl: c.invoiceUrl,
      lastError: c.lastError,
    })
    .from(c)
    .where(eq(c.id, charge.id))
    .limit(1);

  return {
    ok: true,
    billing: result.billing,
    chargeId: charge.id,
    invoiceNumber: fresh?.invoiceNumber ?? null,
    invoiceState: fresh?.invoiceState ?? null,
    invoiceUrl:
      getInvoiceUrl({ url: fresh?.invoiceUrl, moneybirdId: fresh?.moneybirdId }) ?? resolvedInvoiceUrl,
    invoiceError: fresh?.lastError ?? invoiceError,
    emailed,
  };
}

/**
 * Cancels a charge. "balance": the booking's total goes down again.
 * "separate": an invoice not yet sent is withdrawn; a sent one must be credited in Moneybird first (`credited`).
 */
export async function cancelCharge(input: {
  chargeId: string;
  adminId: string;
  credited: boolean;
}): Promise<{ ok: true } | { error: string; needsCredit?: true }> {
  const [charge] = await db.select().from(c).where(eq(c.id, input.chargeId)).limit(1);
  if (!charge || charge.status !== "active") return { ok: true };
  if (charge.billing === "separate" && !input.credited) {
    const { withdrawChargeInvoice } = await import("@/lib/moneybird/charges");
    const withdrawn = await withdrawChargeInvoice(charge).catch(() => false);
    if (!withdrawn) {
      return {
        error: "Its invoice was already sent. Credit it in Moneybird, then cancel it here and tick that it was credited.",
        needsCredit: true,
      };
    }
  }

  const done = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(c)
      .set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: input.adminId })
      .where(and(eq(c.id, charge.id), eq(c.status, "active")))
      .returning();
    if (!row) return null;

    const changes: RequestEventChange[] = [
      { kind: "closeProtection", amount: euros(charge.amountCents), billing: charge.billing, cancelled: true },
    ];
    if (charge.billing === "balance") {
      const [r] = await tx.select().from(q).where(eq(q.id, charge.requestId)).for("update").limit(1);
      if (r) {
        const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null });
        const after = total != null && total > charge.amountCents ? euros(total - charge.amountCents) : r.quotedAmount;
        const consented =
          r.consentedCents != null && charge.acceptedAt ? Math.max(0, r.consentedCents - charge.amountCents) : r.consentedCents;
        await tx
          .update(q)
          .set({ quotedAmount: after, consentedCents: consented, updatedAt: new Date() })
          .where(eq(q.id, r.id));
        changes.push({ kind: "quote", from: r.quotedAmount, to: after });
      }
    }

    await tx.insert(schema.requestEvents).values({
      requestId: charge.requestId,
      adminId: input.adminId,
      event: "changes",
      params: { changes },
    });
    return row;
  });

  if (done && charge.billing === "balance") {
    const { syncBooking } = await import("@/lib/moneybird/sync");
    await syncBooking(charge.requestId).catch((err) => console.error("[charges] invoice sync after cancel failed", err));
  }
  return { ok: true };
}

/**
 * The customer agrees, on their booking page, that the card saved for the balance also pays this close protection.
 */
export async function acceptCharge(requestId: string, chargeId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(q).where(eq(q.id, requestId)).for("update").limit(1);
    if (!r || r.consentedCents == null) return false;
    const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null }) ?? 0;
    const [row] = await tx
      .update(c)
      .set({ acceptedAt: new Date() })
      .where(
        and(
          eq(c.id, chargeId),
          eq(c.requestId, requestId),
          eq(c.billing, "balance"),
          eq(c.status, "active"),
          isNull(c.acceptedAt),
        ),
      )
      .returning({ amount: c.amountCents });
    if (!row) return false;
    await tx
      .update(q)
      .set({ consentedCents: Math.min(r.consentedCents + row.amount, Math.max(total, r.consentedCents)) })
      .where(eq(q.id, requestId));
    return true;
  });
}

/** The balance charges a card payment's customer still has to agree to (shown on their booking page). */
export function chargesToAccept(
  booking: {
    paymentPlan: string | null;
    consentedCents: number | null;
    balanceAttemptedAt: Date | null;
    quotedAmount: string | null;
    priceEstimate: unknown;
  },
  charges: ChargeView[],
): ChargeView[] {
  if (!booking.paymentPlan || booking.consentedCents == null || booking.balanceAttemptedAt) return [];
  const total = invoiceCents({ quotedAmount: booking.quotedAmount, priceEstimate: (booking.priceEstimate ?? null) as never }) ?? 0;
  if (booking.consentedCents >= total) return [];
  return charges.filter((charge) => charge.status === "active" && charge.billing === "balance" && !charge.acceptedAt);
}