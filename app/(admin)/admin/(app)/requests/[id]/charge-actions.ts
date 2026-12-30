"use server";

import { refresh, revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { can } from "@/lib/admin/access";
import { addCloseProtection, cancelCharge, type AddResult } from "@/lib/admin/charges";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { mollieConfig, mollieConfigured } from "@/lib/mollie/config";
import { bookingReceivedCents } from "@/lib/mollie/pay";
import { emailUpdatedReceipt } from "@/lib/email";
import { getInvoiceUrl, isSent, liveInvoice } from "@/lib/moneybird/sync";
import { CLOSE_PROTECTION_VAT_BP, withVat } from "@/lib/payments/charges";
import { amsterdamDay, planFor } from "@/lib/payments/schedule";
import { corporateBookingSettlesMonthly } from "@/lib/corporate/portal-session";
import { closeProtectionVatCents } from "@/lib/pricing/close-protection";
import { applyCustomCloseProtectionRate } from "@/lib/pricing/rates";
import { refreshCorporateInvoiceForRequest } from "@/lib/corporate/mollie-invoice";

const UUID = /^[0-9a-f-]{36}$/i;

/** Close protection on a booking after it was made: staff who may approve bookings only (as the security notes). */
export async function addCloseProtectionAction(formData: FormData): Promise<AddResult> {
  const admin = await requireAdmin();
  if (!can(admin.role, admin.permissions, "approve")) return { error: "Only staff who can approve bookings can add close protection." };
  const requestId = String(formData.get("requestId") ?? "");
  if (!UUID.test(requestId)) return { error: "This booking could not be found." };
  const text = String(formData.get("amount") ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) return { error: "Enter the amount in euros, excluding VAT (for example 450 or 450.00)." };
  // Typed excl. VAT (the client, 29 Nov 2026); the 21% is added here and the total incl. VAT is what is stored
  const netCents = Math.round(Number(text) * 100);
  if (netCents < 100 || netCents > 10_000_000) return { error: "Enter an amount from €1 to €100,000, excluding VAT." };
  const amountCents = withVat(netCents, CLOSE_PROTECTION_VAT_BP);
  const description = String(formData.get("description") ?? "").trim().replace(/\s+/g, " ") || "Close protection";
  if (description.length > 120) return { error: "The description can be at most 120 characters." };
  const clientNote = String(formData.get("clientNote") ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
  const result = await addCloseProtection({
    requestId,
    amountCents,
    enteredNetCents: netCents,
    description,
    clientNote: clientNote || null,
    adminId: admin.id,
    notify: formData.get("notify") === "on",
  });
  if ("ok" in result) {
    revalidatePath(`/admin/requests/${requestId}`);
    revalidatePath("/admin/financials");
    revalidatePath("/admin/introducers");
    revalidatePath("/admin");
    refresh();
  }
  return result;
}

export async function cancelChargeAction(formData: FormData): Promise<{ ok: true } | { error: string; needsCredit?: true }> {
  const admin = await requireAdmin();
  if (!can(admin.role, admin.permissions, "approve")) return { error: "Only staff who can approve bookings can change close protection." };
  const chargeId = String(formData.get("chargeId") ?? "");
  if (!UUID.test(chargeId)) return { error: "This charge could not be found." };
  const result = await cancelCharge({ chargeId, adminId: admin.id, credited: formData.get("credited") === "on" });
  if ("ok" in result) {
    revalidatePath("/admin/requests/[id]", "page");
    revalidatePath("/admin/financials");
    revalidatePath("/admin/introducers");
    refresh();
  }
  return result;
}

/**
 * Sets the custom security fare (excl. 21% VAT) on an "On Request" 24-Hour Close Protection booking,
 * recalculating total + VAT so the booking unlocks for approval & payment links.
 */
export async function setCustomCloseProtectionQuoteAction(
  formData: FormData,
): Promise<{ ok: true; totalEuros: string } | { error: string }> {
  const admin = await requireAdmin();
  if (!can(admin.role, admin.permissions, "approve")) {
    return { error: "Only staff who can approve bookings can set custom security rates." };
  }
  const requestId = String(formData.get("requestId") ?? "");
  if (!UUID.test(requestId)) return { error: "This booking could not be found." };
  const text = String(formData.get("amount") ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) {
    return { error: "Enter the custom security rate in euros, excluding VAT (for example 1800 or 1800.00)." };
  }
  const netCents = Math.round(Number(text) * 100);
  if (netCents < 100 || netCents > 10_000_000) {
    return { error: "Enter an amount from €1 to €100,000, excluding VAT." };
  }

  const [before] = await db
    .select()
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, requestId))
    .limit(1);
  if (!before) return { error: "This booking could not be found." };
  if (before.status === "cancelled" || before.declinedAt) {
    return { error: "Close protection pricing cannot be set on a cancelled booking." };
  }
  if (before.status === "completed") {
    return { error: "Close protection pricing cannot be set on a completed booking." };
  }

  const [existingInvoice, receivedCents, activeCharges] = await Promise.all([
    liveInvoice(requestId).catch(() => null),
    bookingReceivedCents(requestId, mollieConfig()?.mode).catch(() => 0),
    db
      .select({ id: schema.bookingCharges.id })
      .from(schema.bookingCharges)
      .where(and(eq(schema.bookingCharges.requestId, requestId), eq(schema.bookingCharges.status, "active")))
      .limit(1),
  ]);
  if (activeCharges.length > 0) {
    return { error: "An active Close Protection charge already exists on this booking." };
  }
  if (existingInvoice && isSent(existingInvoice)) {
    return { error: "An invoice has already been sent for this booking. Add Close Protection as a separate charge instead." };
  }
  if (
    before.status === "paid" ||
    before.paymentStatus === "PAID" ||
    before.paymentStatus === "PARTIAL" ||
    receivedCents > 0
  ) {
    return { error: "Payment has already been received for this booking. Add Close Protection as a separate charge instead." };
  }

  const updatedPrice = before.priceEstimate ? applyCustomCloseProtectionRate(before.priceEstimate, netCents) : null;
  const grossCents = updatedPrice ? updatedPrice.total : netCents + closeProtectionVatCents(netCents);
  const newQuotedAmount = (grossCents / 100).toFixed(2);
  const paymentPlan = (await corporateBookingSettlesMonthly(before)) ? null : before.paymentPlan ?? (mollieConfigured() ? planFor(before.pickupAt, amsterdamDay()) : null);

  const updatedRow = await db.transaction(async (tx) => {
    const [saved] = await tx
      .update(schema.quoteRequests)
      .set({
        priceEstimate: updatedPrice,
        quotedAmount: newQuotedAmount,
        closeProtection: true,
        paymentPlan,
        updatedAt: new Date(),
      })
      .where(eq(schema.quoteRequests.id, requestId))
      .returning();
    await tx.insert(schema.requestEvents).values({
      requestId,
      adminId: admin.id,
      event: "changes",
      params: { changes: [{ kind: "quote", from: before.quotedAmount, to: newQuotedAmount }] },
    });
    return saved;
  });

  if (updatedRow) {
    await refreshCorporateInvoiceForRequest(updatedRow.id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
    const invoiceUrl = getInvoiceUrl(existingInvoice);
    await emailUpdatedReceipt(updatedRow, { invoiceUrl }).catch((err) => {
      console.error(`[charge-actions] updated receipt email failed for ${updatedRow.reference}`, err);
    });
  }

  revalidatePath("/admin");
  revalidatePath("/admin/requests");
  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath("/admin/introducers");
  refresh();
  return { ok: true, totalEuros: newQuotedAmount };
}
