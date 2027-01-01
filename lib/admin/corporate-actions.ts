"use server";

import { db, schema } from "@/lib/db";
import { corporateContacts, quoteRequests, requestEvents } from "@/lib/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { sendCorporateSetupLink } from "@/lib/corporate/invite";
import { corporateUsers } from "@/lib/db/schema";
import { sendAccountDeleted } from "@/lib/email";
import { vehicleByKey } from "@/lib/fleet/vehicles";
import { splitDialPhone } from "@/lib/phone";
import { assertCorporateEmailAvailable, CorporateEmailTakenError, normalizeCorporateEmail } from "@/lib/corporate/email-uniqueness";
import { billingEmailSchema, corporateVatSchema, E164, kvkLiveError, parsePaymentTerms, PAYMENT_TERMS_MESSAGE, toE164 } from "@/lib/validation/partner-fields";

const phoneError = "Enter the phone in international format, starting with + and the country code.";

function nationalPhone(phone: string): { code: string; national: string } | null {
  const compact = toE164(phone);
  if (!compact || !E164.test(compact)) return null;
  const split = splitDialPhone(compact);
  if (!split.local) return null;
  return { code: split.dialCode.replace(/^\+/, ""), national: split.local };
}

export async function addCorporatePartner(formData: FormData) {
  await requireArea("/admin/corporate");

  const companyName = (formData.get("companyName") as string)?.trim();
  const kvkNumber = (formData.get("kvk") as string)?.trim() || null;
  const name = (formData.get("bookerName") as string)?.trim();
  const email = (formData.get("email") as string)?.trim()?.toLowerCase();
  const position = (formData.get("bookerRole") as string)?.trim() || "Corporate Booker";
  const rawPhone = (formData.get("phone") as string)?.trim() || "";
  const parsedPhone = nationalPhone(rawPhone);

  if (!companyName || !name || !email) {
    console.error("❌ Add corporate partner failed: Missing required fields");
    return { ok: false, error: "Company name, booker name, and email are required." };
  }
  if (!parsedPhone) return { ok: false, error: phoneError };

  const phone = `+${parsedPhone.code} ${parsedPhone.national}`;
  const billingStreet = (formData.get("billingStreet") as string)?.trim() ?? "";
  const billingPostcode = (formData.get("billingPostcode") as string)?.trim() ?? "";
  const billingCity = (formData.get("billingCity") as string)?.trim() ?? "";
  const billingCountry = ((formData.get("billingCountry") as string)?.trim() || "NL").toUpperCase();
  const vatRaw = (formData.get("vatNumber") as string)?.trim() ?? "";
  const invoiceEmail = ((formData.get("billingEmail") as string)?.trim() || (formData.get("invoiceEmail") as string)?.trim() || "").toLowerCase();
  const termsRaw = String(formData.get("paymentTermsDays") ?? "").trim();
  // A new company starts on 3 days when the form sends nothing. A value that is sent must be one of the three.
  const parsedTerms = termsRaw === "" ? ({ ok: true, days: 3 } as const) : parsePaymentTerms(termsRaw);
  if (!parsedTerms.ok) return { ok: false, error: PAYMENT_TERMS_MESSAGE };
  const paymentTermsDays = parsedTerms.days;
  if (billingStreet.length < 2 || billingPostcode.length < 2 || !billingCity) {
    return { ok: false, error: "Street, postcode and city are required for billing." };
  }
  if (!/^[A-Z]{2}$/.test(billingCountry)) return { ok: false, error: "Country must be a two-letter code, such as NL." };
  const kvkIssue = kvkNumber ? kvkLiveError(kvkNumber, billingCountry) : "";
  if (kvkIssue) return { ok: false, error: kvkIssue, fields: { kvk: kvkIssue } };
  const kvk = { data: kvkNumber ?? "" };
  const vat = corporateVatSchema.safeParse(vatRaw);
  if (!vat.success) return { ok: false, error: vat.error.issues[0]?.message ?? "Enter a valid VAT number, or leave it empty.", fields: { vatNumber: vat.error.issues[0]?.message ?? "Enter a valid VAT number, or leave it empty." } };
  const billing = billingEmailSchema.safeParse(invoiceEmail);
  if (!billing.success) return { ok: false, error: "Enter a valid billing email." };
  const vatNumber = vat.data || null;
  const emailDomain = email.split("@")[1] || "corporate.nl";
  try {
    await assertCorporateEmailAvailable(email);
  } catch (error) {
    if (error instanceof CorporateEmailTakenError) return { ok: false, error: error.message, fields: { email: error.message } };
    throw error;
  }

  try {
    const now = new Date();
    const [inserted] = await db
      .insert(corporateContacts)
      .values({
        companyName,
        kvkNumber: kvk.data || null,
        name,
        email,
        emailDomain,
        position,
        phone,
        billingStreet,
        billingPostcode: billingPostcode.toUpperCase(),
        billingCity,
        billingCountry,
        vatNumber,
        invoiceEmail: billing.data,
        billingEmail: billing.data,
        paymentTermsDays,
        // The authorised user chooses the password from the setup link. The team never sets it.
        verifiedAt: now,
        lockedUntil: null,
        failedLogins: 0,
        source: "admin",
      })
      .returning();

    const [user] = await db
      .insert(corporateUsers)
      .values({
        corporateAccountId: inserted.id,
        name,
        email,
        phone: toE164(phone),
        position,
        role: "company_admin",
        status: "invited",
      })
      .returning({ id: corporateUsers.id });
    const invite = user ? await sendCorporateSetupLink(user.id) : { error: "The account was created, but the setup link could not be sent." };

    console.log(`Successfully registered corporate partner: ${companyName} (${inserted.id})`);
    revalidatePath("/admin/corporate");
    revalidatePath("/admin");
    if ("error" in invite) return { ok: true, id: inserted.id, warning: invite.error };
    return { ok: true, id: inserted.id };
  } catch (error) {
    const top = error as { code?: string; detail?: string; constraint_name?: string; message?: string; cause?: { code?: string; detail?: string; constraint_name?: string; message?: string } };
    const cause = top.cause;
    const code = cause?.code ?? top.code;
    const detail = `${cause?.detail ?? ""} ${cause?.constraint_name ?? ""} ${cause?.message ?? ""} ${top.detail ?? ""} ${top.message ?? ""}`.toLowerCase();
    console.error("❌ Error registering corporate partner:", code ?? top.message);
    if (code === "23505" || detail.includes("unique") || detail.includes("already exists")) {
      if (detail.includes("email")) {
        const taken = "This email is already registered as a Corporate Account manager.";
        return { ok: false, error: taken, fields: { email: taken } };
      }
      if (detail.includes("kvk")) return { ok: false, error: "This KvK number is already registered." };
      return { ok: false, error: "This account or email is already registered." };
    }
    return { ok: false, error: "Failed to register partner in database." };
  }
}

