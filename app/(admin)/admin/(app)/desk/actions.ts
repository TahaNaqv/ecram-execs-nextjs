"use server";

import { refresh, revalidatePath, revalidateTag, updateTag } from "next/cache";
import { BOOKING_SETTINGS_TAG } from "@/lib/admin/booking-rules";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import {
  CLOSE_PROTECTION_SETTINGS_KEY,
  CLOSE_PROTECTION_SETTINGS_TAG,
  type CloseProtectionPricedKey,
  type CloseProtectionRateOverrides,
} from "@/lib/pricing/close-protection";

export type SettingsResult = { ok: true } | { error: string };

/** A whole number within [min, max], or null. */
function wholeNumber(raw: FormDataEntryValue | null, min: number, max: number): number | null {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

export async function saveBookingRules(formData: FormData): Promise<SettingsResult> {
  const admin = await requireArea("/admin/desk");
  const minNoticeHours = wholeNumber(formData.get("minNoticeHours"), 0, 72);
  if (minNoticeHours === null) return { error: "Minimum notice must be a whole number of hours from 0 to 72." };
  const minHours = wholeNumber(formData.get("minHours"), 1, 24);
  if (minHours === null) return { error: "Minimum booking hours must be a whole number from 1 to 24." };
  const waitingMinutes = wholeNumber(formData.get("waitingMinutes"), 0, 120);
  if (waitingMinutes === null) return { error: "Included waiting time must be a whole number of minutes from 0 to 120." };
  const cancellationHours = wholeNumber(formData.get("cancellationHours"), 0, 168);
  if (cancellationHours === null) return { error: "Cancellation window must be a whole number of hours from 0 to 168." };

  const value = { minNoticeHours, minHours, waitingMinutes, cancellationHours };
  const now = new Date();
  await db
    .insert(schema.appSettings)
    .values({ key: "booking_rules", value, updatedBy: admin.id, updatedAt: now })
    .onConflictDoUpdate({ target: schema.appSettings.key, set: { value, updatedBy: admin.id, updatedAt: now } });
  // Immediate for this admin action; SWR for public caches; paths so landing/book refresh without a restart.
  updateTag(BOOKING_SETTINGS_TAG);
  revalidateTag(BOOKING_SETTINGS_TAG, "max");
  revalidatePath("/");
  revalidatePath("/[locale]", "layout");
  revalidatePath("/[locale]/book", "page");
  refresh();
  return { ok: true };
}

/** Parse a strictly positive euro figure (up to 2 decimals) into integer cents, or null when invalid. */
function euroCents(raw: FormDataEntryValue | null, maxEuros = 100000): number | null {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const euros = Number(text);
  if (!Number.isFinite(euros) || euros <= 0 || euros > maxEuros) return null;
  const cents = Math.round(euros * 100);
  return cents > 0 ? cents : null;
}

const CP_PRICED_FIELDS: { key: CloseProtectionPricedKey; label: string }[] = [
  { key: "cp_8h_1officer", label: "One Close Protection Officer (8 Hours)" },
  { key: "cp_12h_1officer", label: "One Close Protection Officer (12 Hours)" },
  { key: "cp_advance_risk", label: "Two Close Protection Officers (8 Hours)" },
  { key: "cp_risk_assessment_addon", label: "Security Advance Planning & Risk Assessment" },
];

export async function saveCloseProtectionRates(formData: FormData): Promise<SettingsResult> {
  const admin = await requireArea("/admin/desk");
  const value: CloseProtectionRateOverrides = {};
  for (const field of CP_PRICED_FIELDS) {
    const cents = euroCents(formData.get(field.key));
    if (cents === null) {
      return { error: `${field.label} must be greater than €0.00 (up to €100,000.00).` };
    }
    value[field.key] = cents;
  }

  const now = new Date();
  await db
    .insert(schema.appSettings)
    .values({ key: CLOSE_PROTECTION_SETTINGS_KEY, value, updatedBy: admin.id, updatedAt: now })
    .onConflictDoUpdate({ target: schema.appSettings.key, set: { value, updatedBy: admin.id, updatedAt: now } });

  updateTag(CLOSE_PROTECTION_SETTINGS_TAG);
  revalidateTag(CLOSE_PROTECTION_SETTINGS_TAG, "max");
  revalidatePath("/admin/desk");
  revalidatePath("/[locale]/book", "page");
  revalidatePath("/[locale]/corporate-partner/account/new-booking", "page");
  refresh();
  return { ok: true };
}
