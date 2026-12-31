"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin, requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";
import { mollieConfig } from "@/lib/mollie/config";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { refreshPayment, refundPayment, verifiedPaidCents } from "@/lib/mollie/pay";
import { declineBooking } from "@/lib/mollie/decline";
import { emailPaymentReminder } from "@/lib/email";
import { invoiceCents } from "@/lib/moneybird/invoice";
import { corporateBookingSettlesMonthly } from "@/lib/corporate/portal-session";

export type PaymentActionState = { ok?: boolean; error?: string };

/** Asks Mollie about each of the booking's payments again (and their refunds). */
export async function checkPayments(_prev: PaymentActionState, formData: FormData): Promise<PaymentActionState> {
  await requireAdmin();
  const t = (await adminDictionary()).admin.payments;
  const id = z.uuid().safeParse(formData.get("requestId"));
  if (!id.success) return { error: t.failed };
  const mode = mollieConfig()?.mode;
  if (!mode) return { error: t.failed };
  // Only payments of the key's own mode: Mollie does not know the others
  const rows = await db
    .select({ id: schema.payments.id })
    .from(schema.payments)
    .where(and(eq(schema.payments.requestId, id.data), eq(schema.payments.mode, mode)));
  let failed = false;
  for (const row of rows) {
    await refreshPayment(row.id).catch(() => {
      failed = true;
    });
  }
  revalidatePath("/admin/introducers");
  refresh();
  return failed ? { error: t.failed } : { ok: true };
}

/** The team gives money back through Mollie, for a cancelled booking (an amount in euros, at most what is left to refund). */
export async function refundAction(_prev: PaymentActionState, formData: FormData): Promise<PaymentActionState> {
  const admin = await requireAdmin();
  const t = (await adminDictionary()).admin.payments;
  const input = z.object({ paymentId: z.uuid(), amount: z.string().trim().max(12) }).safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: t.failed };
  const euros = Number(input.data.amount.replace(",", "."));
  if (!Number.isFinite(euros) || euros <= 0) return { error: t.refundInvalid };
  const result = await refundPayment(input.data.paymentId, Math.round(euros * 100), admin.id);
  revalidatePath("/admin/introducers");
  refresh();
  if (result.status === "done") return { ok: true };
  const messages: Record<string, string> = {
    too_much: t.refundTooMuch,
    not_cancelled: t.refundNotCancelled,
    busy: t.busy,
    mollie: t.refundMollie,
  };
  return { error: result.error === "mollie" && result.detail ? `${t.refundMollie} (${result.detail})` : (messages[result.error] ?? t.failed) };
}

/** Corporate invoice terms are 3 or 7 days. A retail booking may stay empty and pay at booking. */
export async function setInvoiceTerms(_prev: PaymentActionState, formData: FormData): Promise<PaymentActionState> {
  await requireAdmin();
  const t = (await adminDictionary()).admin.review;
  const id = z.uuid().safeParse(formData.get("requestId"));
  const raw = String(formData.get("terms") ?? "");
  if (!id.success) return { error: t.failed };
  const [booking] = await db
    .select({ corporateContactId: schema.quoteRequests.corporateContactId })
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, id.data))
    .limit(1);
  if (!booking) return { error: t.failed };
  const terms = raw === "3" || raw === "7" ? Number(raw) : booking.corporateContactId ? 3 : null;
  if (booking.corporateContactId && raw !== "3" && raw !== "7" && raw !== "") return { error: t.failed };
  if (!booking.corporateContactId && raw !== "" && terms === null) return { error: t.failed };
  await db.update(schema.quoteRequests).set({ invoiceTermsDays: terms, updatedAt: new Date() }).where(eq(schema.quoteRequests.id, id.data));
  const { refreshCorporateInvoiceForRequest } = await import("@/lib/corporate/mollie-invoice");
  await refreshCorporateInvoiceForRequest(id.data).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  refresh();
  return { ok: true };
}

/** Emails the customer the remaining balance, due date, and a link to pay on the booking page. */
export async function sendPaymentReminder(_prev: PaymentActionState, formData: FormData): Promise<PaymentActionState> {
  const admin = await requireArea("/admin/requests");
  const t = (await adminDictionary()).admin.payments;
  const id = z.uuid().safeParse(formData.get("requestId"));
  if (!id.success) return { error: t.failed };
  const [booking] = await db.select().from(schema.quoteRequests).where(eq(schema.quoteRequests.id, id.data)).limit(1);
  if (!mollieConfig()) return { error: t.failed };
  if (!booking || (await corporateBookingSettlesMonthly(booking))) return { error: t.failed };
  if (booking.status !== "confirmed" && booking.status !== "completed" && booking.status !== "paid") return { error: t.failed };
  const total = invoiceCents({ quotedAmount: booking.quotedAmount, priceEstimate: booking.priceEstimate ?? null }) ?? 0;
  const paid = await verifiedPaidCents(booking.id, mollieConfig()?.mode);
  const remaining = Math.max(0, total - paid);
  if (remaining <= 0) return { error: t.reminderNone };
  const sent = await emailPaymentReminder(booking);
  if (!sent) return { error: t.failed };
  await db.insert(schema.requestEvents).values({
    requestId: booking.id,
    adminId: admin.id,
    event: "reminder_sent",
    params: { amount: (remaining / 100).toFixed(2) },
  });
  refresh();
  return { ok: true };
}

/** "Decline and refund": the team cannot take a booking it has not approved, so everything paid goes back (lib/mollie/decline.ts). */
export async function declineAction(_prev: PaymentActionState, formData: FormData): Promise<PaymentActionState> {
  const admin = await requireAdmin();
  const t = (await adminDictionary()).admin.review;
  const id = z.uuid().safeParse(formData.get("requestId"));
  if (!id.success) return { error: t.failed };
  const reason = String(formData.get("reason") ?? "");
  const result = await declineBooking(id.data, admin.id, reason);
  revalidatePath("/admin/introducers");
  refresh();
  if (result.status === "done") return { ok: true };
  return { error: result.error === "not_open" ? t.stale : t.failed };
}
