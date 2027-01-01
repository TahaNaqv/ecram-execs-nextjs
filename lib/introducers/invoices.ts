import "server-only";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amsterdamToday } from "@/lib/drivers/time";
import {
  notifyIntroducerDiscrepancy,
  sendIntroducerInvoiceApproved,
  sendIntroducerInvoiceReview,
  sendMoneybirdIncomingInvoice,
  notifyTeamMoneybirdInvoiceFailed,
} from "@/lib/email";
import { addBankingDays, monthBounds, previousMonth } from "./banking";
import { saveIntroducerPdf, readIntroducerPdf } from "./files";
import { htmlToPdf } from "./invoice-pdf";
import { renderInvoiceHtml } from "./invoice-html";
import { monthCommission } from "./revenue";
import { discrepancyNoteSchema } from "@/lib/validation/partner-fields";

const site = () => (process.env.SITE_URL ?? "").replace(/\/$/, "");

function vatRateOf(status: string | null) {
  if (status === "nl_21") return 21;
  if (status === "eu_reverse_charge" || status === "non_vat") return 0;
  return null;
}

function introducerReadyToInvoice(person: typeof schema.introducers.$inferSelect) {
  return Boolean(
    person.vatStatus &&
      person.legalName &&
      person.legalBillingAddress &&
      person.iban &&
      person.accountHolderName &&
      person.bankName,
  );
}

async function nextInvoiceNumber(year: string) {
  const prefix = `EE-SB-${year}-`;
  const [row] = await db
    .select({ invoiceNumber: schema.introducerInvoices.invoiceNumber })
    .from(schema.introducerInvoices)
    .where(sql`${schema.introducerInvoices.invoiceNumber} like ${`${prefix}%`}`)
    .orderBy(desc(schema.introducerInvoices.invoiceNumber))
    .limit(1);
  const last = row?.invoiceNumber.slice(prefix.length) ?? "0000";
  const next = String(Number(last) + 1).padStart(4, "0");
  return `${prefix}${next}`;
}

async function pdfFor(invoiceId: string, draft: boolean) {
  const [invoice] = await db.select().from(schema.introducerInvoices).where(eq(schema.introducerInvoices.id, invoiceId)).limit(1);
  if (!invoice) throw new Error("Invoice not found");
  const [introducer] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, invoice.introducerId)).limit(1);
  if (!introducer) throw new Error("Introducer not found");
  const html = await renderInvoiceHtml({
    invoice,
    introducer,
    draft,
    issueDate: amsterdamToday(invoice.createdAt),
  });
  return { invoice, introducer, bytes: await htmlToPdf(html) };
}

export async function generateIntroducerInvoices(month = previousMonth(amsterdamToday())) {
  const { start, end } = monthBounds(month);
  const people = await db.select().from(schema.introducers).where(eq(schema.introducers.status, "active"));
  const created: string[] = [];
  const skipped: { id: string; name: string; reason: string }[] = [];
  for (const person of people) {
    const [existing] = await db
      .select({ id: schema.introducerInvoices.id })
      .from(schema.introducerInvoices)
      .where(and(eq(schema.introducerInvoices.introducerId, person.id), eq(schema.introducerInvoices.billingPeriodStart, start)))
      .limit(1);
    if (existing) continue;
    const rate = vatRateOf(person.vatStatus);
    if (rate == null) {
      skipped.push({ id: person.id, name: person.legalName || person.name, reason: "VAT status is not set" });
      console.warn(`[introducers] skipped self-billing for ${person.id}: VAT status is not set`);
      continue;
    }
    if (!introducerReadyToInvoice(person)) {
      skipped.push({ id: person.id, name: person.legalName || person.name, reason: "Legal or bank details are incomplete" });
      console.warn(`[introducers] skipped self-billing for ${person.id}: legal or bank details are incomplete`);
      continue;
    }
    const figures = await monthCommission(person.id, month);
    if (figures.lines.length === 0) continue;
    const vatAmount = Math.round((figures.subtotalExVat * rate) / 100);
    const invoiceNumber = await nextInvoiceNumber(start.slice(0, 4));
    const reviewDeadlineAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const [invoice] = await db
      .insert(schema.introducerInvoices)
      .values({
        invoiceNumber,
        introducerId: person.id,
        billingPeriodStart: start,
        billingPeriodEnd: end,
        lineItems: figures.lines,
        commissionedBookingIds: figures.bookingIds,
        subtotalExVat: figures.subtotalExVat,
        vatRate: rate,
        vatAmount,
        totalIncVat: figures.subtotalExVat + vatAmount,
        status: "pending_review",
        reviewDeadlineAt,
      })
      .returning();
    try {
      const rendered = await pdfFor(invoice.id, true);
      const key = await saveIntroducerPdf(invoice.id, "draft", rendered.bytes);
      await db.update(schema.introducerInvoices).set({ pdfUrl: key }).where(eq(schema.introducerInvoices.id, invoice.id));
      if (person.email) {
        const sent = await sendIntroducerInvoiceReview({
          to: person.email,
          name: person.legalName || person.name,
          invoiceNumber,
          deadline: reviewDeadlineAt.toISOString(),
          portalUrl: `${site()}/introducer/invoices/${invoice.id}`,
          pdf: rendered.bytes,
        });
        if (!sent) {
          await db
            .update(schema.introducerInvoices)
            .set({ reviewDeadlineAt: null, discrepancyNote: "Review email failed to send. Auto-approval is paused until the review email is sent." })
            .where(eq(schema.introducerInvoices.id, invoice.id));
        }
      } else {
        await db
          .update(schema.introducerInvoices)
          .set({ reviewDeadlineAt: null, discrepancyNote: "Review email failed to send. Auto-approval is paused until the review email is sent." })
          .where(eq(schema.introducerInvoices.id, invoice.id));
      }
    } catch (err) {
      await db
        .update(schema.introducerInvoices)
        .set({ reviewDeadlineAt: null, discrepancyNote: "Review email failed to send. Auto-approval is paused until the review email is sent." })
        .where(eq(schema.introducerInvoices.id, invoice.id));
      console.error("[introducers] review email failed", invoiceNumber, err);
    }
    created.push(invoiceNumber);
  }
  return { month, created, skipped };
}

