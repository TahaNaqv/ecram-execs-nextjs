/**
 * What is charged once a booking is confirmed (the client, 30 Dec 2026): the full amount, however far ahead the ride is.
 * The earlier way (15 Nov 2026: the €12.50 service fee first, the rest charged to the same card 30 days before the ride)
 * stays only for a booking whose customer agreed to exactly that: its consent carries the earlier version.
 * Kept free of imports so the rule can be tested on its own.
 */

/** The terms tick of 15 Nov 2026: "…the rest of the price is charged to the same card 30 days before the ride". */
export const LEGACY_SPLIT_CONSENT = "2026-11-15";
/** The terms tick from 30 Dec 2026: the full amount once the booking is confirmed. */
export const CONSENT_VERSION = "2026-12-30";
export const LEGACY_BALANCE_DAYS_BEFORE = 30;

type Plan = "A" | "B" | "C" | null | undefined;

/** A booking that agreed to the fee first and the rest by card 30 days before the ride. Nothing made since does. */
export function isLegacySplit(r: { paymentPlan?: Plan | string; consentVersion?: string | null; consentedAt?: Date | string | null }): boolean {
  return (r.paymentPlan === "A" || r.paymentPlan === "B") && r.consentVersion === LEGACY_SPLIT_CONSENT && r.consentedAt != null;
}

/** What is paid once the booking is confirmed: everything. On the earlier way, plans A and B paid the service fee first. */
export function upfrontRule(plan: Plan, totalCents: number, feeCents: number, legacy = false): number {
  if (legacy && (plan === "A" || plan === "B")) return Math.min(totalCents, feeCents);
  return totalCents;
}

/** The day the rest is charged to the saved card: only on the earlier way, 30 days before the ride. Otherwise there is no later charge. */
export function balanceDayRule(plan: Plan, pickupAt: string | null | undefined, legacy = false): string | null {
  if (!legacy || !plan || plan === "C" || !pickupAt) return null;
  const day = pickupAt.slice(0, 10);
  const ms = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) - LEGACY_BALANCE_DAYS_BEFORE * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}
