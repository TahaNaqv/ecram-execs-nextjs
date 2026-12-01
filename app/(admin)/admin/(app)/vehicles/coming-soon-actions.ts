"use server";

import { sql } from "drizzle-orm";
import { refresh, revalidatePath, updateTag } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { cleanComingSoon, COMING_SOON_KEY, FLEET_CACHE_TAG, MAX_EXPECTED_LENGTH } from "@/lib/fleet/catalog";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { LOCALES } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { FLEET, UPCOMING } from "@/lib/fleet/vehicles";

/**
 * Which models the booking form shows as "coming soon" instead of bookable (the client, 27 Nov 2026: the VLE 300 until
 * Q2 2027). Each model has a "soon:<key>" tick and an "expected:<key>" text. Upcoming announcements (E-Class Electric)
 * stay announced-only: they are never bookable from this form. The website and the concierge follow at once.
 */
export async function saveComingSoon(formData: FormData): Promise<{ ok: true } | { error: string }> {
  const admin = await requireArea("/admin/vehicles");
  const t = (await adminDictionary()).admin.vehicles;
  const chosen: Record<string, string> = {};

  for (const vehicle of FLEET) {
    if (formData.get(`soon:${vehicle.key}`) !== "on") continue;
    const expected = String(formData.get(`expected:${vehicle.key}`) ?? "").trim();
    if (!expected) return { error: interpolate(t.soonNeedsDate, { car: vehicle.name }) };
    if (expected.length > MAX_EXPECTED_LENGTH) return { error: interpolate(t.soonTooLong, { max: MAX_EXPECTED_LENGTH }) };
    chosen[vehicle.key] = expected;
  }
  if (Object.keys(chosen).length === FLEET.length) return { error: t.soonAllOff };

  // Announced models always stay on the fleet page with an expected window (never bookable until moved into FLEET).
  for (const vehicle of UPCOMING) {
    const expected = String(formData.get(`expected:${vehicle.key}`) ?? "").trim() || vehicle.expected;
    if (!expected) return { error: interpolate(t.soonNeedsDate, { car: vehicle.name }) };
    if (expected.length > MAX_EXPECTED_LENGTH) return { error: interpolate(t.soonTooLong, { max: MAX_EXPECTED_LENGTH }) };
    chosen[vehicle.key] = expected;
  }

  const value = cleanComingSoon(chosen);
  await db
    .insert(schema.appSettings)
    .values({ key: COMING_SOON_KEY, value, updatedBy: admin.id })
    .onConflictDoUpdate({ target: schema.appSettings.key, set: { value, updatedBy: admin.id, updatedAt: sql`now()` } });
  // Expired at once: the next visitor to the booking form and the fleet page sees the change
  updateTag(FLEET_CACHE_TAG);
  for (const locale of LOCALES) {
    revalidatePath(localizedPath("/fleet", locale));
    revalidatePath(localizedPath("/book", locale));
    revalidatePath(localizedPath("/corporate-partner/account/new-booking", locale));
    revalidatePath(`/${locale}`);
  }
  revalidatePath("/admin/vehicles");
  revalidatePath("/admin");
  refresh();
  return { ok: true };
}
