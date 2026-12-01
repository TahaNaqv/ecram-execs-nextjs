import "server-only";
import { eq } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { db, schema } from "@/lib/db";
import { DEFAULT_LEGAL } from "@/lib/legal/defaults";
import { livePublished } from "@/lib/legal/documents";
import {
  DEFAULT_BOOKING_RULES,
  type BookingRules,
  billableWaitMinutes,
  cancellationHoursFrom,
  isFreeCancellation,
  leadMinutesFrom,
  leadTooSoonMessage,
  minHoursFrom,
  noticeHoursFrom,
  waitingMinutesFrom,
} from "@/lib/booking/rules";

export type { BookingRules };
export {
  DEFAULT_BOOKING_RULES,
  billableWaitMinutes,
  cancellationHoursFrom,
  isFreeCancellation,
  leadMinutesFrom,
  leadTooSoonMessage,
  minHoursFrom,
  noticeHoursFrom,
  waitingMinutesFrom,
};

/**
 * Cache tag cleared when Settings saves booking rules.
 * Prefer this name (`booking-settings`) for new call sites; `booking-rules` stays as an alias for older tags.
 */
export const BOOKING_SETTINGS_TAG = "booking-settings";
/** @deprecated Prefer {@link BOOKING_SETTINGS_TAG}. */
export const BOOKING_RULES_TAG = BOOKING_SETTINGS_TAG;

const DEFAULTS = DEFAULT_BOOKING_RULES;

/**
 * Lead-time / waiting / cancellation rules from app_settings.
 * Cached so public pages (home hero, book flow) can prerender without blocking on a DB read.
 */
export async function bookingRules(): Promise<BookingRules> {
  "use cache";
  cacheTag(BOOKING_SETTINGS_TAG);
  try {
    const [row] = await db.select({ value: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, "booking_rules")).limit(1);
    const value = row?.value;
    if (!value || typeof value !== "object") {
      cacheLife("minutes");
      return DEFAULTS;
    }
    const raw = value as Partial<BookingRules>;
    cacheLife("hours");
    const minNoticeHours = numberOr(raw.minNoticeHours, DEFAULTS.minNoticeHours);
    // Older rows may omit minHours: derive from notice so Admin “Minimum notice” of 2 drives 2 h quotes.
    const minHours =
      raw.minHours !== undefined && raw.minHours !== null
        ? numberOr(raw.minHours, DEFAULTS.minHours)
        : minNoticeHours >= 1
          ? minNoticeHours
          : DEFAULTS.minHours;
    return {
      minNoticeHours,
      minHours,
      waitingMinutes: numberOr(raw.waitingMinutes, DEFAULTS.waitingMinutes),
      cancellationHours: numberOr(raw.cancellationHours, DEFAULTS.cancellationHours),
    };
  } catch (error) {
    console.error("[booking-rules] could not be read; using defaults", error);
    cacheLife("minutes");
    return DEFAULTS;
  }
}

/** Alias for {@link bookingRules} — Admin Settings is the single source of truth. */
export const getBookingSettings = bookingRules;

function numberOr(value: unknown, fallback: number) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** The Terms & Conditions in force now (the newest published version), whose version each new booking records. */
export async function currentTerms(): Promise<{ version: string; body: string }> {
  const live = await livePublished("terms");
  return live ? { version: live.version, body: live.body } : { version: DEFAULT_LEGAL.terms.version, body: DEFAULT_LEGAL.terms.body };
}
