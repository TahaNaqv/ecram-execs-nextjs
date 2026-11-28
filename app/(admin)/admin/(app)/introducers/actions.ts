"use server";

import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { refresh, revalidatePath } from "next/cache";
import { fillTemplate } from "@/lib/admin/template-tags";
import { TEMPLATE_DEFAULTS, templateOverride } from "@/lib/admin/templates";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { formatCurrency } from "@/lib/pricing/rates";
import { commissionFor, isMonth, monthLabel, shiftMonth } from "@/lib/admin/introducers";
import { amsterdamToday } from "@/lib/drivers/time";

const BOOKKEEPER = "bookkeeper@ecramexecs.com";

function refreshBoard() {
  revalidatePath("/admin/introducers");
  refresh();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^[+\d\s()-]+$/;

type SaveResult = { ok: true } | { error: string };

/**
 * Adds an introducer (no id) or updates one (id), then links the ticked corporate partners to them.
 * Partners unticked in the dialog are unlinked (if still linked here); a ticked partner
 * that belonged to another introducer moves here. Archived partners are never touched.
 */
export async function saveIntroducer(formData: FormData): Promise<SaveResult> {
  await requireArea("/admin/introducers");
  const id = String(formData.get("id") ?? "").trim();
  if (id && !UUID.test(id)) return { error: "This introducer could not be found. Reload the page and try again." };

  const name = String(formData.get("name") ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2) return { error: "Enter the introducer's full name." };
  if (name.length > 120) return { error: "The name can be at most 120 characters." };

  const company = String(formData.get("company") ?? "").trim().replace(/\s+/g, " ");
  if (company.length > 120) return { error: "The company name can be at most 120 characters." };

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  // New introducers need an email (commission requests go to it); one added earlier without it can still be edited
  if (!email && !id) return { error: "Enter an email address." };
  if (email && (email.length > 254 || !EMAIL.test(email))) return { error: "Enter a valid email address, like name@company.com." };

  const phone = String(formData.get("phone") ?? "").trim().replace(/\s+/g, " ");
  if (phone) {
    const digits = phone.replace(/\D/g, "").length;
    if (!PHONE.test(phone)) return { error: "The phone number may only contain digits, spaces and + - ( )." };
    if (digits < 6 || digits > 15) return { error: "The phone number must have between 6 and 15 digits." };
  }

  // The commission follows the tenure schedule from this date (lib/admin/commission.ts)
  const startDate = String(formData.get("startDate") ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T00:00:00Z`))) return { error: "Enter the introducer's start date." };
  if (startDate < "2000-01-01" || startDate > "2100-12-31") return { error: "Enter a start date between 2000 and 2100." };

  const notes = String(formData.get("notes") ?? "").trim();
  if (notes.length > 500) return { error: "Notes can be at most 500 characters." };

  const active = formData.get("active") === "on";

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

  const [duplicate] = email
    ? await db
        .select({ id: schema.introducers.id })
        .from(schema.introducers)
        .where(id ? and(sql`lower(${schema.introducers.email}) = ${email}`, ne(schema.introducers.id, id)) : sql`lower(${schema.introducers.email}) = ${email}`)
        .limit(1)
    : [];
  if (duplicate) return { error: "Another introducer already uses this email address." };

  const values = {
    name,
    company: company || null,
    email: email || null,
    phone: phone || null,
    startDate,
    notes: notes || null,
    active,
  };

  const done = await db.transaction(async (tx) => {
    let introducerId = id;
    if (id) {
      const updated = await tx.update(schema.introducers).set(values).where(eq(schema.introducers.id, id)).returning({ id: schema.introducers.id });
      if (updated.length === 0) return false;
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
    return true;
  });
  if (!done) return { error: "This introducer no longer exists. Reload the page." };

  revalidatePath("/admin/corporate");
  refreshBoard();
  return { ok: true };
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
