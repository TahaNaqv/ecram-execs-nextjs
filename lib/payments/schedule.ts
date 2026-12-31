import type { Price } from "@/lib/pricing/rates";
import { SERVICE_FEE_CENTS, SERVICE_FEE_VAT_RATE, centsOf } from "@/lib/pricing/rates";
import { balanceDayRule, isLegacySplit, upfrontRule } from "./full-payment";

export { CONSENT_VERSION, LEGACY_SPLIT_CONSENT, isLegacySplit } from "./full-payment";

/**
 * When a booking is paid, and whether it is approved by itself.
 * Lead time is the ride's calendar day minus the day the booking is made.
 *
 * | plan | the ride is…                         | confirmation                         | once confirmed   |
 * | A    | 180 days or more away                | automatic, as soon as it is booked   | the full amount  |
 * | B    | 31 to 179 days away                  | a person confirms it first           | the full amount  |
 * | C    | 30 days or less, including under 6   | a person confirms it first           | the full amount  |
 *
 * Since 30 Dec 2026 (the client) every booking is paid in full once it is confirmed, however far ahead the ride is; the
 * plan only says how it is confirmed. Nothing is taken when the booking is submitted. Plan A confirms itself, then the
 * amount is due. Plans B and C wait for a person.
 *
 * Before that (15 Nov 2026) plans A and B paid the €12.50 service fee on confirmation and the rest by the same card 30
 * days before the ride. Only a booking whose customer agreed to that keeps it (`isLegacySplit`, lib/payments/full-payment.ts):
 * the functions below take `legacy` for such a booking and otherwise follow the new rule.
 *
 * A company on a payment window (3 or 7 days) is invoiced instead: the booking fee and the rest of the fare, each with
 * its own due date (lib/moneybird/terms.ts).
 *
 * The plan is fixed when the booking is made (stored on it). All dates are Amsterdam calendar days, "YYYY-MM-DD"; pure, no clock.
 */
export type PaymentPlan = "A" | "B" | "C";
export const BALANCE_DAYS_BEFORE = 30;
export const AUTO_APPROVE_DAYS = 180;
/** Kept for callers that still speak in months. Plan A is `AUTO_APPROVE_DAYS`, not this many calendar months. */
export const AUTO_APPROVE_MONTHS = 6;
/** Under this many days the booking waits for a person, and the full amount is charged only after they confirm. */
export const SHORT_NOTICE_DAYS = 6;
/** The customer is told this many days before the balance is charged. */
export const NOTICE_DAYS_BEFORE_CHARGE = 5;

const day = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  return iso(day(date) + days * 86_400_000);
}

/** The same day so many months on, or the month's last day when it has no such day (31 Aug + 6 months = 28/29 Feb). */
export function addMonths(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + months;
  const d = Number(date.slice(8, 10));
  const year = y + Math.floor(m / 12);
  const month = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return iso(Date.UTC(year, month, Math.min(d, last)));
}

