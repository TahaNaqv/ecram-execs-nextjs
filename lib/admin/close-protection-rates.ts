import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import {
  CLOSE_PROTECTION_SETTINGS_KEY,
  normalizeCloseProtectionRateOverrides,
  type CloseProtectionRateOverrides,
} from "@/lib/pricing/close-protection";

/**
 * Live close-protection package overrides from `app_settings`, or `{}` when defaults apply.
 * Uncached so updates saved in `/admin/desk` immediately apply on quotes, booking flow, and APIs.
 */
export async function closeProtectionRateOverrides(): Promise<CloseProtectionRateOverrides> {
  try {
    const [row] = await db
      .select({ value: schema.appSettings.value })
      .from(schema.appSettings)
      .where(eq(schema.appSettings.key, CLOSE_PROTECTION_SETTINGS_KEY))
      .limit(1);
    return normalizeCloseProtectionRateOverrides(row?.value);
  } catch (err) {
    console.error("[close-protection] settings read failed, using defaults", err);
    return {};
  }
}
