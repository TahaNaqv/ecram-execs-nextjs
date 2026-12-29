import { expect, test } from "@playwright/test";
import { addDays, addMonths, balanceDueOn, chargeAllowed, checkoutSettlement, confirmsAutomatically, feeWithVatCents, isShortNotice, noticeOn, planFor, requiresManualConfirmation, upfrontCents } from "../../lib/payments/schedule";

/**
 * Launch payment rules (lib/payments/schedule.ts), at their edges. Pure: no page, no database.
 * A: 180 days or more ahead (confirmed on its own, then the service fee, rest 30 days before).
 * B: 31 to 179 days (a person confirms first, then the fee, rest 30 days before).
 * C: 30 days or less, including under 6 days (a person confirms first, then the full amount).
 * Nothing is collected before the booking is confirmed.
 */
test.describe("payment plan", () => {
  test("30 days or less is C, 31 days is B, and under 6 days is still C", () => {
    expect(planFor("2027-01-15T10:00", "2026-12-16")).toBe("C"); // 30 days
    expect(planFor("2027-01-16T10:00", "2026-12-16")).toBe("B"); // 31 days
    expect(planFor("2026-12-16T23:00", "2026-12-16")).toBe("C"); // today
    expect(planFor(`${addDays("2026-12-16", 5)}T10:00`, "2026-12-16")).toBe("C");
    expect(isShortNotice(`${addDays("2026-12-16", 5)}T10:00`, "2026-12-16")).toBe(true);
    expect(isShortNotice(`${addDays("2026-12-16", 6)}T10:00`, "2026-12-16")).toBe(false);
  });

  test("180 days ahead is A, a day less is B", () => {
    expect(planFor(`${addDays("2026-11-15", 180)}T08:00`, "2026-11-15")).toBe("A");
    expect(planFor(`${addDays("2026-11-15", 179)}T08:00`, "2026-11-15")).toBe("B");
  });

  test("60 to 179 days is reviewed by hand, then the fee, with the rest 30 days before", () => {
    expect(planFor(`${addMonths("2026-11-15", 2)}T10:00`, "2026-11-15")).toBe("B");
    expect(planFor(`${addDays("2026-11-15", 60)}T10:00`, "2026-11-15")).toBe("B");
    expect(planFor(`${addDays("2026-11-15", 59)}T10:00`, "2026-11-15")).toBe("B");
    expect(planFor(`${addDays("2026-11-15", 179)}T10:00`, "2026-11-15")).toBe("B");
  });

  test("only a ride six months ahead confirms itself, and nothing is charged before confirmation", () => {
    expect(confirmsAutomatically("A")).toBe(true);
    expect(confirmsAutomatically("B")).toBe(false);
    expect(confirmsAutomatically("C")).toBe(false);
    expect(requiresManualConfirmation("A")).toBe(false);
    expect(requiresManualConfirmation("B")).toBe(true);
    expect(requiresManualConfirmation("C")).toBe(true);
    expect(chargeAllowed("A", "new")).toBe(false);
    expect(chargeAllowed("A", "confirmed")).toBe(true);
    expect(chargeAllowed("B", "new")).toBe(false);
    expect(chargeAllowed("B", "quoted")).toBe(false);
    expect(chargeAllowed("B", "confirmed")).toBe(true);
    expect(chargeAllowed("C", "new")).toBe(false);
    expect(chargeAllowed("C", "confirmed")).toBe(true);
    expect(chargeAllowed("C", "cancelled")).toBe(false);
  });

  test("month ends and leap years clamp to the month's last day", () => {
    expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonths("2027-08-31", 6)).toBe("2028-02-29");
    expect(planFor("2027-02-28T09:00", "2026-08-31")).toBe("A"); // 181 days
    expect(planFor("2027-02-27T09:00", "2026-08-31")).toBe("A"); // 180 days
    expect(planFor("2027-02-26T09:00", "2026-08-31")).toBe("B"); // 179 days
  });

  test("no date, no plan (a bespoke programme is quoted by hand)", () => {
    expect(planFor(null, "2026-11-15")).toBeNull();
  });

  // The client, 30 Dec 2026: a booking is paid in full once it is confirmed, however far ahead. Only a booking that
  // agreed to the earlier way (`legacy`) still has the rest charged 30 days before the ride.
  test("no later charge any more; on the earlier way the balance is due 30 days before the ride, the notice 5 days before that", () => {
    expect(balanceDueOn("B", "2027-03-01T08:00")).toBeNull();
    expect(noticeOn("B", "2027-03-01T08:00")).toBeNull();
    expect(balanceDueOn("A", "2027-03-01 08:00:00")).toBeNull();
    expect(balanceDueOn("B", "2027-03-01T08:00", true)).toBe("2027-01-30");
    expect(noticeOn("B", "2027-03-01T08:00", true)).toBe("2027-01-25");
    expect(balanceDueOn("A", "2027-03-01 08:00:00", true)).toBe("2027-01-30");
    expect(balanceDueOn("C", "2027-03-01T08:00", true)).toBeNull();
    expect(balanceDueOn(null, "2027-03-01T08:00", true)).toBeNull();
  });

  test("everything is paid on confirmation; on the earlier way the fee came first; never more than the total", () => {
    const price = { fee: 1250, feeVat: 263 };
    expect(feeWithVatCents(price)).toBe(1513);
    expect(feeWithVatCents(null)).toBe(1513);
    expect(upfrontCents("A", 45752, price)).toBe(45752);
    expect(upfrontCents("B", 45752, price)).toBe(45752);
    expect(upfrontCents("C", 45752, price)).toBe(45752);
    expect(upfrontCents("A", 45752, price, true)).toBe(1250);
    expect(upfrontCents("B", 45752, price, true)).toBe(1250);
    expect(upfrontCents("C", 45752, price, true)).toBe(45752);
    expect(upfrontCents("B", 1000, price, true)).toBe(1000);
  });

  test("the receipt takes nothing today unless the booking confirms itself, and then it takes everything", () => {
    const price = { fee: 1250, feeVat: 263 };
    const far = checkoutSettlement(`${addDays("2026-11-15", 180)}T08:00`, "2026-11-15", 45752, price);
    expect(far).toMatchObject({ dueTodayKind: "full", dueTodayCents: 45752, remainingCents: 0, remainingOn: null });
    const mid = checkoutSettlement(`${addDays("2026-11-15", 60)}T08:00`, "2026-11-15", 45752, price);
    expect(mid).toMatchObject({ dueTodayKind: "pending", dueTodayCents: 0, remainingCents: 45752, remainingOn: null });
    const soon = checkoutSettlement(`${addDays("2026-11-15", 5)}T08:00`, "2026-11-15", 45752, price);
    expect(soon).toMatchObject({ dueTodayKind: "pending", dueTodayCents: 0, remainingCents: 45752, remainingOn: null });
  });
});
