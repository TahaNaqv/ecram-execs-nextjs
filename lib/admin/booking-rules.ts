import "server-only";
import { eq } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { db, schema } from "@/lib/db";
import { DEFAULT_LEGAL } from "@/lib/legal/defaults";
import { livePublished } from "@/lib/legal/documents";
import { MIN_PICKUP_LEAD_MINUTES } from "@/lib/time/amsterdam";

export type BookingRules = {
  minNoticeHours: number;
  waitingMinutes: number;
  cancellationHours: number;
};

const DEFAULTS: BookingRules = { minNoticeHours: 2, waitingMinutes: 15, cancellationHours: 24 };

/** Cache tag cleared when Settings saves booking rules (desk/actions.ts). */
export const BOOKING_RULES_TAG = "booking-rules";

/**
 * Lead-time / waiting / cancellation rules from app_settings.
 * Cached so public pages (home hero, book flow) can prerender without blocking on a DB read.
 */
export async function bookingRules(): Promise<BookingRules> {
  "use cache";
  cacheTag(BOOKING_RULES_TAG);
  try {
    const [row] = await db.select({ value: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, "booking_rules")).limit(1);
    const value = row?.value;
    if (!value || typeof value !== "object") {
      cacheLife("minutes");
      return DEFAULTS;
    }
    const raw = value as Partial<BookingRules>;
    cacheLife("hours");
    return {
      minNoticeHours: numberOr(raw.minNoticeHours, DEFAULTS.minNoticeHours),
      waitingMinutes: numberOr(raw.waitingMinutes, DEFAULTS.waitingMinutes),
      cancellationHours: numberOr(raw.cancellationHours, DEFAULTS.cancellationHours),
    };
  } catch (error) {
    console.error("[booking-rules] could not be read; using defaults", error);
    cacheLife("minutes");
    return DEFAULTS;
  }
}

/** Minutes of notice for calendars and Zod, from the hours setting (never below the 2-hour booking floor). */
export function leadMinutesFrom(rules: BookingRules): number {
  return Math.max(MIN_PICKUP_LEAD_MINUTES, Math.max(0, rules.minNoticeHours) * 60);
}

function numberOr(value: unknown, fallback: number) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** The Terms & Conditions in force now (the newest published version), whose version each new booking records. */
export async function currentTerms(): Promise<{ version: string; body: string }> {
  const live = await livePublished("terms");
  return live ? { version: live.version, body: live.body } : { version: DEFAULT_LEGAL.terms.version, body: DEFAULT_LEGAL.terms.body };
}