export async function deleteCorporatePartner(id: string) {
  await requireArea("/admin/corporate");

  if (!id) return { ok: false, error: "Missing partner ID" };

  try {
    // 1. Fetch partner details before deletion for auditing/logging
    const [partner] = await db
      .select()
      .from(corporateContacts)
      .where(eq(corporateContacts.id, id))
      .limit(1);

    if (partner?.email) {
      console.log(`🗑️ Deleting corporate partner account for: ${partner.companyName} (${partner.email})`);
      try {
        await sendAccountDeleted({
          email: partner.email,
          name: partner.name,
          locale: partner.locale,
          companyName: partner.companyName,
        });
      } catch (err) {
        console.error("[corporate] account deletion email failed", err);
      }
    }

    // Unlink this account's bookings and mark them, so a later signup with the same email cannot claim them.
    // The rows stay for the team; only the login and its claim on them go.
    await db.transaction(async (tx) => {
      const owned = await tx.select({ id: quoteRequests.id }).from(quoteRequests).where(eq(quoteRequests.corporateContactId, id));
      if (owned.length > 0) {
        await tx.insert(requestEvents).values(owned.map((row) => ({ requestId: row.id, event: "partner_erased" })));
        await tx.update(quoteRequests).set({ corporateContactId: null }).where(eq(quoteRequests.corporateContactId, id));
      }
      await tx.delete(corporateContacts).where(eq(corporateContacts.id, id));
    });
    console.log(`🗑️ Successfully removed corporate partner: ${id}`);
    
    revalidatePath("/admin/corporate");
    return { ok: true };
  } catch (error) {
    console.error("❌ Error deleting corporate partner:", error);
    return { ok: false, error: "Failed to delete partner." };
  }
}

