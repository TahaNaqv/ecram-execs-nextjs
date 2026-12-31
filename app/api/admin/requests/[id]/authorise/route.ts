import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { can } from "@/lib/admin/access";
import { MANUAL_PAID_BLOCKED, setBookingStatus } from "@/lib/admin/approve";
import { refreshCorporateInvoiceForRequest } from "@/lib/corporate/mollie-invoice";
import { chargesFor } from "@/lib/admin/charges";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { emailUpdatedReceipt } from "@/lib/email";
import { mollieConfig, mollieConfigured } from "@/lib/mollie/config";
import { bookingReceivedCents } from "@/lib/mollie/pay";
import { getInvoiceUrl, invoiceBlocksStatus, isSent, linkedInvoice, liveInvoice, syncBooking } from "@/lib/moneybird/sync";
import { vatSplit } from "@/lib/payments/charges";
import { planFor } from "@/lib/payments/schedule";
import {
  CUSTOM_CLOSE_PROTECTION_ALERT,
  closeProtectionPackageTitle,
  closeProtectionVatCents,
  isCloseProtectionExtraLine,
  matchCloseProtectionPackage,
  normalizeCloseProtectionTier,
} from "@/lib/pricing/close-protection";
import {
  applyCustomCloseProtectionRate,
  centsOf,
  removeCloseProtectionFromPrice,
  storedQuoteEuros,
  type Price,
} from "@/lib/pricing/rates";
import { ACTIVE_STATUSES } from "@/lib/quotes/constants";

type IncomingCpEntry = {
  tier?: unknown;
  packageKey?: unknown;
  description?: unknown;
  amountExclVat?: unknown;
  isOnRequest?: unknown;
};

/** Returns the booking-level Close Protection net amount (cents excl. VAT) already stored on priceEstimate, if any. */
function existingBookingCpNetCents(price: Price | null | undefined): number | null {
  if (!price) return null;
  if (typeof price.customSecurityCents === "number" && price.customSecurityCents > 0) {
    return price.customSecurityCents;
  }
  if (typeof price.closeProtectionRateCents === "number" && price.closeProtectionRateCents > 0) {
    return price.closeProtectionRateCents;
  }
  const extrasNet = (Array.isArray(price.extras) ? price.extras : [])
    .filter((line) => isCloseProtectionExtraLine(line))
    .reduce((sum, line) => sum + (centsOf(line.amount) ?? 0), 0);
  return extrasNet > 0 ? extrasNet : null;
}

