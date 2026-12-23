"use server";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { refreshClientRouter } from "@/lib/admin/refresh-client";
import { fillTemplate } from "@/lib/admin/template-tags";
import { TEMPLATE_DEFAULTS, templateOverride } from "@/lib/admin/templates";
import { requireArea } from "@/lib/auth/session";
import { LANDING_LOCALE } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { commissionFor, isMonth, monthLabel, shiftMonth } from "@/lib/admin/introducers";
import { amsterdamToday } from "@/lib/drivers/time";
import { saveIntroducerPdf } from "@/lib/introducers/files";
import { hashInviteToken } from "@/lib/introducers/session";
import { generateIntroducerInvoices, markIntroducerInvoicePaid, resolveIntroducerDiscrepancy } from "@/lib/introducers/invoices";
import { sendIntroducerInvite } from "@/lib/email";
import { emailTaken } from "@/lib/partners/email-unique";
import {
  fieldIssues,
  firstIssue,
  introducerCompanyDatesSchema,
  introducerProfileSchema,
  INVITE_HOURS,
  INVITE_RESEND_MS,
  pdfBytesIssue,
  pdfUploadIssue,
} from "@/lib/validation/partner-fields";
import { randomBytes } from "node:crypto";

const BOOKKEEPER = "bookkeeper@ecramexecs.com";

