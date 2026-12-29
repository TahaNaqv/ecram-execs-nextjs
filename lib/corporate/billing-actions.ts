"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { db, schema } from "@/lib/db";
import { dictionaryFromForm } from "@/lib/i18n/get-dictionary";
import { phoneLengthOk } from "@/lib/phone";
import { billingEmailSchema, corporateVatSchema, dutchKvkSchema } from "@/lib/validation/partner-fields";
import { billingFromForm, billingSchema, releaseInvoicesWaitingOnBilling, type BillingField } from "./billing";
import { corporatePortalAccount, corporatePortalSessionRejected } from "./portal-session";

export type ProfileField = BillingField | "phone" | "companyName" | "kvkNumber" | "billingEmail";

export type BillingState =
  | { status: "idle" }
  | { status: "ok"; notice: string }
  | { status: "error"; message: string; fieldErrors: Partial<Record<ProfileField, string>>; values: Record<string, string> }
  | { status: "locked"; message: string };

/** The company admin saves company details. Payment terms are never accepted from this form. */
export async function savePartnerCompanyProfile(_prev: BillingState, formData: FormData): Promise<BillingState> {
  const d = await dictionaryFromForm(formData);
  const t = d.portal.billing;
  if (await corporatePortalSessionRejected()) return { status: "locked", message: d.corporatePartner.sessionExpired };
  const account = await corporatePortalAccount();
  if (!account || account.role !== "company_admin") return { status: "locked", message: d.corporatePartner.sessionExpired };

  const companyName = String(formData.get("companyName") ?? "");
  const kvkNumber = String(formData.get("kvkNumber") ?? "");
  const vatNumber = String(formData.get("vatNumber") ?? "");
  const billingEmail = String(formData.get("billingEmail") ?? "");
  const values = { companyName, kvkNumber, vatNumber, billingEmail };
  const fieldErrors: Partial<Record<ProfileField, string>> = {};

  const name = companyName.trim();
  if (name.length < 2 || name.length > 200) fieldErrors.companyName = t.errors.companyName;
  const kvk = dutchKvkSchema.safeParse(kvkNumber);
  if (!kvk.success) fieldErrors.kvkNumber = t.errors.kvkNumber;
  const vat = corporateVatSchema.safeParse(vatNumber);
  if (!vat.success) fieldErrors.vatNumber = t.errors.vatNumber;
  const emailRaw = billingEmail.trim();
  let billing: string | null = null;
  if (emailRaw) {
    const email = billingEmailSchema.safeParse(emailRaw);
    if (!email.success) fieldErrors.billingEmail = t.errors.billingEmail;
    else billing = email.data;
  }
  if (Object.keys(fieldErrors).length > 0 || !kvk.success || !vat.success) {
    return { status: "error", message: t.fixFields, fieldErrors, values };
  }

  try {
    await db
      .update(schema.corporateContacts)
      .set({
        companyName: name,
        kvkNumber: kvk.data ? kvk.data.toUpperCase() : null,
        vatNumber: vat.data || null,
        billingEmail: billing,
        invoiceEmail: billing,
        updatedAt: new Date(),
      })
      .where(eq(schema.corporateContacts.id, account.accountId));
  } catch (err) {
    console.error("[portal] company profile save failed", err);
    return { status: "error", message: t.failed, fieldErrors: {}, values };
  }
  refresh();
  return { status: "ok", notice: t.savedProfile };
}

