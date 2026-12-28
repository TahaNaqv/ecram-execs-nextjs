"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { refreshClientRouter } from "@/lib/admin/refresh-client";
import { requireArea } from "@/lib/auth/session";
import { saveCorporateAgreement } from "@/lib/corporate/files";
import { sendCorporateSetupLink } from "@/lib/corporate/invite";
import { db, schema } from "@/lib/db";
import { CORPORATE_USER_ROLES, type CorporateUserRole } from "@/lib/db/schema";
import { assertCorporateEmailAvailable, CorporateEmailTakenError, normalizeCorporateEmail } from "@/lib/corporate/email-uniqueness";
import { corporateUserBlocksAdd, corporateUserOnAccount } from "@/lib/partners/email-unique";
import { billingEmailSchema, corporateUserSchema, corporateVatSchema, dutchKvkSchema, fieldIssues, firstIssue, paymentTermsDaysFrom, paymentTermsSchema, pdfBytesIssue, pdfUploadIssue } from "@/lib/validation/partner-fields";

async function audit(contactId: string, adminId: string, field: string, before: string | null, after: string | null) {
  if (before === after) return;
  await db.insert(schema.corporateAudit).values({ contactId, adminId, field, before, after });
}

const uuidOrNull = (value: FormDataEntryValue | null) => {
  const raw = String(value ?? "");
  return /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
};

function saved(contactId: string) {
  void contactId;
  revalidatePath("/admin/corporate");
  revalidatePath("/admin/introducers");
  refreshClientRouter();
}

async function activeManagers(contactId: string) {
  return db
    .select({ id: schema.corporateUsers.id })
    .from(schema.corporateUsers)
    .where(
      and(
        eq(schema.corporateUsers.corporateAccountId, contactId),
        eq(schema.corporateUsers.role, "company_admin"),
        eq(schema.corporateUsers.active, true),
      ),
    );
}

export async function savePartnerOps(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  const [current] = await db.select().from(schema.corporateContacts).where(eq(schema.corporateContacts.id, id)).limit(1);
  if (!current) return { error: "This partner could not be found." };
  const preferredRaw = String(formData.get("preferredContact") ?? "");
  const preferred = preferredRaw === "email" || preferredRaw === "phone" || preferredRaw === "whatsapp" ? preferredRaw : null;
  const termsRaw = String(formData.get("paymentTermsDays") ?? "").trim();
  const terms = formData.has("paymentTermsDays") ? paymentTermsDaysFrom(termsRaw) : null;
  if (formData.has("paymentTermsDays") && terms == null) {
    return { error: "Payment terms must be Immediate, 3 days, or 7 days.", fields: { paymentTermsDays: "Payment terms must be Immediate, 3 days, or 7 days." } };
  }
  if (terms != null && !paymentTermsSchema.safeParse(terms).success) return { error: "Payment terms must be Immediate, 3 days, or 7 days." };
  if (formData.has("preferredContact")) {
    await db.update(schema.corporateContacts).set({ preferredContact: preferred, paymentTermsDays: terms }).where(eq(schema.corporateContacts.id, id));
    await audit(id, admin.id, "preferredContact", current.preferredContact, preferred);
    await audit(id, admin.id, "paymentTermsDays", current.paymentTermsDays == null ? null : String(current.paymentTermsDays), terms == null ? null : String(terms));
    saved(id);
    return;
  }
  const next = {
    preferences: String(formData.get("preferences") ?? "").trim() || null,
    accountManagerId: uuidOrNull(formData.get("accountManagerId")),
    introducerId: uuidOrNull(formData.get("introducerId")),
    kvkNumber: String(formData.get("kvkNumber") ?? "").trim() || null,
    billingStreet: String(formData.get("billingStreet") ?? "").trim() || null,
    billingPostcode: String(formData.get("billingPostcode") ?? "").trim() || null,
    billingCity: String(formData.get("billingCity") ?? "").trim() || null,
    vatNumber: String(formData.get("vatNumber") ?? "").trim() || null,
    billingEmail: String(formData.get("billingEmail") ?? "").trim().toLowerCase() || null,
    invoiceEmail: String(formData.get("billingEmail") ?? "").trim().toLowerCase() || null,
  };
  const billing = billingEmailSchema.safeParse(next.billingEmail ?? "");
  if (!billing.success) return { error: "Enter a valid billing email.", fields: { billingEmail: "Enter a valid billing email." } };
  next.billingEmail = billing.data;
  next.invoiceEmail = billing.data;
  const kvk = dutchKvkSchema.safeParse(next.kvkNumber ?? "");
  if (!kvk.success) return { error: "Enter a KvK number of 8 digits, or a foreign registration number.", fields: { kvkNumber: "Enter a KvK number of 8 digits, or a foreign registration number." } };
  next.kvkNumber = kvk.data || null;
  const vat = corporateVatSchema.safeParse(next.vatNumber ?? "");
  if (!vat.success) return { error: vat.error.issues[0]?.message ?? "Enter a valid VAT number.", fields: { vatNumber: vat.error.issues[0]?.message ?? "Enter a valid VAT number." } };
  next.vatNumber = vat.data || null;
  await db.update(schema.corporateContacts).set(next).where(eq(schema.corporateContacts.id, id));
  for (const [field, value] of Object.entries(next)) {
    const previous = current[field as keyof typeof current];
    await audit(id, admin.id, field, previous == null ? null : String(previous), value == null ? null : String(value));
  }
  saved(id);
}

