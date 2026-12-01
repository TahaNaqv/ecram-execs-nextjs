import { wallMinutes } from "@/lib/fleet/schedule";
import { interpolate } from "@/lib/i18n/interpolate";

/** Shape stored under app_settings key `booking_rules`. */
export type BookingRules = {
  minNoticeHours: number;
  /**
   * Fewest whole hours a booking is billed for (hourly selector floor and transfer floor).
   * When omitted in older stored rows, {@link minHoursFrom} falls back to notice hours, then 2.
   */
  minHours: number;
  waitingMinutes: number;
  cancellationHours: number;
};

export const DEFAULT_BOOKING_RULES: BookingRules = { minNoticeHours: 2, minHours: 2, waitingMinutes: 15, cancellationHours: 24 };

/** Minutes of notice for calendars and Zod, from the hours setting (0 is allowed). */
export function leadMinutesFrom(rules: BookingRules): number {
  return Math.max(0, rules.minNoticeHours) * 60;
}

/** Whole hours of notice for copy and interpolation. */
export function noticeHoursFrom(rules: BookingRules): number {
  return Math.max(0, rules.minNoticeHours);
}

/**
 * Minimum billed booking hours from Settings.
 * Prefer an explicit `minHours`; otherwise reuse notice hours when ≥ 1 (so Admin “Minimum notice”
 * of 2 yields 2 h quotes until a separate minimum is saved); else the rate-card default of 2.
 */
export function minHoursFrom(rules: BookingRules): number {
  const explicit = Number(rules.minHours);
  // Ceil so a fractional setting never silently drops a nearly-full hour off the floor.
  if (Number.isFinite(explicit) && explicit >= 1) return Math.min(24, Math.ceil(explicit));
  const notice = Number(rules.minNoticeHours);
  if (Number.isFinite(notice) && notice >= 1) return Math.min(24, Math.ceil(notice));
  return DEFAULT_BOOKING_RULES.minHours;
}

/** Included waiting at pickup, in minutes. */
export function waitingMinutesFrom(rules: BookingRules): number {
  return Math.max(0, rules.waitingMinutes);
}

/** Free-cancellation window before pickup, in hours. */
export function cancellationHoursFrom(rules: BookingRules): number {
  return Math.max(0, rules.cancellationHours);
}

/**
 * Stop-wait minutes that are charged after the included pickup waiting allowance.
 * The chauffeur still waits the full time; only the billable surplus remains.
 */
export function billableWaitMinutes(stopWaitTotal: number, includedWaitingMinutes: number): number {
  const waits = Number.isFinite(stopWaitTotal) ? Math.max(0, stopWaitTotal) : 0;
  const included = Number.isFinite(includedWaitingMinutes) ? Math.max(0, includedWaitingMinutes) : 0;
  return Math.max(0, waits - included);
}

/**
 * True when cancelling at `nowWallClock` is still inside the free window
 * (`pickup - now >= cancellationHours`).
 */
export function isFreeCancellation(pickupAt: string, nowWallClock: string, cancellationHours: number): boolean {
  const at = wallMinutes(pickupAt);
  const now = wallMinutes(nowWallClock);
  if (at === null || now === null) return false;
  const windowMinutes = Math.max(0, cancellationHours) * 60;
  return at - now >= windowMinutes;
}

/** User-facing “too soon” copy from Settings → minimum notice. */
export function leadTooSoonMessage(
  rules: BookingRules,
  copy: { quoteTooSoon: string; quoteTooSoonOne: string },
): string {
  const hours = noticeHoursFrom(rules);
  if (hours === 1) return copy.quoteTooSoonOne;
  return interpolate(copy.quoteTooSoon, { hours });
}