export async function updateCorporateBilling(formData: FormData) {
  await requireArea("/admin/corporate");

  const id = formData.get("id") as string;
  const kvkNumber = (formData.get("kvk") as string)?.trim();
  const [billingCountry] = id
    ? await db.select({ country: corporateContacts.billingCountry }).from(corporateContacts).where(eq(corporateContacts.id, id)).limit(1)
    : [];
  const kvkIssue = kvkNumber ? kvkLiveError(kvkNumber, billingCountry?.country || "NL") : "";
  if (kvkIssue) return { ok: false, error: kvkIssue };
  const kvk = { data: kvkNumber ?? "" };
  const companyName = (formData.get("companyName") as string)?.trim();

  if (!id) return { ok: false, error: "Missing ID" };

  try {
    await db
      .update(corporateContacts)
      .set({
        kvkNumber: kvk.data || null,
        companyName: companyName || undefined,
        updatedAt: new Date(),
      })
      .where(eq(corporateContacts.id, id));

    revalidatePath(`/admin/corporate/${id}/billing`);
    revalidatePath(`/admin/corporate/${id}/bookings`);
    revalidatePath("/admin/corporate");
    return { ok: true };
  } catch (error) {
    console.error("❌ Error updating corporate billing:", error);
    return { ok: false, error: "Failed to update billing details." };
  }
}