/**
 * The admin's status menu, Approve, and Close Protection receipt/invoice sync.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "bookings")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const sendMail = body.sendMail !== false;
    const regenerateReceipt = body.regenerateReceipt === true;

    const [before] = await db
      .select()
      .from(schema.quoteRequests)
      .where(eq(schema.quoteRequests.id, id))
      .limit(1);
    if (!before) return NextResponse.json({ error: "Request not found" }, { status: 404 });

    const requestedStatus =
      body.status === undefined && regenerateReceipt
        ? before.status
        : (body.status ?? "confirmed");

    // Paid is set only by the payment webhook — never from the admin status menu or Notify Client.
    if (body.status !== undefined && requestedStatus === "paid") {
      return NextResponse.json({ error: MANUAL_PAID_BLOCKED }, { status: 400 });
    }
    if (String(requestedStatus) === "payment") {
      return NextResponse.json({ error: "Unknown status" }, { status: 400 });
    }

    const keepPaidForReceipt = regenerateReceipt && before.status === "paid" && body.status === undefined;
    const parsedStatus = keepPaidForReceipt
      ? ({ success: true, data: "confirmed" as const } as const)
      : z.enum(ACTIVE_STATUSES).safeParse(requestedStatus);
    if (!parsedStatus.success) return NextResponse.json({ error: "Unknown status" }, { status: 400 });
    const newStatus = parsedStatus.data;

    if (!keepPaidForReceipt && newStatus === "paid") {
      return NextResponse.json({ error: MANUAL_PAID_BLOCKED }, { status: 400 });
    }

    const hasCpPayload =
      body.closeProtectionSelected !== undefined || Array.isArray(body.closeProtection);

    if (hasCpPayload) {
      const cpSelected = Boolean(body.closeProtectionSelected);
      const entries = (Array.isArray(body.closeProtection) ? body.closeProtection : []) as IncomingCpEntry[];
      const primary = entries[0];
      const activeCharges = await chargesFor(id).then((rows) => rows.filter((c) => c.status === "active"));

      const hasInvoicedActiveCharge = activeCharges.some((c) => Boolean(c.invoiceNumber));
      const canOverwriteActiveCharges = regenerateReceipt && activeCharges.length > 0 && !hasInvoicedActiveCharge;

      if (activeCharges.length > 0 && !canOverwriteActiveCharges) {
        // Close Protection is already applied via booking_charges (already included in quotedAmount for
        // balance billing, or billed on its own invoice for separate billing). Never re-apply onto
        // priceEstimate / quotedAmount during status changes, Notify Client, or when separately invoiced.
        if (regenerateReceipt && cpSelected && primary) {
          const rawAmount = Number(primary.amountExclVat);
          const requestedNetCents = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount * 100) : null;
          const existingChargeNetCents = vatSplit(activeCharges[0].amountCents, activeCharges[0].vatBasisPoints).netCents;
          const matchesExistingCharge =
            requestedNetCents != null && Math.abs(requestedNetCents - existingChargeNetCents) <= 1;
          if (!matchesExistingCharge) {
            return NextResponse.json(
              {
                error:
                  "An invoiced Close Protection charge already exists on this booking. Save a new amount as a separate Close Protection charge instead of replacing it here.",
              },
              { status: 409 },
            );
          }
        }
      } else if (cpSelected && primary) {
        const tier =
          normalizeCloseProtectionTier(primary.tier ?? primary.packageKey ?? primary.description) ??
          matchCloseProtectionPackage(primary.description)?.key ??
          before.priceEstimate?.closeProtectionTier ??
          null;
        const label =
          String(primary.description ?? "").trim() ||
          (tier ? closeProtectionPackageTitle(tier) : "Close protection");
        const isOnRequestPkg = Boolean(
          primary.isOnRequest ||
            tier === "cp_24h_2officers" ||
            matchCloseProtectionPackage(label)?.onRequest,
        );
        const rawAmountSupplied = primary.amountExclVat !== undefined && primary.amountExclVat !== null && String(primary.amountExclVat).trim() !== "";
        const rawAmount = Number(primary.amountExclVat);
        const hasAmount = Number.isFinite(rawAmount) && rawAmount > 0;

        if (rawAmountSupplied && !hasAmount && !isOnRequestPkg) {
          return NextResponse.json(
            { error: "Close Protection rate must be greater than €0.00 (excluding VAT)." },
            { status: 400 },
          );
        }
        if (rawAmountSupplied && Number.isFinite(rawAmount) && rawAmount < 0) {
          return NextResponse.json(
            { error: "Close Protection rate cannot be negative." },
            { status: 400 },
          );
        }
        if (isOnRequestPkg && !hasAmount && (newStatus === "confirmed" || newStatus === "quoted" || regenerateReceipt)) {
          return NextResponse.json({ error: CUSTOM_CLOSE_PROTECTION_ALERT }, { status: 400 });
        }

        const existingNetCents = existingBookingCpNetCents(before.priceEstimate);
        const existingTier = normalizeCloseProtectionTier(before.priceEstimate?.closeProtectionTier) ?? null;
        const existingLabel =
          before.priceEstimate?.closeProtectionLabel?.trim() ||
          (existingTier ? closeProtectionPackageTitle(existingTier) : "");
        const cpAlreadyApplied = Boolean(before.closeProtection && existingNetCents != null && existingNetCents > 0);

        // Status changes and Notify Client must never duplicate or overwrite Close Protection
        // when Close Protection is already applied on the booking.
        if (hasAmount && (regenerateReceipt || !cpAlreadyApplied)) {
          const netCents = Math.round(rawAmount * 100);
          const cpChanged =
            !before.closeProtection ||
            existingNetCents !== netCents ||
            existingTier !== tier ||
            existingLabel !== label ||
            canOverwriteActiveCharges;

          if (cpChanged) {
            if (!can(admin.role, admin.permissions, "approve")) {
              return NextResponse.json(
                { error: "Only staff who can approve bookings can update close protection pricing." },
                { status: 403 },
              );
            }
            if (netCents < 100 || netCents > 10_000_000) {
              return NextResponse.json(
                { error: "Enter a Close Protection amount from €1 to €100,000, excluding VAT." },
                { status: 400 },
              );
            }

            // Pre-addition / mutation guards: block altering booking-level CP on closed bookings
            // or once an invoice has been sent or payment received.
            if (before.status === "cancelled" || before.declinedAt) {
              return NextResponse.json(
                { error: "Close protection cannot be added or modified on a cancelled booking." },
                { status: 409 },
              );
            }
            if (before.status === "completed") {
              return NextResponse.json(
                { error: "Close protection cannot be added or modified on a completed booking." },
                { status: 409 },
              );
            }
            const [existingInvoice, receivedCents] = await Promise.all([
              liveInvoice(id).catch(() => null),
              bookingReceivedCents(id, mollieConfig()?.mode).catch(() => 0),
            ]);
            const invoiceAlreadySent = Boolean(existingInvoice && isSent(existingInvoice));
            const paymentAlreadyReceived =
              before.status === "paid" ||
              before.paymentStatus === "PAID" ||
              before.paymentStatus === "PARTIAL" ||
              receivedCents > 0;
            if (invoiceAlreadySent) {
              return NextResponse.json(
                {
                  error:
                    "An invoice has already been sent for this booking. Save Close Protection as a separate charge so it is invoiced on its own.",
                },
                { status: 409 },
              );
            }
            if (paymentAlreadyReceived) {
              return NextResponse.json(
                {
                  error:
                    "Payment has already been received for this booking. Save Close Protection as a separate charge instead of modifying the booking total.",
                },
                { status: 409 },
              );
            }

            const updatedPrice = before.priceEstimate
              ? applyCustomCloseProtectionRate(before.priceEstimate, netCents, {
                  tier,
                  label,
                  closeProtection: entries,
                })
              : null;
            const grossCents = updatedPrice ? updatedPrice.total : netCents + closeProtectionVatCents(netCents);
            const newQuotedAmount = (grossCents / 100).toFixed(2);
            const paymentPlan =
              before.paymentPlan ?? (mollieConfigured() ? planFor(before.pickupAt, amsterdamToday()) : null);

            await db.transaction(async (tx) => {
              if (canOverwriteActiveCharges) {
                await tx
                  .update(schema.bookingCharges)
                  .set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: admin.id })
                  .where(
                    and(
                      eq(schema.bookingCharges.requestId, id),
                      eq(schema.bookingCharges.kind, "close_protection"),
                      eq(schema.bookingCharges.status, "active"),
                    ),
                  );
              }
              await tx
                .update(schema.quoteRequests)
                .set({
                  closeProtection: true,
                  priceEstimate: updatedPrice,
                  quotedAmount: newQuotedAmount,
                  paymentPlan,
                  updatedAt: new Date(),
                })
                .where(eq(schema.quoteRequests.id, id));
              if (before.quotedAmount !== newQuotedAmount) {
                await tx.insert(schema.requestEvents).values({
                  requestId: id,
                  adminId: admin.id,
                  event: "changes",
                  params: {
                    changes: [{ kind: "quote", from: before.quotedAmount, to: newQuotedAmount }],
                  },
                });
              }
            });
          }
        }
      } else if (body.closeProtectionSelected === false && before.closeProtection) {
        if (!can(admin.role, admin.permissions, "approve")) {
          return NextResponse.json(
            { error: "Only staff who can approve bookings can remove close protection." },
            { status: 403 },
          );
        }
        if (before.status === "cancelled" || before.declinedAt || before.status === "completed") {
          return NextResponse.json(
            { error: "Close protection cannot be modified on a completed or cancelled booking." },
            { status: 409 },
          );
        }
        const [existingInvoice, receivedCents] = await Promise.all([
          liveInvoice(id).catch(() => null),
          bookingReceivedCents(id, mollieConfig()?.mode).catch(() => 0),
        ]);
        if ((existingInvoice && isSent(existingInvoice)) || before.status === "paid" || before.paymentStatus === "PAID" || before.paymentStatus === "PARTIAL" || receivedCents > 0) {
          return NextResponse.json(
            { error: "Close protection cannot be removed from the booking fare after an invoice has been sent or payment received." },
            { status: 409 },
          );
        }
        const updatedPrice = before.priceEstimate ? removeCloseProtectionFromPrice(before.priceEstimate) : null;
        const newQuotedAmount = updatedPrice ? storedQuoteEuros(updatedPrice) : before.quotedAmount;
        await db.transaction(async (tx) => {
          await tx
            .update(schema.quoteRequests)
            .set({
              closeProtection: false,
              priceEstimate: updatedPrice,
              quotedAmount: newQuotedAmount,
              updatedAt: new Date(),
            })
            .where(eq(schema.quoteRequests.id, id));
          if (before.quotedAmount !== newQuotedAmount) {
            await tx.insert(schema.requestEvents).values({
              requestId: id,
              adminId: admin.id,
              event: "changes",
              params: {
                changes: [{ kind: "quote", from: before.quotedAmount, to: newQuotedAmount }],
              },
            });
          }
        });
      }
    }

    if (regenerateReceipt && (keepPaidForReceipt || newStatus === before.status)) {
      const [latest] = await db
        .select()
        .from(schema.quoteRequests)
        .where(eq(schema.quoteRequests.id, id))
        .limit(1);
      if (!latest) return NextResponse.json({ error: "Request not found" }, { status: 404 });

      if (latest.status === "confirmed" || latest.status === "completed") {
        await syncBooking(latest.id, { deliver: sendMail ? "Email" : "Manual" }).catch((err) => {
          console.error(`[authorise] moneybird sync failed for ${latest.reference}`, err);
        });
      }
      const inv = await linkedInvoice(latest.id).catch(() => null);
      const invoiceUrl = getInvoiceUrl(inv);

      let emailed: boolean | null = sendMail ? false : null;
      if (sendMail) {
        try {
          const remainingActiveCharges = await chargesFor(latest.id).then((rows) =>
            rows.filter((c) => c.status === "active"),
          );
          const clientNote = typeof body.clientNote === "string" ? body.clientNote.trim().replace(/\s+/g, " ").slice(0, 500) : "";
          emailed = await emailUpdatedReceipt(latest, {
            invoiceUrl,
            charges: remainingActiveCharges,
            clientNote: clientNote || null,
          });
        } catch (err) {
          emailed = false;
          console.error(`[authorise] receipt email failed for ${latest.reference}`, err);
        }
      }

      revalidatePath("/admin/corporate");
      revalidatePath("/admin/introducers");
      revalidatePath("/admin");
      revalidatePath("/admin/requests");
      revalidatePath(`/admin/requests/${id}`);
      revalidatePath("/admin/financials");
      if (latest.corporateContactId) revalidatePath(`/admin/corporate/${latest.corporateContactId}`);
      await refreshCorporateInvoiceForRequest(latest.id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));

      return NextResponse.json({
        ok: true,
        emailed,
        receiptId: `${latest.reference}-RCP`,
        ...(invoiceUrl ? { invoiceUrl } : {}),
        ...(emailed === false ? { warning: "Receipt saved, but the client email could not be sent." } : {}),
      });
    }

    // Once Moneybird has sent the invoice the booking stays confirmed, is completed, or is cancelled (and then credited)
    if (await invoiceBlocksStatus(id, newStatus)) {
      return NextResponse.json(
        { error: "This booking's invoice has been sent from Moneybird. Cancel the booking to credit it instead.", invoice: true },
        { status: 409 },
      );
    }

    await refreshCorporateInvoiceForRequest(id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
    const result = await setBookingStatus(id, { newStatus, sendMail, adminId: admin.id });
    if (result.status === "missing") return NextResponse.json({ error: "Request not found" }, { status: 404 });
    if (result.status === "forbidden" || result.status === "settle_failed") {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    if (result.status === "clash") {
      return NextResponse.json(
        { error: `That car is already booked at that time (${result.reference}). Give this booking another car first.`, clash: result.reference },
        { status: 409 },
      );
    }
    const { emailed } = await result.followUp();
    const inv = await linkedInvoice(id).catch(() => null);
    const invoiceUrl = getInvoiceUrl(inv);

    revalidatePath("/admin/corporate");
    revalidatePath("/admin/introducers");
    revalidatePath("/admin");
    revalidatePath("/admin/requests");
    revalidatePath(`/admin/requests/${id}`);
    revalidatePath("/admin/financials");
    if (result.request.corporateContactId) revalidatePath(`/admin/corporate/${result.request.corporateContactId}`);
    // emailed is true only when the mail service accepted the send; null when no mail was requested
    return NextResponse.json({
      ok: true,
      emailed,
      receiptId: `${result.request.reference}-RCP`,
      ...(invoiceUrl ? { invoiceUrl } : {}),
      ...(emailed === false ? { warning: "Status saved, but the client email could not be sent." } : {}),
    });
  } catch (err: unknown) {
    console.error("[authorise] failed", err);
    return NextResponse.json({ error: "Failed to authorise quote" }, { status: 500 });
  }
}
