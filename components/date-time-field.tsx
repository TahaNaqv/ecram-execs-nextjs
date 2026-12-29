"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { amsterdamParts, hour24From12, isBeforeLead, MIN_PICKUP_LEAD_MINUTES, validateNLBookingLeadTime } from "@/lib/time/amsterdam";

const LEAD_ERROR = "Bookings must be placed with enough notice (Netherlands time).";

export type DateTimeCopy = Record<
  "placeholder" | "open" | "dialog" | "prevMonth" | "nextMonth" | "hour" | "minute" | "period" | "done" | "today" | "clear" | "selected",
  string
>;

type Day = { y: number; m: number; d: number };
type Time = { h: number; min: number };

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const sameDay = (a: Day | null, b: Day | null) => !!a && !!b && a.y === b.y && a.m === b.m && a.d === b.d;
const dayKey = (day: Day) => `${pad(day.y, 4)}-${pad(day.m)}-${pad(day.d)}`;
const shift = (day: Day, days: number): Day => {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const addMonths = (y: number, m: number, by: number) => {
  const t = new Date(Date.UTC(y, m - 1 + by, 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1 };
};

/** The date and time in the Netherlands right now: pick-ups are Dutch wall-clock times, so "today" and "now" are read there, not in the visitor's own zone. */
const nowInNetherlands = (): { day: Day; time: Time } => {
  const p = amsterdamParts();
  return { day: { y: p.y, m: p.m, d: p.d }, time: { h: p.h, min: p.min } };
};

let dutchNowCache: { key: string; value: { day: Day; time: Time } } | null = null;

function subscribeDutchNow(onStoreChange: () => void) {
  const id = window.setInterval(onStoreChange, 15_000);
  return () => window.clearInterval(id);
}

function dutchNowSnapshot() {
  const value = nowInNetherlands();
  const key = `${dayKey(value.day)}T${value.time.h}:${value.time.min}`;
  if (!dutchNowCache || dutchNowCache.key !== key) dutchNowCache = { key, value };
  return dutchNowCache.value;
}

function dutchNowServer(): { day: Day; time: Time } | null {
  return null;
}
const to12 = (h: number) => ({ h12: h % 12 || 12, period: (h >= 12 ? "PM" : "AM") as "AM" | "PM" });
const display = (day: Day, time: Time) => {
  const { h12, period } = to12(time.h);
  return `${pad(day.d)}-${pad(day.m)}-${pad(day.y, 4)} ${h12}:${pad(time.min)} ${period}`;
};
const iso = (day: Day, time: Time) => `${dayKey(day)}T${pad(time.h)}:${pad(time.min)}`;
const MUTED = "opacity-35 cursor-not-allowed pointer-events-none text-slate-400";

function wallOf(day: Day, time: Time) {
  return iso(day, time);
}

function firstValidTime(day: Day, nowWall: string, leadMinutes: number): Time | null {
  for (let h = 0; h < 24; h++) {
    for (let min = 0; min < 60; min++) {
      if (!isBeforeLead(wallOf(day, { h, min }), nowWall, leadMinutes)) return { h, min };
    }
  }
  return null;
}

function slotBlocked(day: Day | null, time: Time, nowWall: string, leadMinutes: number) {
  if (!day) return false;
  return isBeforeLead(wallOf(day, time), nowWall, leadMinutes);
}

export function parseDateTime(text: string): { day: Day; time: Time } | null {
  const t = text.trim();
  let y: number, m: number, d: number, h: number, min: number, period: string;
  const a = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ]+(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?$/.exec(t);
  const b = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[ T,]+(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?$/.exec(t);
  if (a) {
    y = +a[1]; m = +a[2]; d = +a[3]; h = +a[4]; min = +a[5]; period = a[6] ?? "";
  } else if (b) {
    d = +b[1]; m = +b[2]; y = +b[3]; h = +b[4]; min = +b[5]; period = b[6] ?? "";
  } else return null;
  if (period) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (/^p/i.test(period) ? 12 : 0);
  }
  if (y < 1000 || m < 1 || m > 12 || d < 1 || d > daysIn(y, m) || h > 23 || min > 59) return null;
  return { day: { y, m, d }, time: { h, min } };
}

const CalendarIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
);
const Chevron = ({ dir }: { dir: "up" | "down" }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir === "up" ? "M6 14l6-6 6 6" : "M6 10l6 6 6-6"} />
  </svg>
);