export async function addBooker(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const contactId = String(formData.get("contactId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!contactId || name.length < 2) return;
  await db.insert(schema.corporateBookers).values({
    contactId,
    name,
    email: String(formData.get("email") ?? "").trim() || null,
    phone: String(formData.get("phone") ?? "").trim() || null,
    position: String(formData.get("position") ?? "").trim() || null,
  });
  await audit(contactId, admin.id, "booker", null, name);
  saved(contactId);
}

export async function updateBooker(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id) || name.length < 2) return;
  const [current] = await db.select().from(schema.corporateBookers).where(eq(schema.corporateBookers.id, id)).limit(1);
  if (!current) return;
  await db
    .update(schema.corporateBookers)
    .set({
      name,
      email: String(formData.get("email") ?? "").trim() || null,
      phone: String(formData.get("phone") ?? "").trim() || null,
      position: String(formData.get("position") ?? "").trim() || null,
    })
    .where(eq(schema.corporateBookers.id, id));
  await audit(current.contactId, admin.id, "booker", current.name, name);
  saved(current.contactId);
}

export async function deleteBooker(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  const [current] = await db.delete(schema.corporateBookers).where(eq(schema.corporateBookers.id, id)).returning();
  if (current) {
    await audit(current.contactId, admin.id, "booker", current.name, null);
    saved(current.contactId);
  }
}

export async function restorePartner(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  const [partner] = await db.select({ email: schema.corporateContacts.email }).from(schema.corporateContacts).where(eq(schema.corporateContacts.id, id)).limit(1);
  if (!partner) return;
  try {
    await assertCorporateEmailAvailable(partner.email, { corporateAccountId: id, corporateContactId: id });
  } catch (error) {
    if (error instanceof CorporateEmailTakenError) return { error: error.message };
    throw error;
  }
  await db.update(schema.corporateContacts).set({ archivedAt: null }).where(eq(schema.corporateContacts.id, id));
  await audit(id, admin.id, "archived", "archived", null);
  saved(id);
}

export async function archivePartner(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  if (formData.get("confirm") !== "archive") return;
  await db.update(schema.corporateContacts).set({ archivedAt: new Date() }).where(eq(schema.corporateContacts.id, id));
  await audit(id, admin.id, "archived", null, "archived");
  saved(id);
}

const roleOf = (value: FormDataEntryValue | null): CorporateUserRole =>
  CORPORATE_USER_ROLES.includes(value as CorporateUserRole) ? (value as CorporateUserRole) : "authorised_booker";