function refreshBoard() {
  revalidatePath("/admin/introducers");
  refreshClientRouter();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SaveResult = { ok: true; id: string } | { error: string; fields?: Record<string, string> };

function formText(formData: FormData, key: string) {
  return String(formData.get(key) ?? "");
}

async function pdfFromForm(file: FormDataEntryValue | null): Promise<null | { error: string } | { bytes: Uint8Array }> {
  if (!(file instanceof File) || file.size === 0) return null;
  const uploadIssue = pdfUploadIssue(file);
  if (uploadIssue) return { error: uploadIssue };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bytesIssue = pdfBytesIssue(bytes);
  if (bytesIssue) return { error: bytesIssue };
  return { bytes };
}

/**
 * Adds an introducer (no id) or updates one (id), then links the ticked corporate partners to them.
 * Partners unticked in the dialog are unlinked (if still linked here); a ticked partner
 * that belonged to another introducer moves here. Archived partners are never touched.
 */
export async function saveIntroducer(formData: FormData): Promise<SaveResult> {
  const admin = await requireArea("/admin/introducers");
  const id = String(formData.get("id") ?? "").trim();
  if (id && !UUID.test(id)) return { error: "This introducer could not be found. Reload the page and try again." };
  if (!id && admin.role !== "owner" && admin.role !== "manager") return { error: "Only an admin can create an introducer." };

  const notes = formData.has("notes") ? String(formData.get("notes") ?? "").trim() : null;
  if (notes && notes.length > 500) return { error: "Notes can be at most 500 characters." };

  const partnerIds = [...new Set(formData.getAll("partner").map((value) => String(value)))];
  const partnerWas = new Set(formData.getAll("partnerWas").map((value) => String(value)).filter((value) => UUID.test(value)));
  if (partnerIds.some((partnerId) => !UUID.test(partnerId))) return { error: "One of the chosen corporate partners could not be found." };
  if (partnerIds.length > 0) {
    const found = await db
      .select({ id: schema.corporateContacts.id })
      .from(schema.corporateContacts)
      .where(and(inArray(schema.corporateContacts.id, partnerIds), isNull(schema.corporateContacts.archivedAt)));
    if (found.length !== partnerIds.length) return { error: "One of the chosen corporate partners was archived or removed. Reload the page and try again." };
  }

  const [existing] = id ? await db.select().from(schema.introducers).where(eq(schema.introducers.id, id)).limit(1) : [];
  if (id && !existing) return { error: "This introducer could not be found. Reload the page and try again." };
  const secrets = admin.role === "owner" || admin.role === "manager";
  const kept = (key: string, fallback: string | null | undefined) => (formData.has(key) ? formText(formData, key) : (fallback ?? ""));
  const currencyRaw = formData.has("currency") ? formText(formData, "currency").trim().toUpperCase() : "EUR";
  const today = amsterdamToday();
  const parsed = introducerProfileSchema(today).safeParse({
    introducerType: formText(formData, "introducerType"),
    legalName: formText(formData, "legalName") || formText(formData, "name"),
    titlePosition: formText(formData, "titlePosition"),
    companyName: formText(formData, "companyName") || formText(formData, "company"),
    registrationNumber: formText(formData, "registrationNumber"),
    vatStatus: formText(formData, "vatStatus"),
    vatNumber: formText(formData, "vatNumber"),
    legalBillingAddress: formText(formData, "legalBillingAddress"),
    country: formText(formData, "country") || "NL",
    email: formText(formData, "email"),
    phone: formText(formData, "phone").replace(/\s+/g, ""),
    accountHolderName: secrets ? formText(formData, "accountHolderName") : (existing?.accountHolderName ?? ""),
    bankName: secrets ? formText(formData, "bankName") : (existing?.bankName ?? ""),
    bankAddress: secrets ? formText(formData, "bankAddress") : (existing?.bankAddress ?? ""),
    bankCountry: secrets ? formText(formData, "bankCountry") : (existing?.bankCountry ?? ""),
    iban: secrets ? formText(formData, "iban") : (existing?.iban ?? ""),
    bicSwift: secrets ? formText(formData, "bicSwift") : (existing?.bicSwift ?? ""),
    currency: currencyRaw,
    paymentReference: secrets ? formText(formData, "paymentReference") : (existing?.paymentReference ?? ""),
    agreementEffectiveDate: formText(formData, "agreementEffectiveDate") || formText(formData, "startDate"),
    status: formText(formData, "status") || (existing?.status ?? "active"),
  });
  if (!parsed.success) return { error: firstIssue(parsed.error), fields: fieldIssues(parsed.error) };
  const profile = parsed.data;
  if (await emailTaken(profile.email, id ? { introducerId: id } : undefined)) {
    return { error: "This email is already used by an introducer or another login.", fields: { email: "This email is already used by an introducer or another login." } };
  }

  const agreement = secrets ? await pdfFromForm(formData.get("agreementPdf")) : null;
  if (agreement && "error" in agreement) return { error: agreement.error, fields: { agreementPdf: agreement.error } };
  const hasAgreement = Boolean(agreement && "bytes" in agreement) || Boolean(existing?.agreementPdfUrl);
  if (profile.status === "active" && !hasAgreement) {
    return { error: "Upload the signed agreement PDF before the introducer can be active.", fields: { agreementPdf: "Upload the signed agreement PDF before the introducer can be active." } };
  }
  if (!id && !(agreement && "bytes" in agreement)) {
    return { error: "A new introducer needs the signed agreement PDF.", fields: { agreementPdf: "A new introducer needs the signed agreement PDF." } };
  }

  const dates = introducerCompanyDatesSchema(today).safeParse({ dateOfIntroduction: today, firstCompletedBookingDate: null });
  if (!dates.success) return { error: firstIssue(dates.error) };

  const legalName = profile.legalName;
  const values = {
    name: legalName,
    legalName,
    introducerType: profile.introducerType,
    titlePosition: profile.titlePosition,
    companyName: profile.companyName,
    company: profile.companyName,
    registrationNumber: profile.registrationNumber,
    vatNumber: profile.vatNumber,
    vatStatus: profile.vatStatus,
    legalBillingAddress: profile.legalBillingAddress,
    country: profile.country,
    accountHolderName: profile.accountHolderName,
    bankName: profile.bankName,
    bankAddress: profile.bankAddress,
    bankCountry: profile.bankCountry,
    iban: profile.iban,
    bicSwift: profile.bicSwift,
    currency: "EUR",
    paymentReference: profile.paymentReference,
    agreementEffectiveDate: profile.agreementEffectiveDate,
    email: profile.email,
    phone: profile.phone,
    startDate: profile.agreementEffectiveDate,
    notes: formData.has("notes") ? (notes || null) : (existing?.notes ?? null),
    active: profile.status === "active",
    status: profile.status,
  };

  let savedId: string | null;
  try {
    savedId = await db.transaction(async (tx) => {
    let introducerId = id;
    if (id) {
      const updated = await tx.update(schema.introducers).set(values).where(eq(schema.introducers.id, id)).returning({ id: schema.introducers.id });
      if (updated.length === 0) return null;
    } else {
      const [created] = await tx.insert(schema.introducers).values(values).returning({ id: schema.introducers.id });
      introducerId = created.id;
    }
    // Only what changed in this dialog: unticked partners leave this introducer (if still theirs), newly ticked ones join it.
    // A partner linked by someone else while the dialog was open is left as it is.
    const removed = [...partnerWas].filter((partnerId) => !partnerIds.includes(partnerId));
    const added = partnerIds.filter((partnerId) => !partnerWas.has(partnerId));
    if (removed.length > 0) {
      await tx
        .update(schema.corporateContacts)
        .set({ introducerId: null })
        .where(and(inArray(schema.corporateContacts.id, removed), eq(schema.corporateContacts.introducerId, introducerId!), isNull(schema.corporateContacts.archivedAt)));
    }
    if (added.length > 0) {
      await tx.update(schema.corporateContacts).set({ introducerId }).where(and(inArray(schema.corporateContacts.id, added), isNull(schema.corporateContacts.archivedAt)));
    }
    const today = amsterdamToday();
    for (const partnerId of partnerIds) {
      await tx
        .insert(schema.introducerCompanies)
        .values({ introducerId: introducerId!, corporateAccountId: partnerId, dateOfIntroduction: today })
        .onConflictDoUpdate({
          target: schema.introducerCompanies.corporateAccountId,
          set: { introducerId: introducerId!, updatedAt: new Date() },
        });
    }
    if (removed.length > 0) {
      await tx.delete(schema.introducerCompanies).where(and(inArray(schema.introducerCompanies.corporateAccountId, removed), eq(schema.introducerCompanies.introducerId, introducerId!)));
    }
    if (agreement && "bytes" in agreement) {
      const key = await saveIntroducerPdf(introducerId!, "agreement", agreement.bytes);
      await tx.update(schema.introducers).set({ agreementPdfUrl: key }).where(eq(schema.introducers.id, introducerId!));
    }
    if (profile.status === "terminated") {
      await tx.delete(schema.introducerSessions).where(eq(schema.introducerSessions.introducerId, introducerId!));
    }
    return introducerId;
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The introducer could not be saved." };
  }
  if (!savedId) return { error: "This introducer no longer exists. Reload the page." };

  revalidatePath("/admin/corporate");
  revalidatePath(`/admin/introducers/${savedId}`);
  refreshBoard();
  return { ok: true, id: savedId };
}

export async function deleteIntroducer(formData: FormData) {
  await requireArea("/admin/introducers");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  await db.delete(schema.introducers).where(eq(schema.introducers.id, id));
  refreshBoard();
}

/**
 * Sends the invoice request for one Amsterdam month and keeps a record of the figure sent (the client, 28 Nov 2026:
 * commission is paid mid the following month). The figures are worked out here, never taken from the browser; when they
 * changed since the dialog was opened (a payment came in), nothing is sent. The bookkeeper is always copied, and the
 * request is recorded only when the email went out.
 */
export async function emailIntroducer(formData: FormData): Promise<{ ok: true } | { error: string }> {
  // Figures come from the per-company paid-in-full engine (lib/introducers/revenue.ts).
  const admin = await requireArea("/admin/introducers");
  const id = String(formData.get("id") ?? "");
  const month = String(formData.get("month") ?? "");
  if (!UUID.test(id)) return { error: "That introducer could not be found." };
  const thisMonth = amsterdamToday().slice(0, 7);
  if (!isMonth(month) || month > thisMonth || month < shiftMonth(thisMonth, -11)) return { error: "Choose one of the last twelve months." };
  const [person] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, id)).limit(1);
  if (!person?.email) return { error: "Add an email address for this introducer first." };

  const figures = await commissionFor(id, month);
  const expected = Number(formData.get("expectedCents"));
  if (Number.isFinite(expected) && expected !== figures.commissionCents) {
    return { error: "The commission for that month has changed since this page was opened. Reload the page and check the message." };
  }
  const amount = formatCurrency(figures.commissionCents / 100);
  const netTotal = formatCurrency(figures.netCents / 100);
  const monthYear = monthLabel(month);
  const tags = { amount, name: person.name, introducerName: person.name, monthYear, commission: amount, netTotal };
  const savedTemplate = await templateOverride("introducer_commission");
  const fallback = TEMPLATE_DEFAULTS.introducer_commission;
  // One line, so the subject cannot add headers; the message is capped
  const subject = (String(formData.get("subject") ?? "").replace(/[\r\n\t\x00-\x1f]+/g, " ").trim() || fillTemplate(savedTemplate?.subject ?? fallback.subject, tags)).slice(0, 200);
  const body = (String(formData.get("body") ?? "").trim() || fillTemplate(savedTemplate?.body ?? fallback.body, tags)).slice(0, 4000);
  const extra = process.env.BOOKKEEPER_EMAIL?.trim().toLowerCase();
  const cc = [BOOKKEEPER, ...(extra && extra !== BOOKKEEPER ? [extra] : [])];
  const { sendIntroducerCommission } = await import("@/lib/email");
  const sent = await sendIntroducerCommission({ to: person.email, subject, body, cc, fromName: admin.name });
  if (!sent) return { error: "The email could not be sent. Nothing was recorded; please try again." };
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.introducerCommissionRequests).values({ introducerId: id, month, netCents: figures.netCents, commissionCents: figures.commissionCents, sentBy: admin.id });
      await tx.update(schema.introducers).set({ lastInvoiceRequestedAt: new Date() }).where(eq(schema.introducers.id, id));
    });
  } catch (err) {
    // The email went out: say so, so nobody sends it a second time
    console.error(`[introducers] invoice request for ${month} emailed to ${id} but not recorded`, err);
    return { error: "The email was sent, but it could not be recorded. Please do not send it again; let the developer know." };
  }
  refreshBoard();
  return { ok: true };
}