/** The partner saves their own billing details on the portal. */
export async function savePartnerBilling(_prev: BillingState, formData: FormData): Promise<BillingState> {
  const d = await dictionaryFromForm(formData);
  const t = d.portal.billing;
  if (await corporatePortalSessionRejected()) return { status: "locked", message: d.corporatePartner.sessionExpired };
  const account = await corporatePortalAccount();
  if (!account || account.role !== "company_admin") return { status: "locked", message: d.corporatePartner.sessionExpired };
  const contact = { id: account.accountId };
  const companyProfile = formData.has("companyName");
  const raw = billingFromForm(formData);
  if (companyProfile) {
    raw.vatNumber = String(formData.get("vatNumber") ?? "");
    raw.invoiceEmail = String(formData.get("billingEmail") ?? formData.get("invoiceEmail") ?? "");
  }
  const phoneCountry = String(formData.get("phoneCountry") ?? "31").replace(/^\+/, "");
  const phone = String(formData.get("phone") ?? "");
  const companyName = String(formData.get("companyName") ?? "");
  const kvkNumber = String(formData.get("kvkNumber") ?? "");
  const billingEmail = String(formData.get("billingEmail") ?? raw.invoiceEmail ?? "");
  const values = {
    ...Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v ?? ""])),
    phoneCountry,
    phone,
    companyName,
    kvkNumber,
    billingEmail,
  };
  if (!phoneLengthOk(phoneCountry, phone)) {
    return { status: "error", message: t.fixFields, fieldErrors: { phone: t.errors.phone }, values };
  }
  const fieldErrors: Partial<Record<ProfileField, string>> = {};
  let companyPatch: { companyName: string; kvkNumber: string | null; vatNumber: string | null; billingEmail: string | null } | null = null;
  if (companyProfile) {
    const name = companyName.trim();
    if (name.length < 2 || name.length > 200) fieldErrors.companyName = t.errors.companyName;
    const kvk = dutchKvkSchema.safeParse(kvkNumber);
    if (!kvk.success) fieldErrors.kvkNumber = t.errors.kvkNumber;
    const vat = corporateVatSchema.safeParse(String(formData.get("vatNumber") ?? ""));
    if (!vat.success) fieldErrors.vatNumber = t.errors.vatNumber;
    const emailRaw = billingEmail.trim();
    if (emailRaw) {
      const email = billingEmailSchema.safeParse(emailRaw);
      if (!email.success) fieldErrors.billingEmail = t.errors.billingEmail;
    }
    if (kvk.success && vat.success && !fieldErrors.companyName && !fieldErrors.billingEmail) {
      companyPatch = {
        companyName: name,
        kvkNumber: kvk.data ? kvk.data.toUpperCase() : null,
        vatNumber: vat.data || null,
        billingEmail: emailRaw ? emailRaw.toLowerCase() : null,
      };
    }
  }
  const parsed = billingSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as BillingField;
      fieldErrors[key] ??= (t.errors as Record<string, string>)[key] ?? t.failed;
    }
  }
  if (!parsed.success || Object.keys(fieldErrors).length > 0 || (companyProfile && !companyPatch)) {
    return { status: "error", message: t.fixFields, fieldErrors, values };
  }
  const vatNumber = companyPatch ? companyPatch.vatNumber : parsed.data.vatNumber;
  const invoiceEmail = companyPatch ? companyPatch.billingEmail : parsed.data.invoiceEmail;
  const ok = await db
    .transaction(async (tx) => {
      const [saved] = await tx
        .update(schema.corporateContacts)
        .set({
          billingStreet: parsed.data.street,
          billingPostcode: parsed.data.postcode.toUpperCase(),
          billingCity: parsed.data.city,
          billingCountry: parsed.data.country,
          vatNumber,
          invoiceEmail,
          billingEmail: invoiceEmail,
          phone: `+${phoneCountry} ${phone.replace(/\D/g, "")}`,
          ...(companyPatch ?? {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.corporateContacts.id, contact.id))
        .returning({ id: schema.corporateContacts.id });
      return Boolean(saved);
    })
    .then(async (saved) => {
      if (!saved) return false;
      await releaseInvoicesWaitingOnBilling(contact.id);
      return true;
    })
    .catch((err) => {
      console.error("[portal] billing save failed", err);
      return false;
    });
  if (!ok) return { status: "error", message: t.failed, fieldErrors: {}, values: {} };
  refresh();
  return { status: "ok", notice: companyProfile ? t.savedProfile : t.saved };
}