export async function approveIntroducerInvoice(invoiceId: string, introducerId?: string) {
  const [invoice] = await db.select().from(schema.introducerInvoices).where(eq(schema.introducerInvoices.id, invoiceId)).limit(1);
  if (!invoice) return { error: "Invoice not found." };
  if (introducerId && invoice.introducerId !== introducerId) return { error: "Invoice not found." };
  if (invoiceFinancialsLocked(invoice.status)) return { error: "This invoice is already approved." };
  if (invoice.status !== "pending_review") return { error: "This invoice is no longer waiting for review." };
  const expectedRate = invoice.vatRate === 21 || invoice.vatRate === 0 ? invoice.vatRate : null;
  if (expectedRate == null) return { error: "This invoice has an invalid VAT rate." };
  const approvedAt = new Date();
  const dueDate = addBankingDays(amsterdamToday(approvedAt), 5);
  await db
    .update(schema.introducerInvoices)
    .set({ dueDate, approvedAt })
    .where(and(eq(schema.introducerInvoices.id, invoiceId), eq(schema.introducerInvoices.status, "pending_review")));
  const rendered = await pdfFor(invoiceId, false);
  const locked = await db
    .update(schema.introducerInvoices)
    .set({ status: "approved", approvedAt, dueDate, discrepancyNote: null })
    .where(and(eq(schema.introducerInvoices.id, invoiceId), eq(schema.introducerInvoices.status, "pending_review")))
    .returning({ id: schema.introducerInvoices.id });
  if (locked.length === 0) return { error: "This invoice is no longer waiting for review." };
  const key = await saveIntroducerPdf(invoiceId, "invoice", rendered.bytes);
  let moneybird = false;
  for (let attempt = 0; attempt < 3 && !moneybird; attempt++) {
    moneybird = await sendMoneybirdIncomingInvoice({ invoiceNumber: invoice.invoiceNumber, pdf: rendered.bytes });
  }
  if (!moneybird) {
    await notifyTeamMoneybirdInvoiceFailed(
      invoice.invoiceNumber,
      process.env.MONEYBIRD_INCOMING_EMAIL?.trim() ? "Moneybird incoming email failed after retries." : "MONEYBIRD_INCOMING_EMAIL is not set.",
    ).catch((err) => console.error("[introducers] Moneybird failure alert failed", err));
  }
  if (rendered.introducer.email) {
    await sendIntroducerInvoiceApproved({
      to: rendered.introducer.email,
      name: rendered.introducer.legalName || rendered.introducer.name,
      invoiceNumber: invoice.invoiceNumber,
      dueDate,
      pdf: rendered.bytes,
    });
  }
  await db
    .update(schema.introducerInvoices)
    .set({ pdfUrl: key, moneybirdSentAt: moneybird ? new Date() : null })
    .where(eq(schema.introducerInvoices.id, invoiceId));
  return { ok: true as const };
}

export function invoiceFinancialsLocked(status: string) {
  return status === "approved" || status === "paid";
}

export async function reportIntroducerDiscrepancy(invoiceId: string, introducerId: string, note: string) {
  const parsed = discrepancyNoteSchema.safeParse(note);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Describe the discrepancy." };
  const clean = parsed.data;
  const [invoice] = await db.select().from(schema.introducerInvoices).where(eq(schema.introducerInvoices.id, invoiceId)).limit(1);
  if (!invoice || invoice.introducerId !== introducerId) return { error: "Invoice not found." };
  if (invoiceFinancialsLocked(invoice.status)) return { error: "This invoice is already approved." };
  if (invoice.status !== "pending_review") return { error: "This invoice is no longer waiting for review." };
  if (invoice.reviewDeadlineAt && invoice.reviewDeadlineAt.getTime() <= Date.now()) {
    return { error: "The review window has closed." };
  }
  await db
    .update(schema.introducerInvoices)
    .set({ status: "discrepancy_reported", discrepancyNote: clean })
    .where(eq(schema.introducerInvoices.id, invoiceId));
  const [person] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, introducerId)).limit(1);
  await notifyIntroducerDiscrepancy({
    invoiceNumber: invoice.invoiceNumber,
    introducerName: person?.legalName || person?.name || "Introducer",
    note: clean,
    adminUrl: `${site()}/admin/introducers/invoices`,
  });
  return { ok: true as const };
}