export async function sendAccountSetupLink(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/introducers");
  if (admin.role !== "owner" && admin.role !== "manager") return { error: "Only an admin can send a setup link." };
  const id = String(formData.get("id") ?? "");
  if (!UUID.test(id)) return { error: "That introducer could not be found." };
  const [person] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, id)).limit(1);
  if (!person?.email) return { error: "Add an email address before sending the setup link." };
  if (person.status !== "active") return { error: "A terminated introducer cannot receive a setup link." };
  if (person.inviteSentAt && Date.now() - person.inviteSentAt.getTime() < INVITE_RESEND_MS) {
    return { error: "Wait five minutes before sending another setup link." };
  }
  const token = randomBytes(32).toString("base64url");
  await db
    .update(schema.introducers)
    .set({
      inviteToken: hashInviteToken(token),
      inviteTokenExpiresAt: new Date(Date.now() + INVITE_HOURS * 60 * 60 * 1000),
      inviteSentAt: new Date(),
    })
    .where(eq(schema.introducers.id, id));
  const site = (process.env.SITE_URL ?? "").replace(/\/$/, "");
  const sent = await sendIntroducerInvite({
    to: person.email,
    name: person.legalName || person.name,
    link: `${site}${localizedPath("/introducer/setup-password", LANDING_LOCALE)}?token=${encodeURIComponent(token)}`,
  });
  if (!sent) return { error: "The setup email could not be sent." };
  refreshBoard();
  return { ok: true };
}

