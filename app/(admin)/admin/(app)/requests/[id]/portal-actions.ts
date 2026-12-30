"use server";

import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { requireAdmin, requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { emailEnquiryStatus, emailPartnerBooking } from "@/lib/email";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { attachRestriction } from "@/lib/admin/portal";
import { corporateMonthlyTerms } from "@/lib/corporate/portal-session";
import { refreshCorporateInvoiceForRequest, refreshCorporatePeriodInvoice } from "@/lib/corporate/mollie-invoice";
import { billingMonthOf } from "@/lib/corporate/portal-invoices";
import { isUniqueViolation } from "@/lib/request-meta";
import { listFiles, removeFiles, signedUploadUrl, storageConfigured } from "@/lib/storage";

const id = z.uuid();
const q = schema.quoteRequests;

/** Links a request to a partner's account, so it appears in their portal. Only a partner who has an account can be chosen. */
export async function attachPartner(formData: FormData) {
  const admin = await requireAdmin();
  const input = z.object({ requestId: id, contactId: id }).safeParse(Object.fromEntries(formData));
  if (!input.success) return;
  const [partner] = await db
    .select({ id: schema.corporateContacts.id, name: schema.corporateContacts.name, paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(and(eq(schema.corporateContacts.id, input.data.contactId), isNotNull(schema.corporateContacts.passwordSetAt)))
    .limit(1);
  if (!partner) return;
  await db.transaction(async (tx) => {
    // A request that already holds a partner's messages or invoices can only go back to that same partner
    const allowed = await attachRestriction(tx, input.data.requestId);
    if (allowed && !allowed.includes(partner.id)) return;
    // Only a request that is not linked yet: moving one to another partner is detach, then attach
    const [row] = await tx
      .update(q)
      .set({ corporateContactId: partner.id, invoiceTermsDays: corporateMonthlyTerms(partner.paymentTermsDays) })
      .where(and(eq(q.id, input.data.requestId), isNull(q.corporateContactId)))
      .returning({ id: q.id });
    if (row) await tx.insert(schema.requestEvents).values({ requestId: row.id, adminId: admin.id, event: "attached", params: { partner: partner.name, by: "team" } });
  });
  await refreshCorporateInvoiceForRequest(input.data.requestId).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  refresh();
}

export async function detachPartner(formData: FormData) {
  const admin = await requireAdmin();
  const requestId = id.safeParse(formData.get("requestId"));
  if (!requestId.success) return;
  const detached = await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ contactId: q.corporateContactId, partner: schema.corporateContacts.name, pickupAt: q.pickupAt, createdAt: q.createdAt })
      .from(q)
      .leftJoin(schema.corporateContacts, eq(schema.corporateContacts.id, q.corporateContactId))
      .where(eq(q.id, requestId.data))
      .limit(1);
    if (!before?.contactId) return null;
    await tx.update(q).set({ corporateContactId: null }).where(eq(q.id, requestId.data));
    await tx.insert(schema.requestEvents).values({ requestId: requestId.data, adminId: admin.id, event: "detached", params: { partner: before.partner ?? "" } });
    return { contactId: before.contactId, period: billingMonthOf(before.pickupAt ?? before.createdAt) };
  });
  if (detached?.period) {
    await refreshCorporatePeriodInvoice(detached.contactId, detached.period).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  }
  refresh();
}

export type ReplyState = { ok?: boolean; error?: string };

/** A label a template left unfilled, such as "{date}" on a booking without one */
const UNFILLED = /\{\w+\}/;
const replyInput = z.object({
  requestId: id,
  body: z.string().trim().min(1, "Write a reply first.").max(2000, "That reply is too long.").refine((v) => !UNFILLED.test(v), "Fill in or remove the {…} labels first."),
  // The subject of the team's own template (28 Nov 2026): one line; empty keeps the standard subject
  subject: z
    .string()
    .optional()
    .transform((v) => (v ?? "").replace(/[\r\n\t\x00-\x1f]+/g, " ").trim())
    .pipe(z.string().max(200, "That subject is too long.").refine((v) => !UNFILLED.test(v), "Fill in or remove the {…} labels first.")),
});

