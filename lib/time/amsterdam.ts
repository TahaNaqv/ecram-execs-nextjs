import { wallMinutes } from "@/lib/fleet/schedule";

const AMS = "Europe/Amsterdam";

/**
 * A pick-up a few minutes behind the Dutch clock is still accepted: the bar fills in "now", and sending the form takes
 * a moment. Anything older is a past booking. There is no extra lead time on top of now.
 */
export const PICKUP_GRACE_MINUTES = 5;
/** A pick-up has to be at least this far ahead of the Dutch clock. */
export const MIN_PICKUP_LEAD_MINUTES = 120;
/** The same horizon the quote schema allows: two years of wall-clock minutes. */
export const PICKUP_HORIZON_MINUTES = 60 * 24 * 730;

export type AmsterdamParts = { y: number; m: number; d: number; h: number; min: number };

const read = (date: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: AMS,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(date);

/**
 * The Netherlands wall clock at `date`. Built from parts, not from a formatted string, so a space, a 12-hour clock, or
 * an engine that writes midnight as "24" cannot shift the comparison into the visitor's own time zone.
 * Hour 24 is midnight at the start of the next calendar day (the date part has not rolled yet).
 */
export function amsterdamParts(date = new Date()): AmsterdamParts {
  const part = (type: string) => Number(read(date).find((p) => p.type === type)?.value);
  let y = part("year");
  let m = part("month");
  let d = part("day");
  let h = part("hour");
  const min = part("minute");
  if (h >= 24) {
    h -= 24;
    const rolled = new Date(Date.UTC(y, m - 1, d + 1));
    y = rolled.getUTCFullYear();
    m = rolled.getUTCMonth() + 1;
    d = rolled.getUTCDate();
  }
  return { y, m, d, h, min };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:mm" in the Netherlands. */
export function amsterdamWall(date = new Date()): string {
  const p = amsterdamParts(date);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.min)}`;
}

/** The Dutch wall clock of a real instant `offsetMinutes` from `date` (negative is earlier). */
export function amsterdamWallOffset(offsetMinutes: number, date = new Date()): string {
  return amsterdamWall(new Date(date.getTime() + offsetMinutes * 60_000));
}

/**
 * True when `value` is a Dutch wall-clock time more than the grace before `nowWallClock`.
 * Both sides are minute counts of the wall clock, never `new Date(text)`, which would read the text in the browser's zone.
 */
export function isPastWall(value: string, nowWallClock: string, graceMinutes = PICKUP_GRACE_MINUTES): boolean {
  const at = wallMinutes(value);
  const now = wallMinutes(nowWallClock);
  if (at === null || now === null) return false;
  return at < now - graceMinutes;
}

/**
 * True when `value` is sooner than the minimum lead ahead of the Netherlands clock
 * (`diffMinutes < leadMinutes`), including a time that has already passed.
 * Both sides are whole minutes of Europe/Amsterdam wall time (seconds dropped).
 * Callers cannot shrink the floor below {@link MIN_PICKUP_LEAD_MINUTES}; a larger notice is kept.
 */
export function isBeforeLead(value: string, nowWallClock: string, leadMinutes = MIN_PICKUP_LEAD_MINUTES): boolean {
  const at = wallMinutes(value);
  const now = wallMinutes(nowWallClock);
  if (at === null || now === null) return false;
  const lead = Math.max(Number.isFinite(leadMinutes) ? leadMinutes : MIN_PICKUP_LEAD_MINUTES, MIN_PICKUP_LEAD_MINUTES);
  return at - now < lead;
}

const LEAD_MESSAGE = "Bookings must be placed at least 2 hours in advance (Netherlands time).";

/**
 * 12-hour clock to 24-hour. 12 AM is midnight (00), 12 PM is noon (12), 11 AM stays 11, 11 PM is 23.
 */
export function hour24From12(hour: number | string, period: string): number {
  let h = parseInt(String(hour), 10);
  if (!Number.isFinite(h)) return Number.NaN;
  const mark = period.toUpperCase();
  if (mark === "PM" && h < 12) h += 12;
  if (mark === "AM" && h === 12) h = 0;
  return h;
}

type CivilDay = { y: number; m: number; d: number };

function civilDay(selectedDate: Date | string | CivilDay): CivilDay | null {
  if (typeof selectedDate === "string") {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(selectedDate);
    if (iso) return { y: +iso[1], m: +iso[2], d: +iso[3] };
    const dmy = /^(\d{2})-(\d{2})-(\d{4})/.exec(selectedDate);
    if (dmy) return { y: +dmy[3], m: +dmy[2], d: +dmy[1] };
    return null;
  }
  if (selectedDate instanceof Date) {
    const p = amsterdamParts(selectedDate);
    return { y: p.y, m: p.m, d: p.d };
  }
  return selectedDate;
}

/**
 * Whether a 12-hour Netherlands wall time is at least two hours ahead of the Dutch clock.
 * Both sides are civil times in Europe/Amsterdam. They are not parsed with `new Date(localeString)`,
 * which would read the text in the visitor's own zone and shift 11 AM relative to 12 AM.
 */
export function validateNLBookingLeadTime(
  selectedDate: Date | string | CivilDay,
  hour: number | string,
  minute: number | string,
  period: "AM" | "PM" | "am" | "pm",
  nowWallClock = amsterdamWall(),
  leadMinutes = MIN_PICKUP_LEAD_MINUTES,
): { isValid: boolean; errorMessage: string } {
  const day = civilDay(selectedDate);
  const h = hour24From12(hour, period);
  const m = parseInt(String(minute), 10);
  if (!day || !Number.isFinite(h) || h < 0 || h > 23 || !Number.isFinite(m) || m < 0 || m > 59) {
    return { isValid: true, errorMessage: "" };
  }
  const value = `${pad(day.y)}-${pad(day.m)}-${pad(day.d)}T${pad(h)}:${pad(m)}`;
  const lead = Math.max(Number.isFinite(leadMinutes) ? leadMinutes : MIN_PICKUP_LEAD_MINUTES, MIN_PICKUP_LEAD_MINUTES);
  if (isBeforeLead(value, nowWallClock, lead)) {
    return { isValid: false, errorMessage: LEAD_MESSAGE };
  }
  return { isValid: true, errorMessage: "" };
}

/** True when `value` is further ahead than the booking horizon, on the same wall-clock scale. */
export function isBeyondHorizon(value: string, nowWallClock: string): boolean {
  const at = wallMinutes(value);
  const now = wallMinutes(nowWallClock);
  if (at === null || now === null) return false;
  return at > now + PICKUP_HORIZON_MINUTES;
}