export async function uploadScheduleA(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/introducers");
  if (admin.role !== "owner" && admin.role !== "manager") return { error: "Only an admin can upload Schedule A." };
  const id = String(formData.get("linkId") ?? "");
  const file = formData.get("scheduleA");
  if (!UUID.test(id)) return { error: "Choose a Schedule A PDF." };
  const pdf = await pdfFromForm(file);
  if (!pdf || "error" in pdf) return { error: pdf && "error" in pdf ? pdf.error : "Choose a Schedule A PDF." };
  let key: string;
  try {
    key = await saveIntroducerPdf(id, "schedule-a", pdf.bytes);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The file is not a PDF." };
  }
  await db.update(schema.introducerCompanies).set({ scheduleAPdfUrl: key }).where(eq(schema.introducerCompanies.id, id));
  revalidatePath("/admin/introducers");
  refreshBoard();
  return { ok: true };
}

export async function generateMonthlyDrafts(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/introducers");
  if (admin.role !== "owner" && admin.role !== "manager") return { error: "Only an admin can generate invoices." };
  const month = String(formData.get("month") ?? "");
  if (month && !isMonth(month)) return { error: "Choose a month." };
  await generateIntroducerInvoices(month || undefined);
  revalidatePath("/admin/introducers/invoices");
  refreshBoard();
  return { ok: true };
}

export async function markInvoicePaid(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/introducers");
  if (admin.role !== "owner" && admin.role !== "manager") return { error: "Only an admin can mark an invoice paid." };
  const id = String(formData.get("id") ?? "");
  if (!UUID.test(id)) return { error: "Invoice not found." };
  const result = await markIntroducerInvoicePaid(id);
  revalidatePath("/admin/introducers/invoices");
  return "error" in result ? result : { ok: true };
}

export async function resolveDiscrepancy(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/introducers");
  if (admin.role !== "owner" && admin.role !== "manager") return { error: "Only an admin can resolve a discrepancy." };
  const id = String(formData.get("id") ?? "");
  const action = String(formData.get("action") ?? "");
  if (!UUID.test(id) || (action !== "reopen" && action !== "approve")) return { error: "Choose how to resolve this discrepancy." };
  const result = await resolveIntroducerDiscrepancy(id, action);
  revalidatePath("/admin/introducers/invoices");
  return "error" in result ? result : { ok: true };
}