/** The partner a request is linked to, for emailing them; null for a website visitor with no account. */
async function linkedPartner(contactId: string | null) {
  if (!contactId) return null;
  const [partner] = await db
    .select({ email: schema.corporateContacts.email, name: schema.corporateContacts.name, locale: schema.corporateContacts.locale })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  return partner ?? null;
}

/**
 * The team's reply in a request's conversation with its customer: a partner (emailed, shown in their portal) or a website
 * visitor with no account (emailed with the private link, shown on their booking's page).
 */
export async function replyToCustomer(_prev: ReplyState, formData: FormData): Promise<ReplyState> {
  // Emailing a customer is bookings work, not something every sign-in may do
  const admin = await requireArea("/admin/requests");
  const input = replyInput.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: input.error.issues[0]?.message ?? "Invalid input." };

  const [request] = await db.select().from(q).where(eq(q.id, input.data.requestId)).limit(1);
  if (!request) return { error: "Request not found." };
  const partner = await linkedPartner(request.corporateContactId);
  if (request.corporateContactId && !partner) return { error: "This request's partner account is gone." };

  await db.insert(schema.bookingMessages).values({ requestId: request.id, authorKind: "team", adminId: admin.id, kind: "message", body: input.data.body });
  after(() =>
    partner
      ? emailPartnerBooking({ request, to: partner, kind: "reply", message: input.data.body, subject: input.data.subject || null })
      : emailEnquiryStatus({ request, kind: "reply", message: input.data.body, subject: input.data.subject || null }),
  );
  refresh();
  return { ok: true };
}

export type DiscussState = { ok?: boolean; error?: string };

/**
 * "Discuss further" (the client, 8 Nov 2026): the booking manager cannot approve the booking as it is, so they write to the
 * customer and the booking goes to "in discussion". The status changes only if it is still the one the manager saw; the
 * status, the first message and the history are written together. The customer is emailed with the message and the link.
 */
export async function discussBooking(_prev: DiscussState, formData: FormData): Promise<DiscussState> {
  const admin = await requireArea("/admin/requests");
  const t = (await adminDictionary()).admin.review;
  const input = z
    .object({ requestId: id, seenStatus: z.string(), body: z.string().trim().min(1, t.messageRequired).max(2000, t.messageTooLong) })
    .safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: input.error.issues[0]?.message ?? t.failed };
  const { requestId, seenStatus, body } = input.data;

  const result = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(q).where(eq(q.id, requestId)).limit(1);
    if (!before || before.status !== seenStatus || !["new", "contacted"].includes(before.status)) return null;
    const [request] = await tx.update(q).set({ status: "contacted", updatedAt: sql`now()` }).where(and(eq(q.id, requestId), eq(q.status, seenStatus))).returning();
    if (!request) return null;
    await tx.insert(schema.bookingMessages).values({ requestId, authorKind: "team", adminId: admin.id, kind: "message", body });
    if (before.status !== "contacted") {
      await tx.insert(schema.requestEvents).values({ requestId, adminId: admin.id, event: "changes", params: { changes: [{ kind: "status", from: before.status, to: "contacted" }] } });
    }
    return request;
  });
  if (!result) return { error: t.stale };

  const partner = await linkedPartner(result.corporateContactId);
  after(() =>
    partner
      ? emailPartnerBooking({ request: result, to: partner, kind: "contacted", message: body })
      : emailEnquiryStatus({ request: result, kind: "contacted", message: body }),
  );
  refresh();
  return { ok: true };
}