export async function addAuthorisedUser(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const contactId = String(formData.get("contactId") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return { error: "This partner could not be found." };
  const parsed = corporateUserSchema.safeParse({
    fullName: String(formData.get("name") ?? ""),
    email: String(formData.get("email") ?? ""),
    phone: String(formData.get("phone") ?? ""),
    role: "authorised_booker",
  });
  if (!parsed.success) return { error: firstIssue(parsed.error), fields: fieldIssues(parsed.error) };
  if (!parsed.data.phone) return { error: "Enter the phone number.", fields: { phone: "Enter the phone number." } };
  const email = normalizeCorporateEmail(parsed.data.email);
  try {
    await assertCorporateEmailAvailable(email);
  } catch (error) {
    if (error instanceof CorporateEmailTakenError) return { error: error.message, fields: { email: error.message } };
    throw error;
  }
  const existing = await corporateUserOnAccount(contactId, email);
  if (corporateUserBlocksAdd(existing)) {
    const alreadyAdded = existing?.status === "invited"
      ? "This email is already an invited user on this corporate account."
      : "This email is already an active user on this corporate account.";
    return { error: alreadyAdded, fields: { email: alreadyAdded } };
  }
  if (existing?.status === "suspended") {
    const suspended = "This email is already a suspended user on this corporate account.";
    return { error: suspended, fields: { email: suspended } };
  }
  let user: { id: string } | undefined;
  if (existing) {
    // A removed row still occupies the account email. Restore it and send a fresh setup link.
    await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.userId, existing.id));
    [user] = await db
      .update(schema.corporateUsers)
      .set({
        name: parsed.data.fullName,
        email,
        phone: parsed.data.phone,
        position: String(formData.get("position") ?? "").trim() || null,
        role: "authorised_booker",
        status: "invited",
        active: true,
        passwordHash: null,
        passwordSetAt: null,
        inviteToken: null,
        inviteTokenExpiresAt: null,
        inviteSentAt: null,
        failedLogins: 0,
        lockedUntil: null,
      })
      .where(eq(schema.corporateUsers.id, existing.id))
      .returning({ id: schema.corporateUsers.id });
  } else {
    try {
      [user] = await db
        .insert(schema.corporateUsers)
        .values({
          corporateAccountId: contactId,
          name: parsed.data.fullName,
          email,
          phone: parsed.data.phone,
          position: String(formData.get("position") ?? "").trim() || null,
          role: "authorised_booker",
          status: "invited",
          active: true,
        })
        .returning({ id: schema.corporateUsers.id });
    } catch (error) {
      const top = error as { code?: string; message?: string; cause?: { code?: string; message?: string; constraint_name?: string } };
      const detail = `${top.cause?.constraint_name ?? ""} ${top.cause?.message ?? ""} ${top.message ?? ""}`.toLowerCase();
      if (top.code === "23505" || top.cause?.code === "23505" || detail.includes("corporate_users_account_email_key") || detail.includes("corporate_users_email_live_key") || detail.includes("duplicate key")) {
        const alreadyAdded = "This email is already registered as an Authorised User on a corporate account.";
        return { error: alreadyAdded, fields: { email: alreadyAdded } };
      }
      throw error;
    }
  }
  await audit(contactId, admin.id, "authorisedUser", null, parsed.data.email);
  const invite = user ? await sendCorporateSetupLink(user.id) : { error: "The user was saved, but the setup link could not be sent." };
  saved(contactId);
  if ("error" in invite) return invite;
  return { ok: true };
}

export async function sendAuthorisedUserSetup(formData: FormData) {
  await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  const [user] = await db.select({ contactId: schema.corporateUsers.corporateAccountId }).from(schema.corporateUsers).where(eq(schema.corporateUsers.id, id)).limit(1);
  if (!user) return;
  const sent = await sendCorporateSetupLink(id);
  saved(user.contactId);
  return sent;
}

export async function setAuthorisedUserActive(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  const active = formData.get("active") === "1";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  const [current] = await db.select().from(schema.corporateUsers).where(eq(schema.corporateUsers.id, id)).limit(1);
  if (!current) return { error: "This authorised user could not be found." };
  if (current.status === "removed") return { error: "This authorised user could not be found." };
  if (!active && current.role === "company_admin") {
    const admins = await activeManagers(current.corporateAccountId);
    if (admins.length <= 1) return { error: "Keep at least one active Main Account Manager on this company." };
  }
  const status = active ? (current.passwordHash ? "active" : "invited") : "suspended";
  const [user] = await db
    .update(schema.corporateUsers)
    .set({ active, status })
    .where(eq(schema.corporateUsers.id, id))
    .returning();
  if (!user) return { error: "This authorised user could not be found." };
  if (!active) await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.userId, id));
  await audit(user.corporateAccountId, admin.id, "authorisedUser", user.email, status);
  saved(user.corporateAccountId);
  return { ok: true };
}