export function daysBetween(from: string, to: string): number {
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/** The ride's calendar day from a stored pick-up ("2027-06-16T05:00" or "2027-06-16 05:00:00"). */
export const rideDay = (pickupAt: string) => pickupAt.slice(0, 10);

/** The plan for a booking made `today` for a ride at `pickupAt`; null without a date (a bespoke programme is quoted by hand). */
export function planFor(pickupAt: string | null | undefined, today: string): PaymentPlan | null {
  if (!pickupAt) return null;
  const ahead = daysBetween(today, rideDay(pickupAt));
  if (ahead <= BALANCE_DAYS_BEFORE) return "C";
  if (ahead >= AUTO_APPROVE_DAYS) return "A";
  return "B";
}

/** Less than 6 days out: still plan C, and nothing is taken until a person confirms the booking. */
export function isShortNotice(pickupAt: string | null | undefined, today: string): boolean {
  if (!pickupAt) return false;
  return daysBetween(today, rideDay(pickupAt)) < SHORT_NOTICE_DAYS;
}

/** Calendar days from the day the request was created to the pickup day. Not "today", so the notice does not change as the ride approaches. */
export function leadDays(pickupAt: string | null | undefined, createdOn: string): number | null {
  if (!pickupAt || !/^\d{4}-\d{2}-\d{2}$/.test(createdOn)) return null;
  return daysBetween(createdOn, rideDay(pickupAt));
}

export type LeadNotice = "short" | "month" | "mid" | "long";

/** Which admin notice applies. `createdOn` is the request's creation day, not the day the page is opened. */
export function leadNotice(pickupAt: string | null | undefined, createdOn: string): LeadNotice | null {
  const ahead = leadDays(pickupAt, createdOn);
  if (ahead == null) return null;
  if (ahead < SHORT_NOTICE_DAYS) return "short";
  if (ahead <= BALANCE_DAYS_BEFORE) return "month";
  if (ahead < AUTO_APPROVE_DAYS) return "mid";
  return "long";
}

export type CheckoutSettlement = {
  totalCents: number;
  /** What leaves the customer's account on the day they book. Zero while the booking waits for a person. */
  dueTodayCents: number;
  /** full: the whole amount, due today because the booking confirms itself. pending: nothing until a person confirms. fee: no longer given (before 30 Dec 2026 the service fee came first). */
  dueTodayKind: "fee" | "pending" | "full";
  remainingCents: number;
  /** Always null since 30 Dec 2026 (the rest is the full amount, due on confirmation). */
  remainingOn: string | null;
};

/**
 * What the receipt shows at booking. Plan A confirms itself, so the full amount is due today. Plans B and C take nothing
 * today: the full amount is due once a person confirms the booking.
 */
export function checkoutSettlement(
  pickupAt: string | null | undefined,
  today: string,
  totalCents: number,
  price: Pick<Price, "fee" | "feeVat" | "onRequest"> | null | undefined,
): CheckoutSettlement | null {
  const schedule = launchSchedule(pickupAt, today, totalCents, price);
  if (!schedule.plan || totalCents <= 0) return null;
  const remainingOn = schedule.scheduledBalanceDate ? schedule.scheduledBalanceDate.toISOString().slice(0, 10) : null;
  if (schedule.plan === "A") {
    return { totalCents, dueTodayCents: schedule.upfrontCents, dueTodayKind: "full", remainingCents: schedule.scheduledBalanceCents, remainingOn };
  }
  return { totalCents, dueTodayCents: 0, dueTodayKind: "pending", remainingCents: totalCents, remainingOn: null };
}

/** The service fee itself, in cents. Always €12.50 (1250), never the fee plus its 21% VAT. */
export function serviceFeeCents(price: Pick<Price, "fee"> | null | undefined): number {
  return centsOf(price?.fee) ?? SERVICE_FEE_CENTS;
}

/** The service fee with its VAT, for an invoice line that is stored tax-inclusive. Not the amount taken at booking. */
export function feeWithVatCents(price: Pick<Price, "fee" | "feeVat"> | null | undefined): number {
  const fee = serviceFeeCents(price);
  const vat = centsOf(price?.feeVat) ?? Math.round(fee * SERVICE_FEE_VAT_RATE);
  return fee + vat;
}

/**
 * What is paid once the booking is confirmed: everything. Nothing is taken before that. `legacy` (a booking that agreed
 * to the earlier way, `isLegacySplit`): plans A and B pay the service fee first.
 */
export function upfrontCents(plan: PaymentPlan, totalCents: number, price: Pick<Price, "fee" | "feeVat"> | null | undefined, legacy = false): number {
  return upfrontRule(plan, totalCents, serviceFeeCents(price), legacy);
}

/** A booking invoice window. Null means the retail booking pays at booking. 14 and 30 remain readable on older bookings. */
export function invoiceTerms(days: number | string | null | undefined): 3 | 7 | 14 | 30 | null {
  const value = typeof days === "string" && days.trim() !== "" ? Number(days) : days;
  if (value === 0 || value == null || value === "") return null;
  return value === 3 || value === 7 || value === 14 || value === 30 ? value : null;
}

/** Corporate partners invoice on 3 or 7 days. A missing, 0, or Immediate window defaults to 3. */
export function corporateInvoiceTerms(days: number | string | null | undefined): 3 | 7 {
  const value = typeof days === "string" && days.trim() !== "" ? Number(days) : days;
  return value === 7 ? 7 : 3;
}

/** Credit windows stay on the monthly invoice. Pay-at-booking (null) pays by card, including the service fee. */
export function creditTerms(days: number | string | null | undefined) {
  const value = invoiceTerms(days);
  return typeof value === "number" && value > 0;
}

export type LaunchSchedule = {
  plan: PaymentPlan | null;
  /** 180 days or more ahead: confirmed as soon as it is booked. */
  autoConfirmed: boolean;
  /** Under 180 days: a person confirms it before any charge. */
  requiresManualApproval: boolean;
  /** Charged once confirmed: the whole amount. */
  upfrontCents: number;
  /** Always zero since 30 Dec 2026: there is no later charge. */
  scheduledBalanceCents: number;
  /** Always null since 30 Dec 2026. */
  scheduledBalanceDate: Date | null;
};

/** Lead time from the ride's Amsterdam day. No date: a hand-quoted programme, with nothing to charge yet. */
export function launchSchedule(
  pickupAt: string | null | undefined,
  today: string,
  totalCents: number,
  price: Pick<Price, "fee" | "feeVat" | "onRequest"> | null | undefined,
): LaunchSchedule {
  const plan = price?.onRequest ? null : planFor(pickupAt, today);
  if (!plan) {
    return { plan: null, autoConfirmed: false, requiresManualApproval: true, upfrontCents: 0, scheduledBalanceCents: 0, scheduledBalanceDate: null };
  }
  const upfront = upfrontCents(plan, totalCents, price);
  const due = balanceDueOn(plan, pickupAt);
  return {
    plan,
    autoConfirmed: confirmsAutomatically(plan),
    requiresManualApproval: requiresManualConfirmation(plan),
    upfrontCents: upfront,
    scheduledBalanceCents: Math.max(0, totalCents - upfront),
    scheduledBalanceDate: due ? new Date(`${due}T12:00:00Z`) : null,
  };
}

/**
 * The day the rest is charged to the saved card. Null since 30 Dec 2026: the booking is paid in full on confirmation.
 * `legacy` (a booking that agreed to the earlier way): 30 days before the ride, for plans A and B.
 */
export function balanceDueOn(plan: PaymentPlan | null, pickupAt: string | null | undefined, legacy = false): string | null {
  return balanceDayRule(plan, pickupAt, legacy);
}

/** The same for a booking's own row: its plan, its ride, and whether its customer agreed to the earlier way. */
export function bookingBalanceDueOn(r: { paymentPlan?: PaymentPlan | null; pickupAt?: string | null; consentVersion?: string | null; consentedAt?: Date | string | null }): string | null {
  return balanceDayRule(r.paymentPlan ?? null, r.pickupAt, isLegacySplit(r));
}

/** 180 days or more ahead: the booking confirms itself. Anything nearer waits for the team. */
export function confirmsAutomatically(plan: PaymentPlan | null | undefined): boolean {
  return plan === "A";
}

/** Under 180 days (plans B and C): no charge until a person confirms the booking. */
export function requiresManualConfirmation(plan: PaymentPlan | null | undefined): boolean {
  return plan === "B" || plan === "C";
}

/** A charge is allowed only after confirmation. The server checks this again; the page's total is not enough. */
export function chargeAllowed(plan: PaymentPlan | null | undefined, status: string | null | undefined): boolean {
  if (status === "cancelled") return false;
  if (plan != null && !confirmsAutomatically(plan) && !requiresManualConfirmation(plan)) return false;
  return status === "confirmed" || status === "completed";
}

/** The day the customer is told the charge is coming (only a booking on the earlier way has one). */
export function noticeOn(plan: PaymentPlan | null, pickupAt: string | null | undefined, legacy = false): string | null {
  const due = balanceDueOn(plan, pickupAt, legacy);
  return due ? addDays(due, -NOTICE_DAYS_BEFORE_CHARGE) : null;
}

/** "YYYY-MM-DD" for now in Amsterdam. */
export function amsterdamDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