/** Called when a team member opens a request that has customer messages nobody has read. */
export async function markMessagesSeen(requestId: string) {
  await requireAdmin();
  if (!id.safeParse(requestId).success) return;
  await db
    .update(schema.bookingMessages)
    .set({ seenByTeamAt: sql`now()` })
    .where(and(eq(schema.bookingMessages.requestId, requestId), inArray(schema.bookingMessages.authorKind, ["partner", "guest"]), isNull(schema.bookingMessages.seenByTeamAt)));
  // No refresh(): the open page already has the thread, and a refresh here restarts its Suspense
  // stream on every visit that still has an unread message.
}

// ── Invoices ─────────────────────────────────────────────────────────────────────────────────────────────────
// The same two-step upload as the driver documents: the server hands out a one-time signed link, the browser sends the
// PDF straight to the document store (which checks type, size and free space), then the server records it.

export type InvoiceUpload = { ok: true; url: string; path: string } | { ok: false; error: string };

/** Step one: a signed upload link for one invoice. The file is stored as <new folder>/invoice.pdf. */
export async function prepareInvoiceUpload(requestId: string): Promise<InvoiceUpload> {
  await requireAdmin();
  if (!id.safeParse(requestId).success) return { ok: false, error: "Invalid request." };
  if (!storageConfigured()) return { ok: false, error: "Document storage is not configured." };
  const [request] = await db.select({ contactId: q.corporateContactId }).from(q).where(eq(q.id, requestId)).limit(1);
  if (!request?.contactId) return { ok: false, error: "Link this request to a partner first." };
  const path = `${crypto.randomUUID()}/invoice.pdf`;
  return { ok: true, url: await signedUploadUrl(path), path };
}

/** Step two: the file is on disk; record it against the request and tell the partner. */
export async function recordInvoice(requestId: string, path: string, fileName: string): Promise<{ ok: boolean; error?: string }> {
  const admin = await requireAdmin();
  const input = z
    .object({ requestId: id, path: z.string().regex(/^[0-9a-f-]{36}\/invoice\.pdf$/), fileName: z.string().trim().min(1).max(200) })
    .safeParse({ requestId, path, fileName });
  if (!input.success) return { ok: false, error: "Invalid upload." };

  // What the store actually holds, not what the browser says it sent
  const [stored] = (await listFiles(input.data.path.split("/")[0])).filter((f) => f.name === "invoice.pdf");
  if (!stored) return { ok: false, error: "The file did not arrive. Please try again." };

  const [request] = await db.select().from(q).where(eq(q.id, input.data.requestId)).limit(1);
  if (!request?.corporateContactId) {
    await removeFiles([input.data.path]);
    return { ok: false, error: "Link this request to a partner first." };
  }
  // The name a partner sees: no path, no quotes or line breaks that could end up in a header
  const displayName = input.data.fileName.replace(/^.*[\\/]/, "").replace(/["\r\n]/g, "").slice(0, 120) || "invoice.pdf";
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.bookingInvoices).values({ requestId: request.id, path: input.data.path, fileName: displayName, size: stored.size, uploadedBy: admin.id });
      await tx.insert(schema.requestEvents).values({ requestId: request.id, adminId: admin.id, event: "invoice_added", params: { fileName: displayName } });
    });
  } catch (err) {
    // The same stored file recorded twice (a file belongs to one invoice): leave the first record and its file alone
    if (isUniqueViolation(err)) return { ok: false, error: "That file is already recorded as an invoice." };
    throw err;
  }
  const [partner] = await db
    .select({ email: schema.corporateContacts.email, name: schema.corporateContacts.name, locale: schema.corporateContacts.locale })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, request.corporateContactId))
    .limit(1);
  if (partner) after(() => emailPartnerBooking({ request, to: partner, kind: "invoice" }));
  refresh();
  return { ok: true };
}

export async function deleteInvoice(formData: FormData) {
  await requireAdmin();
  const invoiceId = id.safeParse(formData.get("invoiceId"));
  if (!invoiceId.success) return;
  const [gone] = await db.delete(schema.bookingInvoices).where(eq(schema.bookingInvoices.id, invoiceId.data)).returning({ path: schema.bookingInvoices.path });
  if (gone) await removeFiles([gone.path]);
  refresh();
}