export async function updateAuthorisedUser(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "This authorised user could not be found." };
  const [current] = await db.select().from(schema.corporateUsers).where(eq(schema.corporateUsers.id, id)).limit(1);
  if (!current) return { error: "This authorised user could not be found." };
  const parsed = corporateUserSchema.safeParse({
    fullName: String(formData.get("name") ?? ""),
    email: String(formData.get("email") ?? ""),
    phone: String(formData.get("phone") ?? ""),
    role: roleOf(formData.get("role")),
  });
  if (!parsed.success) return { error: firstIssue(parsed.error), fields: fieldIssues(parsed.error) };
  const nextEmail = normalizeCorporateEmail(parsed.data.email);
  try {
    await assertCorporateEmailAvailable(nextEmail, {
      corporateUserId: id,
      ...(current.role === "company_admin" ? { corporateAccountId: current.corporateAccountId, corporateContactId: current.corporateAccountId } : {}),
    });
  } catch (error) {
    if (error instanceof CorporateEmailTakenError) return { error: error.message, fields: { email: error.message } };
    throw error;
  }
  const clash = await corporateUserOnAccount(current.corporateAccountId, nextEmail, id);
  if (clash) {
    const alreadyAdded = clash.status === "invited"
      ? "This email is already an invited user on this corporate account."
      : clash.status === "suspended"
        ? "This email is already a suspended user on this corporate account."
        : clash.status === "removed"
          ? "This email belongs to a removed user on this corporate account."
          : "This email is already an active user on this corporate account.";
    return { error: alreadyAdded, fields: { email: alreadyAdded } };
  }
  if (current.role === "company_admin" && parsed.data.role !== "company_admin" && current.active && current.status !== "suspended") {
    const admins = await activeManagers(current.corporateAccountId);
    if (admins.length <= 1) return { error: "Keep at least one active Main Account Manager on this company." };
  }
  const emailChanged = current.email.toLowerCase() !== nextEmail;
  await db
    .update(schema.corporateUsers)
    .set({
      name: parsed.data.fullName,
      email: nextEmail,
      phone: parsed.data.phone,
      role: parsed.data.role,
      ...(emailChanged ? { inviteToken: null, inviteTokenExpiresAt: null, inviteSentAt: null } : {}),
    })
    .where(eq(schema.corporateUsers.id, id));
  if (emailChanged && current.role === "company_admin") {
    await db
      .update(schema.corporateContacts)
      .set({ email: nextEmail, emailDomain: nextEmail.split("@")[1] || "corporate", updatedAt: new Date() })
      .where(and(eq(schema.corporateContacts.id, current.corporateAccountId), sql`lower(${schema.corporateContacts.email}) = ${current.email.toLowerCase()}`));
  }
  await audit(current.corporateAccountId, admin.id, "authorisedUser", current.email, parsed.data.email);
  saved(current.corporateAccountId);
  return { ok: true };
}

export async function removeAuthorisedUser(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "This authorised user could not be found." };
  const [current] = await db.select().from(schema.corporateUsers).where(eq(schema.corporateUsers.id, id)).limit(1);
  if (!current) return { error: "This authorised user could not be found." };
  if (current.role === "company_admin" && current.active && current.status !== "suspended") {
    const admins = await activeManagers(current.corporateAccountId);
    if (admins.length <= 1) return { error: "Keep at least one active Main Account Manager on this company." };
  }
  await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.userId, id));
  await db
    .update(schema.corporateUsers)
    .set({
      status: "removed",
      active: false,
      passwordHash: null,
      passwordSetAt: null,
      inviteToken: null,
      inviteTokenExpiresAt: null,
      inviteSentAt: null,
    })
    .where(eq(schema.corporateUsers.id, id));
  await db
    .update(schema.corporateContacts)
    .set({ passwordHash: null, passwordSetAt: null, updatedAt: new Date() })
    .where(and(eq(schema.corporateContacts.id, current.corporateAccountId), sql`lower(${schema.corporateContacts.email}) = ${current.email.toLowerCase()}`));
  await audit(current.corporateAccountId, admin.id, "authorisedUser", current.email, null);
  saved(current.corporateAccountId);
  return { ok: true };
}