export function DateTimeField({
  id,
  name,
  locale,
  copy,
  defaultValue,
  invalid,
  describedBy,
  className,
  boxClassName,
  tone = "light",
  size = "sm",
  allowTyping = false,
  fillCell = false,
  appearance = "site",
  variant = "default",
  onValueChange,
  defaultOpen = false,
  onDone,
  /** Minutes after now in the Netherlands that cannot be chosen. Booking pick-ups use at least two hours. */
  leadMinutes = MIN_PICKUP_LEAD_MINUTES,
  leadError = LEAD_ERROR,
  footerNote,
}: {
  id: string;
  name?: string;
  locale: string;
  copy: DateTimeCopy;
  defaultValue?: string;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  /** Extra classes on the field itself, for a boxed control such as the introduction form. */
  boxClassName?: string;
  tone?: "light" | "dark";
  size?: "sm" | "md";
  /** Visitors choose in the picker (QA round 3, bug 10); the team's own booking form lets staff key in a date they are told by phone. */
  allowTyping?: boolean;
  /** Stretch the press area over the whole booking-bar cell, label and padding included. */
  fillCell?: boolean;
  /** The public booking popup is navy. The admin form uses the light admin panel instead. */
  appearance?: "site" | "admin";
  /** Concierge chat only: white field on the dark widget. Other calendars keep their existing field colours. */
  variant?: "default" | "chat";
  onValueChange?: (value: string) => void;
  /** Shows the calendar as soon as the field appears, without taking the keyboard's focus (a field that is the answer to a question). */
  defaultOpen?: boolean;
  /** Called with the date and time when the visitor presses Done in the calendar. */
  onDone?: (value: string) => void;
  leadMinutes?: number;
  /** Shown in the calendar footer when the chosen time is inside the lead window. */
  leadError?: string;
  /** Standing note in the calendar footer. Hidden while `leadError` is showing, so the two do not stack. */
  footerNote?: string;
}) {
  const initial = useMemo(() => parseDateTime(defaultValue ?? ""), [defaultValue]);
  const [day, setDay] = useState<Day | null>(initial?.day ?? null);
  // Until a time is chosen the hour and minute lists show the time it is now in the Netherlands, read when the picker opens (the
  // page is prerendered, so "now" is not known while rendering; this placeholder is never shown or submitted without a day)
  const [time, setTime] = useState<Time>(initial?.time ?? { h: 0, min: 0 });
  const [timeChosen, setTimeChosen] = useState(!!initial);
  const [text, setText] = useState(initial ? display(initial.day, initial.time) : "");
  const [open, setOpen] = useState(false);
  const [today, setToday] = useState<Day | null>(null);
  // The Dutch clock the open picker measures past times against. Refreshed while the dialog is open, so a minute passing disables what has just gone.
  const [clock, setClock] = useState<Time | null>(null);
  const liveNow = useSyncExternalStore(subscribeDutchNow, dutchNowSnapshot, dutchNowServer);
  const [clocked, setClocked] = useState(false);
  const [seenDefault, setSeenDefault] = useState(defaultValue);
  const [view, setView] = useState<{ y: number; m: number }>({ y: initial?.day.y ?? 2000, m: initial?.day.m ?? 1 });
  const [active, setActive] = useState<Day | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const focusGrid = useRef(false);
  // Opened by `defaultOpen` (the answer to a question in the chat) rather than by the visitor
  const openedByItself = useRef(false);
  const dialogId = useId();
  const leadErrorId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // Nudge left only when a left-aligned card would leave the screen, and cap its height to the room below the field.
  const [fit, setFit] = useState<{ top: number; left: number; width: number; maxH: number } | null>(null);
  // Closed when Next hides the page (it keeps pages mounted), so it is not still open on the way back
  useLayoutEffect(() => () => setOpen(false), []);

  // The month the calendar opens on is today's date in the Netherlands, not the visitor's zone and not a UTC day.
  // "Now" is read after mount: the page is prerendered, so it is not known during the first render.
  if (liveNow && !clocked) {
    setClocked(true);
    setToday(liveNow.day);
    setClock(liveNow.time);
    const start = day ?? liveNow.day;
    setView({ y: start.y, m: start.m });
    if (!timeChosen && !day) setTime(liveNow.time);
  }

  if (defaultValue !== seenDefault) {
    setSeenDefault(defaultValue);
    const parsed = parseDateTime(defaultValue ?? "");
    if (!parsed) {
      setDay(null);
      setText("");
      setTimeChosen(false);
    } else {
      setDay(parsed.day);
      setTime(parsed.time);
      setTimeChosen(true);
      setText(display(parsed.day, parsed.time));
      setView({ y: parsed.day.y, m: parsed.day.m });
    }
  }

  const value = day ? iso(day, time) : "";
  const reported = useRef(value);
  const report = useRef(onValueChange);
  useEffect(() => {
    report.current = onValueChange;
  });
  useEffect(() => {
    if (value === reported.current) return;
    reported.current = value;
    report.current?.(value);
  }, [value]);

  const months = useMemo(() => new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }), [locale]);
  const weekdays = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2024, 0, 1 + i))).slice(0, 2));
  }, [locale]);
  const longDate = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }), [locale]);

  const commit = (nextDay: Day | null, nextTime: Time) => {
    setDay(nextDay);
    setTime(nextTime);
    setText(nextDay ? display(nextDay, nextTime) : "");
  };

  const openPicker = (focus = true) => {
    const { day: now, time: clockNow } = nowInNetherlands();
    setToday(now);
    setClock(clockNow);
    // No time chosen yet and no day either: the lists show the time it is now. With a day chosen the time already shown in
    // the box stays, or the value submitted would drift away from what the visitor can see.
    if (!timeChosen && !day) setTime(clockNow);
    const start = day ?? now;
    setView({ y: start.y, m: start.m });
    const wall = iso(now, clockNow);
    const lead = Number.isFinite(leadMinutes) && leadMinutes >= 0 ? leadMinutes : MIN_PICKUP_LEAD_MINUTES;
    let focusDay = start;
    if (isBeforeLead(`${dayKey(focusDay)}T23:59`, wall, lead)) {
      for (let offset = 0; offset < 62; offset++) {
        const probe = new Date(Date.UTC(now.y, now.m - 1, now.d + offset));
        const cell = { y: probe.getUTCFullYear(), m: probe.getUTCMonth() + 1, d: probe.getUTCDate() };
        if (!isBeforeLead(`${dayKey(cell)}T23:59`, wall, lead)) {
          focusDay = cell;
          break;
        }
      }
    }
    setActive(focusDay);
    setView({ y: focusDay.y, m: focusDay.m });
    focusGrid.current = focus;
    openedByItself.current = !focus;
    setOpen(true);
  };
  // As the answer to a question the calendar is already open, and the visitor's own typing is not interrupted
  const opened = useRef(false);
  useEffect(() => {
    if (!defaultOpen || opened.current) return;
    opened.current = true;
    openPicker(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the field first appears
  }, [defaultOpen]);
  const closePicker = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) input.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const tick = () => {
      const { day: now, time: clockNow } = nowInNetherlands();
      setToday(now);
      setClock(clockNow);
    };
    const id = window.setInterval(tick, 15_000);
    return () => window.clearInterval(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const target = e.target as Node;
    if (root.current?.contains(target) || dialogRef.current?.contains(target)) return;
    setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // The card is left-aligned under the field. Slide it left, or shorten it, only when it would leave the screen,
  // and lift the booking bar above the floating buttons while it is open.
  useLayoutEffect(() => {
    if (!open) return;
    const host = root.current?.closest("#enquire");
    const previous = host instanceof HTMLElement ? host.style.zIndex : "";
    if (host instanceof HTMLElement) host.style.zIndex = "80";
    let lifted = false;
    const place = () => {
      const fieldEl = root.current;
      const field = fieldEl?.getBoundingClientRect();
      if (!field || !fieldEl) return;
      const width = Math.min(Math.max(field.width, 360), window.innerWidth - 16);
      let left = field.left;
      if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
      if (left < 8) left = 8;
      const spaceBelow = Math.floor(window.innerHeight - field.bottom - 16);
      if (!lifted && spaceBelow < 320 && field.top > 96) {
        lifted = true;
        // Opened by itself, the page moves only as far as the calendar needs, so the question above the field stays in view
        const by = openedByItself.current ? Math.min(field.top - 96, 360 - spaceBelow) : field.top - 96;
        window.scrollTo({ top: Math.max(0, window.scrollY + by) });
      }
      const room = Math.max(280, Math.floor(window.innerHeight - fieldEl.getBoundingClientRect().bottom - 16));
      const next = { top: Math.round(field.bottom + 6), left: Math.round(left), width: Math.round(width), maxH: room };
      setFit((prev) => (prev && prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.maxH === next.maxH ? prev : next));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      if (host instanceof HTMLElement) host.style.zIndex = previous;
      setFit(null);
    };
  }, [open]);

  // Keep the chosen hour and minute in the middle of their lists.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      dialogRef.current?.querySelectorAll<HTMLElement>('[data-time-part][aria-selected="true"]').forEach((el) => {
        const scroller = el.parentElement;
        if (!scroller) return;
        scroller.scrollTop = el.offsetTop - scroller.clientHeight / 2 + el.offsetHeight / 2;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, time.h, time.min]);

  // Keyboard users land on the highlighted day, and arrow keys move it
  useEffect(() => {
    if (!open || !active || !focusGrid.current) return;
    focusGrid.current = false;
    dialogRef.current?.querySelector<HTMLButtonElement>(`[data-day="${dayKey(active)}"]`)?.focus();
  }, [open, active, view]);

  const moveTo = (target: Day) => {
    setActive(target);
    setView({ y: target.y, m: target.m });
    focusGrid.current = true;
  };
  const onGridKey = (e: KeyboardEvent) => {
    if (!active) return;
    const steps: Record<string, Day | undefined> = {
      ArrowLeft: shift(active, -1),
      ArrowRight: shift(active, 1),
      ArrowUp: shift(active, -7),
      ArrowDown: shift(active, 7),
      Home: shift(active, -((new Date(Date.UTC(active.y, active.m - 1, active.d)).getUTCDay() + 6) % 7)),
      End: shift(active, 6 - ((new Date(Date.UTC(active.y, active.m - 1, active.d)).getUTCDay() + 6) % 7)),
    };
    let target = steps[e.key];
    if (e.key === "PageUp" || e.key === "PageDown") {
      const next = addMonths(active.y, active.m, e.key === "PageUp" ? -1 : 1);
      target = { ...next, d: Math.min(active.d, daysIn(next.y, next.m)) };
    }
    if (target) {
      e.preventDefault();
      moveTo(target);
    }
  };

  const lead = (new Date(Date.UTC(view.y, view.m - 1, 1)).getUTCDay() + 6) % 7;
  const cells: (number | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: daysIn(view.y, view.m) }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  const minutes = Array.from({ length: 60 }, (_, i) => i);
  const period = to12(time.h).period;
  const hour12 = to12(time.h).h12;
  // Lead comes from Admin Settings via the parent; fall back only when the prop is missing.
  const effectiveLead = Number.isFinite(leadMinutes) && leadMinutes >= 0 ? leadMinutes : MIN_PICKUP_LEAD_MINUTES;
  /**
   * 12 AM is 00:00 and 11 AM is 11:00, judged against the Dutch clock on this click.
   * An empty string means the selection meets the configured lead.
   */
  const calendarError = (() => {
    if (!day || !timeChosen || !liveNow) return "";
    const result = validateNLBookingLeadTime(day, hour12, time.min, period, iso(liveNow.day, liveNow.time), effectiveLead);
    return result.isValid ? "" : leadError;
  })();
  const setHour12 = (h12: number) => {
    chooseTime({ h: hour24From12(h12, period), min: time.min });
  };
  const setPeriod = (next: "AM" | "PM") => {
    chooseTime({ h: hour24From12(hour12, next), min: time.min });
  };
  const applyToday = () => {
    const now = nowInNetherlands();
    setTimeChosen(true);
    commit(now.day, now.time);
    setToday(now.day);
    setClock(now.time);
    setView({ y: now.day.y, m: now.day.m });
    setActive(now.day);
  };
  const selectedTooSoon = calendarError !== "";
  // The Dutch clock comes from the client store. Reading `new Date()` here would freeze "now" into the prerendered page.
  const nowWall = liveNow ? iso(liveNow.day, liveNow.time) : "";
  const measureDay = day ?? today;
  const dayBlocked = (cell: Day) => Boolean(nowWall) && isBeforeLead(`${dayKey(cell)}T23:59`, nowWall, effectiveLead);
  const hourBlocked = (h12: number, mark: "AM" | "PM") => {
    if (!measureDay) return false;
    const h = hour24From12(h12, mark);
    return Array.from({ length: 60 }, (_, min) => min).every((min) => slotBlocked(measureDay, { h, min }, nowWall, effectiveLead));
  };
  const minuteBlocked = (min: number) => slotBlocked(measureDay, { h: time.h, min }, nowWall, effectiveLead);
  const periodBlocked = (mark: "AM" | "PM") => Array.from({ length: 12 }, (_, i) => i + 1).every((h12) => hourBlocked(h12, mark));
  const chooseTime = (next: Time) => {
    let chosen = next;
    if (measureDay && slotBlocked(measureDay, chosen, nowWall, effectiveLead)) {
      const snapped = firstValidTime(measureDay, nowWall, effectiveLead);
      if (!snapped || snapped.h !== chosen.h) return;
      chosen = snapped;
    }
    setTimeChosen(true);
    commit(day, chosen);
  };

  const admin = appearance === "admin";
  const chat = variant === "chat";
  const navBtn = admin
    ? "grid size-6 cursor-pointer place-items-center rounded-md border-0 bg-transparent text-zinc-700 [-webkit-text-fill-color:#3f3f46] hover:bg-zinc-100 disabled:cursor-default disabled:opacity-25"
    : "grid size-6 cursor-pointer place-items-center rounded-md border-0 bg-transparent text-[#f4f4f5] hover:bg-white/10 disabled:cursor-default disabled:opacity-25";
  const column = "min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
  const optionCls = (selected: boolean, blocked = false) =>
    `block h-7 w-full max-w-full overflow-visible rounded border-0 px-0 text-center text-[13px] font-medium tabular-nums leading-7 disabled:hover:bg-transparent ${
      blocked
        ? `${MUTED} bg-transparent [-webkit-text-fill-color:#94a3b8]`
        : admin
          ? selected
            ? "cursor-pointer bg-zinc-950 text-white [-webkit-text-fill-color:#ffffff]"
            : "cursor-pointer bg-transparent text-zinc-800 [-webkit-text-fill-color:#27272a] hover:bg-zinc-100"
          : selected
            ? "time-option cursor-pointer bg-[#f4f4f5] text-[#081b62] [-webkit-text-fill-color:#081b62]"
            : "time-option cursor-pointer bg-transparent text-[#f4f4f5] [-webkit-text-fill-color:#f4f4f5] hover:bg-white/10"
    }`;

  return (
    <div className="flex w-full min-w-0 flex-col">
    <div
      ref={root}
      className={`${fillCell && !open ? "" : "relative"} ${open ? "z-50" : ""} flex w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 ${boxClassName ?? ""}`}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        closePicker(true);
      }}
    >
      {name && <input type="hidden" name={name} value={value} />}
      {fillCell && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => (open ? closePicker(false) : openPicker())}
          className="absolute inset-0 z-[1] cursor-pointer border-0 bg-transparent p-0"
        />
      )}
      {/* For visitors a date and time are chosen in the picker, not typed: the box only shows the choice, and opens the picker */}
      <input
        ref={input}
        id={id}
        type="text"
        readOnly={!allowTyping}
        role={allowTyping ? undefined : "combobox"}
        inputMode={allowTyping ? "text" : "none"}
        autoComplete="off"
        value={text}
        placeholder={copy.placeholder}
        aria-invalid={invalid || (open && selectedTooSoon) || undefined}
        aria-describedby={[describedBy, open && calendarError ? leadErrorId : ""].filter(Boolean).join(" ") || undefined}
        aria-haspopup={allowTyping ? undefined : "dialog"}
        aria-expanded={allowTyping ? undefined : open}
        aria-controls={!allowTyping && open ? dialogId : undefined}
        className={`${(className || "").replace(/\bp-0\b/, "")} min-w-0 flex-1 leading-normal ${allowTyping ? "" : "cursor-pointer"} text-[16px] ${size === "md" ? "" : "md:text-[13.5px]"} ${
          chat ? "border-0 bg-transparent text-slate-900 shadow-none outline-none ring-0 placeholder:text-slate-400" : "bg-transparent"
        } outline-none`}
        onClick={allowTyping ? undefined : () => (open ? closePicker(false) : openPicker())}
        onKeyDown={(e) => {
          if (allowTyping || open || (e.key !== "Enter" && e.key !== " " && e.key !== "ArrowDown")) return;
          e.preventDefault();
          openPicker();
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const parsed = parseDateTime(raw);
          setDay(parsed?.day ?? null);
          if (parsed) {
            setTime(parsed.time);
            setTimeChosen(true);
          }
        }}
        onBlur={() => allowTyping && day && setText(display(day, time))}
      />
      <button
        type="button"
        aria-label={copy.open}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? closePicker(false) : openPicker())}
        className={`calendar-trigger relative z-[2] grid size-7 shrink-0 cursor-pointer place-items-center rounded-md border-0 bg-transparent transition-colors ${
          admin
            ? "text-zinc-500 [-webkit-text-fill-color:#71717a] hover:bg-zinc-100 hover:text-zinc-950 hover:[-webkit-text-fill-color:#09090b]"
            : chat
              ? "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              : tone === "dark"
                ? "text-[#f4f4f5] [-webkit-text-fill-color:#f4f4f5] hover:bg-white/15 hover:text-[#f4f4f5]"
                : "text-[#3f3f46] [-webkit-text-fill-color:#3f3f46] hover:bg-[#f4f4f5] hover:text-[#09090b] hover:[-webkit-text-fill-color:#09090b]"
        }`}
      >
        <CalendarIcon />
      </button>

      {open && fit && createPortal(
        <div
          ref={dialogRef}
          id={dialogId}
          role="dialog"
          aria-label={copy.dialog}
          style={{ top: fit.top, left: fit.left, width: fit.width, maxHeight: fit.maxH }}
          className={`datetime-dialog fixed z-[80] box-border overflow-x-hidden overflow-y-auto rounded-xl border border-solid px-3 py-3 text-left text-[13px] normal-case shadow-lg tracking-normal [scrollbar-width:thin] ${
            admin
              ? "border-zinc-200 bg-white text-zinc-950 shadow-pop [color-scheme:light] [scrollbar-color:#d4d4d8_transparent]"
              : "border-[#3f5192] bg-[#081b62] text-[#f4f4f5] [color-scheme:dark] [scrollbar-color:#3f5192_transparent]"
          }`}
        >
          <div className="flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1 overflow-hidden">
              <div className="flex items-center justify-between gap-1 pb-1">
                <span aria-live="polite" className={`min-w-0 truncate text-xs font-semibold ${admin ? "text-zinc-950 [-webkit-text-fill-color:#09090b]" : "text-[#f4f4f5]"}`}>
                  {months.format(new Date(Date.UTC(view.y, view.m - 1, 1)))}
                </span>
                <span className="flex shrink-0 items-center">
                  <button type="button" aria-label={copy.prevMonth} onClick={() => setView((v) => addMonths(v.y, v.m, -1))} className={navBtn}>
                    <Chevron dir="up" />
                  </button>
                  <button type="button" aria-label={copy.nextMonth} onClick={() => setView((v) => addMonths(v.y, v.m, 1))} className={navBtn}>
                    <Chevron dir="down" />
                  </button>
                </span>
              </div>
              <table role="grid" className="w-full table-fixed border-collapse text-center" onKeyDown={onGridKey}>
                <thead>
                  <tr>
                    {weekdays.map((w, index) => (
                      <th key={index} scope="col" className={`pb-0.5 text-[10px] font-medium ${admin ? "text-zinc-500" : "text-[#aab2cf]"}`}>
                        {w}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {weeks.map((week, i) => (
                    <tr key={i}>
                      {week.map((n, j) => {
                        if (n === null) return <td key={j} />;
                        const cell: Day = { y: view.y, m: view.m, d: n };
                        const chosen = sameDay(cell, day);
                        const blocked = Boolean(today) && dayBlocked(cell);
                        return (
                          <td key={j} className="p-0">
                            <button
                              type="button"
                              data-day={dayKey(cell)}
                              disabled={blocked}
                              aria-disabled={blocked}
                              aria-pressed={chosen}
                              aria-label={longDate.format(new Date(Date.UTC(cell.y, cell.m - 1, cell.d)))}
                              tabIndex={blocked ? -1 : sameDay(cell, active) ? 0 : -1}
                              onClick={() => {
                                if (blocked) return;
                                const live = nowInNetherlands();
                                setToday(live.day);
                                setClock(live.time);
                                setActive(cell);
                                const liveWall = iso(live.day, live.time);
                                const nextTime = slotBlocked(cell, time, liveWall, effectiveLead) ? (firstValidTime(cell, liveWall, effectiveLead) ?? time) : time;
                                setTimeChosen(true);
                                commit(cell, nextTime);
                              }}
                              className={`mx-auto grid size-8 max-w-full place-items-center rounded-md border-0 p-0 text-[13px] tabular-nums ${
                                blocked
                                  ? `${MUTED} bg-transparent [-webkit-text-fill-color:#94a3b8]`
                                  : admin
                                    ? chosen
                                      ? "cursor-pointer bg-zinc-950 font-semibold text-white [-webkit-text-fill-color:#ffffff]"
                                      : "cursor-pointer bg-transparent text-zinc-800 [-webkit-text-fill-color:#27272a] hover:bg-zinc-100"
                                    : chosen
                                      ? "cursor-pointer bg-[#f4f4f5] font-semibold text-[#081b62] [-webkit-text-fill-color:#081b62]"
                                      : "cursor-pointer bg-transparent text-[#f4f4f5] [-webkit-text-fill-color:#f4f4f5] hover:bg-white/10"
                              } ${sameDay(cell, today) && !chosen && !blocked ? (admin ? "ring-1 ring-inset ring-zinc-400" : "ring-1 ring-inset ring-[#d4d4d8]") : ""}`}
                            >
                              {n}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className={`grid h-44 w-[6.75rem] shrink-0 grid-cols-3 gap-0.5 overflow-hidden border-0 border-l border-solid pl-2 ${admin ? "border-zinc-200" : "border-[#3f5192]"}`}>
              <div role="listbox" aria-label={copy.hour} className={column}>
                {Array.from({ length: 12 }, (_, i) => {
                  const h12 = i + 1;
                  const selected = hour12 === h12;
                  const blocked = hourBlocked(h12, period);
                  return (
                    <button
                      key={h12}
                      type="button"
                      role="option"
                      data-time-part="hour"
                      data-value={h12}
                      disabled={blocked}
                      aria-disabled={blocked}
                      aria-selected={selected}
                      onClick={() => {
                        if (blocked) return;
                        setHour12(h12);
                      }}
                      className={optionCls(selected, blocked)}
                    >
                      {pad(h12)}
                    </button>
                  );
                })}
              </div>
              <div role="listbox" aria-label={copy.minute} className={column}>
                {minutes.map((m) => {
                  const selected = time.min === m;
                  const blocked = minuteBlocked(m);
                  return (
                    <button
                      key={m}
                      type="button"
                      role="option"
                      data-time-part="minute"
                      data-value={m}
                      disabled={blocked}
                      aria-disabled={blocked}
                      aria-selected={selected}
                      onClick={() => {
                        if (blocked) return;
                        chooseTime({ ...time, min: m });
                      }}
                      className={optionCls(selected, blocked)}
                    >
                      {pad(m)}
                    </button>
                  );
                })}
              </div>
              <div role="listbox" aria-label={copy.period} className={column}>
                {(["AM", "PM"] as const).map((p) => {
                  const selected = period === p;
                  const blocked = periodBlocked(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      role="option"
                      data-time-part="period"
                      data-value={p}
                      disabled={blocked}
                      aria-disabled={blocked}
                      aria-selected={selected}
                      onClick={() => {
                        if (blocked) return;
                        setPeriod(p);
                      }}
                      className={optionCls(selected, blocked)}
                    >
                      {p.toLowerCase()}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <div className={`mt-1.5 flex items-center justify-between border-0 border-t border-solid pt-1.5 ${admin ? "border-zinc-200" : "border-[#3f5192]"}`}>
            <button
              type="button"
              onClick={() => {
                setTimeChosen(false);
                commit(null, nowInNetherlands().time);
                setActive(today);
              }}
              className={`cursor-pointer border-0 bg-transparent px-1 py-0.5 text-[11px] font-medium ${admin ? "text-zinc-500 hover:text-zinc-950" : "text-[#aab2cf] hover:text-[#f4f4f5]"}`}
            >
              {copy.clear}
            </button>
            <button
              type="button"
              disabled={today !== null && dayBlocked(today)}
              aria-disabled={today !== null && dayBlocked(today)}
              onClick={() => {
                if (today !== null && dayBlocked(today)) return;
                applyToday();
              }}
              className={`border-0 bg-transparent px-1 py-0.5 text-[11px] font-medium ${
                today !== null && dayBlocked(today) ? MUTED : admin ? "cursor-pointer text-zinc-500 hover:text-zinc-950" : "cursor-pointer text-[#aab2cf] hover:text-[#f4f4f5]"
              }`}
            >
              {copy.today}
            </button>
          </div>
          {/* Lead-time warning stays inside the popover only — never under the WHEN field (layout must not shift). */}
          {calendarError ? (
            <p id={leadErrorId} role="alert" className={`m-0 mt-2 text-[12px] leading-snug ${admin ? "text-[#b42318]" : "text-[#ffb4ab]"}`}>
              {calendarError}
            </p>
          ) : footerNote ? (
            <p className={`m-0 mt-2 text-[12px] leading-snug ${admin ? "text-zinc-500" : "text-[#aab2cf]"}`}>{footerNote}</p>
          ) : null}
          <button
            type="button"
            disabled={selectedTooSoon || !day || !timeChosen}
            onClick={() => {
              if (selectedTooSoon || !value) return;
              closePicker(true);
              onDone?.(value);
            }}
            className={
              admin
                ? "mt-1.5 h-9 w-full cursor-pointer rounded-lg border-0 bg-zinc-950 text-[13px] font-semibold text-white [-webkit-text-fill-color:#ffffff] hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                : "picker-solid mt-1.5 h-9 w-full cursor-pointer rounded-lg border-0 bg-[#f4f4f5] text-[13px] font-semibold text-[#081b62] [-webkit-text-fill-color:#081b62] hover:bg-[#ffffff] disabled:cursor-not-allowed disabled:opacity-40"
            }
          >
            {copy.done}
          </button>
        </div>,
        document.body,
      )}
    </div>
    </div>
  );
}