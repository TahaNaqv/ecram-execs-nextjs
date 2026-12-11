"use server";

import { sql } from "drizzle-orm";
import { refresh, revalidatePath, updateTag } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { cleanComingSoon, COMING_SOON_KEY, FLEET_CACHE_TAG, MAX_EXPECTED_LENGTH, type ComingSoon } from "@/lib/fleet/catalog";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { LOCALES } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { FLEET, UPCOMING } from "@/lib/fleet/vehicles";

/**
 * Which models the booking form shows as "coming soon" instead of bookable (the client, 27 Nov 2026: the VLE 300 until
 * Q2 2027). Each model has a "soon:<key>" flag and an "expected:<key>" text — fleet cars and announced upcoming models
 * use the same toggle. The website and the concierge follow at once.
 */
export async function saveComingSoon(formData: FormData): Promise<{ ok: true; soon: ComingSoon } | { error: string }> {
  const admin = await requireArea("/admin/vehicles");
  const t = (await adminDictionary()).admin.vehicles;
  const chosen: Record<string, string> = {};

  for (const vehicle of [...FLEET, ...UPCOMING]) {
    if (formData.get(`soon:${vehicle.key}`) !== "on") continue;
    const expected = String(formData.get(`expected:${vehicle.key}`) ?? "").trim();
    if (!expected) return { error: interpolate(t.soonNeedsDate, { car: vehicle.name }) };
    if (expected.length > MAX_EXPECTED_LENGTH) return { error: interpolate(t.soonTooLong, { max: MAX_EXPECTED_LENGTH }) };
    chosen[vehicle.key] = expected;
  }
  // At least one printed fleet model must stay bookable.
  if (FLEET.every((vehicle) => vehicle.key in chosen)) return { error: t.soonAllOff };

  const value = cleanComingSoon(chosen);
  await db
    .insert(schema.appSettings)
    .values({ key: COMING_SOON_KEY, value, updatedBy: admin.id })
    .onConflictDoUpdate({ target: schema.appSettings.key, set: { value, updatedBy: admin.id, updatedAt: sql`now()` } });
  // Expired at once: the next visitor to the booking form and the fleet page sees the change
  updateTag(FLEET_CACHE_TAG);
  revalidatePath("/[locale]/admin", "layout");
  revalidatePath("/[locale]/fleet", "page");
  revalidatePath("/[locale]/book", "page");
  revalidatePath("/[locale]/corporate-partner/account/new-booking", "page");
  revalidatePath("/[locale]", "page");
  for (const locale of LOCALES) {
    revalidatePath(localizedPath("/fleet", locale), "page");
    revalidatePath(`/${locale}/fleet`, "page");
    revalidatePath(localizedPath("/book", locale), "page");
    revalidatePath(localizedPath("/corporate-partner/account/new-booking", locale), "page");
    revalidatePath(`/${locale}`);
  }
  revalidatePath("/admin/vehicles");
  revalidatePath("/admin");
  revalidatePath("/api/vehicles/rates");
  revalidatePath("/api/vehicles/unavailable");
  refresh();
  return { ok: true, soon: value };
}