export async function setAuthorisedUserRole(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  const role = roleOf(formData.get("role"));
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "This authorised user could not be found." };
  const [current] = await db.select().from(schema.corporateUsers).where(eq(schema.corporateUsers.id, id)).limit(1);
  if (!current) return { error: "This authorised user could not be found." };
  if (current.role === "company_admin" && role !== "company_admin" && current.active) {
    const admins = await activeManagers(current.corporateAccountId);
    if (admins.length <= 1) return { error: "Keep at least one active Main Account Manager on this company." };
  }
  await db.update(schema.corporateUsers).set({ role }).where(eq(schema.corporateUsers.id, id));
  await audit(current.corporateAccountId, admin.id, "authorisedUserRole", current.role, role);
  saved(current.corporateAccountId);
  return { ok: true };
}

export async function uploadCorporateAgreement(formData: FormData) {
  const admin = await requireArea("/admin/corporate");
  const id = String(formData.get("id") ?? "");
  const file = formData.get("agreementPdf");
  if (!/^[0-9a-f-]{36}$/i.test(id) || !(file instanceof File) || file.size === 0) return { error: "Choose a PDF file." };
  const uploadIssue = pdfUploadIssue(file);
  if (uploadIssue) return { error: uploadIssue };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bytesIssue = pdfBytesIssue(bytes);
  if (bytesIssue) return { error: bytesIssue };
  try {
    const key = await saveCorporateAgreement(id, bytes);
    await db.update(schema.corporateContacts).set({ agreementPdfUrl: key }).where(eq(schema.corporateContacts.id, id));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The file is not a PDF." };
  }
  await audit(id, admin.id, "agreementPdfUrl", null, "uploaded");
  saved(id);
  return { ok: true };
}

/** Emails the main account manager a password setup link, creating that login from the primary contact when needed. */
export async function sendPartnerSetupLink(formData: FormData) {
  await requireArea("/admin/corporate");
  const contactId = String(formData.get("contactId") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return { error: "This partner could not be found." };
  const [contact] = await db
    .select({
      id: schema.corporateContacts.id,
      name: schema.corporateContacts.name,
      email: schema.corporateContacts.email,
      phone: schema.corporateContacts.phone,
    })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  if (!contact) return { error: "This partner could not be found." };
  const email = contact.email.trim().toLowerCase();
  if (!email) return { error: "Add an email address before sending the setup link." };

  const [existing] = await db
    .select({
      id: schema.corporateUsers.id,
      corporateAccountId: schema.corporateUsers.corporateAccountId,
      status: schema.corporateUsers.status,
      passwordHash: schema.corporateUsers.passwordHash,
    })
    .from(schema.corporateUsers)
    .where(and(eq(schema.corporateUsers.corporateAccountId, contactId), sql`lower(${schema.corporateUsers.email}) = ${email}`))
    .limit(1);

  let managerId = existing?.id;
  if (existing) {
    await db
      .update(schema.corporateUsers)
      .set({
        name: contact.name,
        phone: contact.phone,
        role: "company_admin",
        ...(existing.status === "removed"
          ? { active: true, status: existing.passwordHash ? "active" as const : "invited" as const, inviteSentAt: null }
          : {}),
      })
      .where(and(eq(schema.corporateUsers.id, existing.id), eq(schema.corporateUsers.corporateAccountId, contactId)));
  } else {
    const [created] = await db
      .insert(schema.corporateUsers)
      .values({
        corporateAccountId: contactId,
        name: contact.name,
        email,
        phone: contact.phone,
        role: "company_admin",
        status: "invited",
        active: true,
      })
      .returning({ id: schema.corporateUsers.id });
    if (!created) return { error: "The Main Account Manager could not be created." };
    managerId = created.id;
  }

  const sent = await sendCorporateSetupLink(managerId!);
  saved(contactId);
  return sent;
}
