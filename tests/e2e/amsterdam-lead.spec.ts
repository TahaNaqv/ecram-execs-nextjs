import { expect, test } from "@playwright/test";
import en from "../../lib/i18n/dictionaries/en.json";
import {
  amsterdamParts,
  amsterdamWallOffset,
  hour24From12,
  isBeforeLead,
  MIN_PICKUP_LEAD_MINUTES,
  validateNLBookingLeadTime,
} from "../../lib/time/amsterdam";

/**
 * Netherlands 2-hour pick-up lead: pure wall-clock checks (no browser UI).
 * `now` is fixed civil text so the suite does not depend on the machine clock.
 */
const NOW = "2026-06-15T11:00";
const pad = (n: number) => String(n).padStart(2, "0");
const wallFrom = (offsetMinutes: number, base = NOW) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(base)!;
  const total = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60_000 + offsetMinutes;
  const d = new Date(total * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
const parts12 = (offsetMinutes: number, base = NOW) => {
  const wall = wallFrom(offsetMinutes, base);
  const hour24 = +wall.slice(11, 13);
  const minute = +wall.slice(14, 16);
  const period = (hour24 >= 12 ? "PM" : "AM") as "AM" | "PM";
  const hour = hour24 % 12 || 12;
  return { day: wall.slice(0, 10), hour, minute, period, wall };
};

test("MIN_PICKUP_LEAD_MINUTES is two hours", () => {
  expect(MIN_PICKUP_LEAD_MINUTES).toBe(120);
});

test("hour24From12 maps 12 AM / 12 PM and ordinary hours", () => {
  expect(hour24From12(12, "AM")).toBe(0);
  expect(hour24From12(12, "am")).toBe(0);
  expect(hour24From12(12, "PM")).toBe(12);
  expect(hour24From12(12, "pm")).toBe(12);
  expect(hour24From12(1, "AM")).toBe(1);
  expect(hour24From12(11, "AM")).toBe(11);
  expect(hour24From12(1, "PM")).toBe(13);
  expect(hour24From12(11, "PM")).toBe(23);
  expect(hour24From12("8", "AM")).toBe(8);
});

test("past times are before lead", () => {
  expect(isBeforeLead(wallFrom(-1), NOW)).toBe(true);
  expect(isBeforeLead(wallFrom(-60), NOW)).toBe(true);
  expect(isBeforeLead(wallFrom(-24 * 60), NOW)).toBe(true);
  expect(isBeforeLead("2026-06-14T23:59", NOW)).toBe(true);
});

test("1–119 minutes ahead are before lead; 120+ are allowed", () => {
  for (const minutes of [1, 30, 60, 90, 119]) {
    expect(isBeforeLead(wallFrom(minutes), NOW), `+${minutes}m`).toBe(true);
  }
  for (const minutes of [120, 121, 180, 24 * 60]) {
    expect(isBeforeLead(wallFrom(minutes), NOW), `+${minutes}m`).toBe(false);
  }
});

test("callers cannot shrink leadMinutes below 120", () => {
  expect(isBeforeLead(wallFrom(60), NOW, 60)).toBe(true);
  expect(isBeforeLead(wallFrom(119), NOW, 60)).toBe(true);
  expect(isBeforeLead(wallFrom(120), NOW, 60)).toBe(false);
  expect(isBeforeLead(wallFrom(180), NOW, 180)).toBe(false);
  expect(isBeforeLead(wallFrom(179), NOW, 180)).toBe(true);
});

test("validateNLBookingLeadTime matches isBeforeLead for 12-hour selections", () => {
  for (const minutes of [-30, 0, 30, 60, 90, 119, 120, 180]) {
    const p = parts12(minutes);
    const result = validateNLBookingLeadTime(p.day, p.hour, p.minute, p.period, NOW);
    expect(result.isValid, `${p.wall} (+${minutes}m)`).toBe(minutes >= 120);
    if (minutes < 120) expect(result.errorMessage).toMatch(/2 hours/i);
    else expect(result.errorMessage).toBe("");
  }
});

test("12 AM / 12 PM and midnight day boundaries in Europe/Amsterdam civil time", () => {
  // Just after midnight on the selected day is earlier today relative to 11:00.
  expect(validateNLBookingLeadTime("2026-06-15", 12, 0, "AM", NOW).isValid).toBe(false);
  expect(validateNLBookingLeadTime("2026-06-15", 12, 30, "AM", NOW).isValid).toBe(false);
  // Noon is +60m from 11:00 → still inside the two-hour window.
  expect(validateNLBookingLeadTime("2026-06-15", 12, 0, "PM", NOW).isValid).toBe(false);
  // 1:00 PM is exactly +120m.
  expect(validateNLBookingLeadTime("2026-06-15", 1, 0, "PM", NOW).isValid).toBe(true);
  // Previous calendar day near midnight.
  expect(validateNLBookingLeadTime("2026-06-14", 11, 30, "PM", NOW).isValid).toBe(false);
  // Next day morning is allowed.
  expect(validateNLBookingLeadTime("2026-06-16", 12, 0, "AM", NOW).isValid).toBe(true);
  // Month / year rollover.
  expect(validateNLBookingLeadTime("2025-12-31", 11, 0, "PM", "2026-01-01T00:30").isValid).toBe(false);
  expect(validateNLBookingLeadTime("2026-01-01", 3, 0, "AM", "2026-01-01T00:30").isValid).toBe(true);
});

test("amsterdamWallOffset moves a real instant then reads the Dutch wall clock", () => {
  const ahead = amsterdamWallOffset(120);
  expect(ahead).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  // Against "now" on the same clock, +120 is exactly at the boundary (allowed).
  expect(isBeforeLead(ahead, amsterdamWallOffset(0))).toBe(false);
  expect(isBeforeLead(amsterdamWallOffset(119), amsterdamWallOffset(0))).toBe(true);
});

test("picker shows the lead error and blocks Done inside the 2-hour window", async ({ page }) => {
  const d = en.dateTimePicker;
  const leadMessage = /2 hours/i;
  await page.goto("/en");
  const when = page.locator("#enquire").getByLabel(en.booking.when, { exact: true });
  await when.scrollIntoViewIfNeeded();
  await page.locator("#enquire").getByRole("button", { name: d.open }).click();
  const dialog = page.getByRole("dialog", { name: d.dialog });
  await expect(dialog).toBeVisible();

  const now = amsterdamParts();
  const dayKey = `${String(now.y).padStart(4, "0")}-${String(now.m).padStart(2, "0")}-${String(now.d).padStart(2, "0")}`;
  await dialog.locator(`[data-day="${dayKey}"]`).click();

  // +30 minutes from the Dutch clock → inside the window.
  const soon = amsterdamParts(new Date(Date.now() + 30 * 60_000));
  const soon12 = soon.h % 12 || 12;
  const soonPeriod = soon.h >= 12 ? "PM" : "AM";
  await dialog.getByRole("listbox", { name: d.hour }).getByRole("option", { name: String(soon12).padStart(2, "0"), exact: true }).click();
  await dialog.getByRole("listbox", { name: d.period }).getByRole("option", { name: new RegExp(`^${soonPeriod}$`, "i") }).click();
  await dialog.getByRole("listbox", { name: d.minute }).getByRole("option", { name: String(soon.min).padStart(2, "0"), exact: true }).click();

  await expect(dialog.getByRole("alert")).toContainText(leadMessage);
  await expect(dialog.getByRole("button", { name: d.done })).toBeDisabled();

  // +3 hours → allowed; Done confirms.
  const later = amsterdamParts(new Date(Date.now() + 180 * 60_000));
  // If the lead window crossed midnight, move to that calendar day.
  const laterKey = `${String(later.y).padStart(4, "0")}-${String(later.m).padStart(2, "0")}-${String(later.d).padStart(2, "0")}`;
  if (laterKey !== dayKey) {
    if ((await dialog.locator(`[data-day="${laterKey}"]`).count()) === 0) {
      await dialog.getByRole("button", { name: d.nextMonth }).click();
    }
    await dialog.locator(`[data-day="${laterKey}"]`).click();
  }
  const later12 = later.h % 12 || 12;
  const laterPeriod = later.h >= 12 ? "PM" : "AM";
  await dialog.getByRole("listbox", { name: d.hour }).getByRole("option", { name: String(later12).padStart(2, "0"), exact: true }).click();
  await dialog.getByRole("listbox", { name: d.period }).getByRole("option", { name: new RegExp(`^${laterPeriod}$`, "i") }).click();
  await dialog.getByRole("listbox", { name: d.minute }).getByRole("option", { name: String(later.min).padStart(2, "0"), exact: true }).click();

  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: d.done })).toBeEnabled();
  await dialog.getByRole("button", { name: d.done }).click();
  await expect(dialog).toBeHidden();
});