export async function autoReleaseIntroducerInvoices() {
  const due = await db
    .select({ id: schema.introducerInvoices.id })
    .from(schema.introducerInvoices)
    .where(and(eq(schema.introducerInvoices.status, "pending_review"), lte(schema.introducerInvoices.reviewDeadlineAt, new Date())));
  const released: string[] = [];
  for (const row of due) {
    const [invoice] = await db
      .select({ discrepancyNote: schema.introducerInvoices.discrepancyNote, reviewDeadlineAt: schema.introducerInvoices.reviewDeadlineAt })
      .from(schema.introducerInvoices)
      .where(eq(schema.introducerInvoices.id, row.id))
      .limit(1);
    if (!invoice?.reviewDeadlineAt) continue;
    if (invoice.discrepancyNote?.includes("Review email failed")) continue;
    const result = await approveIntroducerInvoice(row.id);
    if ("ok" in result) released.push(row.id);
  }
  return { released: released.length };
}

export async function resolveIntroducerDiscrepancy(invoiceId: string, action: "reopen" | "approve") {
  const [invoice] = await db.select().from(schema.introducerInvoices).where(eq(schema.introducerInvoices.id, invoiceId)).limit(1);
  if (!invoice || invoice.status !== "discrepancy_reported") return { error: "This invoice has no open discrepancy." };
  if (action === "reopen") {
    const month = invoice.billingPeriodStart.slice(0, 7);
    // Recalculate without this invoice, or its own bookings count as already commissioned and it comes out at €0.
    const figures = await monthCommission(invoice.introducerId, month, undefined, invoice.id);
    const [person] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, invoice.introducerId)).limit(1);
    const rate = vatRateOf(person?.vatStatus ?? null);
    if (rate == null) return { error: "Set the introducer VAT status before reopening this invoice." };
    const vatAmount = Math.round((figures.subtotalExVat * rate) / 100);
    await db
      .update(schema.introducerInvoices)
      .set({
        status: "pending_review",
        reviewDeadlineAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        lineItems: figures.lines,
        commissionedBookingIds: figures.bookingIds,
        subtotalExVat: figures.subtotalExVat,
        vatRate: rate,
        vatAmount,
        totalIncVat: figures.subtotalExVat + vatAmount,
        discrepancyNote: null,
      })
      .where(eq(schema.introducerInvoices.id, invoiceId));
    const rendered = await pdfFor(invoiceId, true);
    const key = await saveIntroducerPdf(invoiceId, "draft", rendered.bytes);
    await db.update(schema.introducerInvoices).set({ pdfUrl: key }).where(eq(schema.introducerInvoices.id, invoiceId));
    if (person?.email) {
      const deadline = new Date(Date.now() + 48 * 60 * 60 * 1000);
      const sent = await sendIntroducerInvoiceReview({
        to: person.email,
        name: person.legalName || person.name,
        invoiceNumber: invoice.invoiceNumber,
        deadline: deadline.toISOString(),
        portalUrl: `${site()}/introducer/invoices/${invoice.id}`,
        pdf: rendered.bytes,
      });
      if (!sent) {
        await db
          .update(schema.introducerInvoices)
          .set({ reviewDeadlineAt: null, discrepancyNote: "Review email failed to send. Auto-approval is paused until the review email is sent." })
          .where(eq(schema.introducerInvoices.id, invoiceId));
      }
    }
    return { ok: true as const };
  }
  await db.update(schema.introducerInvoices).set({ status: "pending_review" }).where(eq(schema.introducerInvoices.id, invoiceId));
  return approveIntroducerInvoice(invoiceId);
}

export async function markIntroducerInvoicePaid(invoiceId: string) {
  const updated = await db
    .update(schema.introducerInvoices)
    .set({ status: "paid", paidAt: new Date() })
    .where(and(eq(schema.introducerInvoices.id, invoiceId), eq(schema.introducerInvoices.status, "approved")))
    .returning({ id: schema.introducerInvoices.id });
  if (updated.length === 0) return { error: "Only an approved invoice can be marked paid." };
  return { ok: true as const };
}

export async function invoicePdfBytes(invoiceId: string, introducerId?: string) {
  const [invoice] = await db.select().from(schema.introducerInvoices).where(eq(schema.introducerInvoices.id, invoiceId)).limit(1);
  if (!invoice?.pdfUrl) return null;
  if (introducerId && invoice.introducerId !== introducerId) return null;
  const bytes = await readIntroducerPdf(invoice.pdfUrl);
  return bytes ? { invoice, bytes } : null;
}