export async function updateCorporatePartner(formData: FormData) {
  await requireArea("/admin/corporate");

  const id = formData.get("id") as string;
  const companyName = (formData.get("companyName") as string)?.trim();
  const kvkNumber = (formData.get("kvk") as string)?.trim() || null;
  const name = (formData.get("bookerName") as string)?.trim();
  const position = (formData.get("bookerRole") as string)?.trim();
  const email = (formData.get("email") as string)?.trim()?.toLowerCase();
  const rawPhone = (formData.get("phone") as string)?.trim() || "";
  const parsedPhone = nationalPhone(rawPhone);
  const status = (formData.get("status") as string)?.trim();
  const preferredRaw = String(formData.get("preferredContact") ?? "");
  const preferredContact = preferredRaw === "email" || preferredRaw === "phone" || preferredRaw === "whatsapp" ? preferredRaw : null;
  const termsRaw = String(formData.get("paymentTermsDays") ?? "").trim();
  // The field missing: the account keeps what it has. Sent but empty or garbled: refused, never read as 3 days.
  const parsedTerms = formData.has("paymentTermsDays") ? parsePaymentTerms(termsRaw) : null;
  if (parsedTerms && !parsedTerms.ok) return { ok: false, error: PAYMENT_TERMS_MESSAGE };
  const paymentTermsDays = parsedTerms?.ok ? parsedTerms.days : undefined;
  const vehicleRaw = String(formData.get("preferredVehicle") ?? "");
  const preferredVehicle = vehicleByKey(vehicleRaw) ? vehicleRaw : null;
  const introducerRaw = String(formData.get("introducerId") ?? "");
  const introducerId = /^[0-9a-f-]{36}$/i.test(introducerRaw) ? introducerRaw : null;
  const billingRaw = String(formData.get("billingEmail") ?? "").trim().toLowerCase();
  const billing = formData.has("billingEmail") ? billingEmailSchema.safeParse(billingRaw) : null;
  if (formData.has("billingEmail") && (!billing || !billing.success)) {
    return { ok: false, error: "Enter a valid billing email.", fields: { billingEmail: "Enter a valid billing email." } };
  }

  if (!id || !companyName || !name) {
    return { ok: false, error: "Missing required fields" };
  }
  if (!parsedPhone) return { ok: false, error: phoneError };
  const phone = `+${parsedPhone.code} ${parsedPhone.national}`;

  const [current] = await db
    .select({ email: corporateContacts.email, country: corporateContacts.billingCountry })
    .from(corporateContacts)
    .where(eq(corporateContacts.id, id))
    .limit(1);
  if (!current) return { ok: false, error: "This partner could not be found." };
  const kvkIssue = kvkNumber ? kvkLiveError(kvkNumber, current.country || "NL") : "";
  if (kvkIssue) return { ok: false, error: kvkIssue, fields: { kvk: kvkIssue } };
  const kvk = { data: kvkNumber ?? "" };
  const nextEmail = email ? normalizeCorporateEmail(email) : normalizeCorporateEmail(current.email);
  const emailChanged = nextEmail !== normalizeCorporateEmail(current.email);
  if (emailChanged) {
    try {
      await assertCorporateEmailAvailable(nextEmail, { corporateAccountId: id, corporateContactId: id });
    } catch (error) {
      if (error instanceof CorporateEmailTakenError) return { ok: false, error: error.message, fields: { email: error.message } };
      throw error;
    }
  }

  try {
    const suspending = status === "Suspended";
    const unsuspending = status === "Active";
    await db
      .update(corporateContacts)
      .set({
        companyName,
        kvkNumber: kvk.data || null,
        name,
        position: position || undefined,
        ...(emailChanged ? { email: nextEmail, emailDomain: nextEmail.split("@")[1] || undefined } : {}),
        phone,
        ...(formData.has("preferredContact") ? { preferredContact } : {}),
        ...(parsedTerms?.ok ? { paymentTermsDays } : {}),
        ...(formData.has("preferredVehicle") ? { preferredVehicle } : {}),
        ...(formData.has("introducerId") ? { introducerId } : {}),
        ...(billing?.success ? { billingEmail: billing.data, invoiceEmail: billing.data } : {}),
        ...(suspending ? { suspendedAt: new Date(), lockedUntil: null } : {}),
        ...(unsuspending ? { suspendedAt: null, lockedUntil: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(corporateContacts.id, id));
    if (suspending) {
      const users = await db.select({ id: corporateUsers.id }).from(corporateUsers).where(eq(corporateUsers.corporateAccountId, id));
      if (users.length > 0) {
        await db.delete(schema.corporateUserSessions).where(inArray(schema.corporateUserSessions.userId, users.map((user) => user.id)));
      }
      await db.delete(schema.corporateAccess).where(eq(schema.corporateAccess.contactId, id));
    }

    if (emailChanged) {
      await db
        .update(corporateUsers)
        .set({
          email: nextEmail,
          inviteToken: null,
          inviteTokenExpiresAt: null,
          inviteSentAt: null,
          updatedAt: new Date(),
        })
        .where(and(eq(corporateUsers.corporateAccountId, id), sql`lower(${corporateUsers.email}) = ${normalizeCorporateEmail(current.email)}`));
    }

    revalidatePath(`/admin/corporate/${id}`);
    revalidatePath(`/admin/corporate/${id}/edit`);
    revalidatePath("/admin/corporate");
    return { ok: true };
  } catch (error: unknown) {
    console.error("❌ Error updating corporate partner:", error);

    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
    const message = error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "";
    if (code === "23505" || message.includes("unique constraint")) {
      if (message.toLowerCase().includes("email")) {
        const taken = "This email is already registered as a Corporate Account manager.";
        return { ok: false, error: taken, fields: { email: taken } };
      }
      return { ok: false, error: "This email or KvK is already registered to another partner." };
    }

    return { ok: false, error: "Failed to update partner." };
  }
}