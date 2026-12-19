"use server";

import { refresh } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { publishFleetRevalidation } from "@/lib/admin/vehicle-rates";
import { type ComingSoon } from "@/lib/fleet/catalog";
import { saveComingSoonSetting } from "@/lib/fleet/coming-soon-save";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { MAX_EXPECTED_LENGTH } from "@/lib/fleet/coming-soon";

/**
 * Which vehicles the booking form shows as "coming soon" instead of bookable.
 * Every registered passenger vehicle can be marked coming soon.
 * The quarter is optional, and every vehicle may be coming soon at once. The flag is stored on the vehicles row.
 */
export async function saveComingSoon(formData: FormData): Promise<{ ok: true; soon: ComingSoon } | { error: string }> {
  const admin = await requireArea("/admin/vehicles");
  const t = (await adminDictionary()).admin.vehicles;

  const entries: [string, string][] = [];
  for (const [name, value] of formData.entries()) {
    if (typeof value === "string") entries.push([name, value]);
  }
  const saved = await saveComingSoonSetting(entries, admin.id);
  if (!saved.ok) {
    return { error: interpolate(t.soonTooLong, { max: MAX_EXPECTED_LENGTH }) || saved.key };
  }

  publishFleetRevalidation(true);
  refresh();
  return { ok: true, soon: saved.soon };
}
