"use client";

import { useRef, useState } from "react";
import { FLEET, normalizeVehicleKey, type FleetVehicle } from "@/lib/fleet/vehicles";
import type { Locale } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import { displayHourly, formatCents, hoursByDay, MIN_HOURS, type DayKind } from "@/lib/pricing/rates";
import { VehicleDetails, type FleetDictionary } from "./booking/vehicle-details";

/** The words the carousel needs: the chat's own, and the booking form's for the car step (the section hands them over). */
export type CarsCopy = {
  label: string;
  choose: string;
  chosen: string;
  prev: string;
  next: string;
  /** "{car}, {number} of {total}" */
  slide: string;
  noPreference: string;
  /** "Up to {seats}" */
  seatsUpTo: string;
  /** "{price} / hour". The weekday public rate when the pick-up day is not known yet. */
  rate?: string;
  /** "{price} / hour · {day}" when the booking crosses midnight into another rate. */
  rateDay?: string;
  weekday?: string;
  saturday?: string;
  sunday?: string;
  /** "Photos and details of the {car}" */
  details: string;
  close: string;
};

export type CarOffer = { key: string; name: string; image?: string; seats?: number | null; fare?: string };

type ShownCar = {
  key: string;
  name: string;
  image?: string;
  seats: number | null;
  printed: FleetVehicle | null;
};

function shownCar(key: string, offers: readonly CarOffer[]): ShownCar {
  const normalized = normalizeVehicleKey(key) ?? key;
  const printed = FLEET.find((car) => car.key === normalized) ?? null;
  const offer = offers.find((item) => item.key === key || item.key === normalized);
  const raw = offer?.name?.trim() || printed?.name || "";
  const name = raw && raw.toLowerCase() !== key.toLowerCase()
    ? raw
    : printed?.name || key.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  return {
    key: printed?.key ?? offer?.key ?? normalized,
    name,
    image: offer?.image || printed?.images[0],
    seats: offer?.seats ?? printed?.specs?.passengers ?? null,
    printed,
  };
}

const Chevron = ({ direction }: { direction: "left" | "right" }) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d={direction === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
  </svg>
);

/**
 * The cars as a swipeable strip of pictures inside the chat: one car in view with the next peeking in, arrows and dots, and for
 * each car its seats, a button to choose it and one for its photos and answers (the dialog the booking flow uses). The last
 * slide is "no preference". Choosing is the visitor's own act; the chat turns it into their message and into the booking draft.
 */
export function CarCarousel({ keys, offers = [], selected, counts = {}, onChoose, onCount, onConfirm, confirmLabel, fewerLabel, moreLabel, copy, fleetDict, locale, at, hours, kindOfRide, recommendedKey, recommendedKeys, recommendedLabel }: {
  /** The cars on offer (the server leaves out the ones the team has switched off) */
  keys: string[];
  /** Live fleet cards from Admin Fleet, including cars that are not in the printed list. */
  offers?: readonly CarOffer[];
  /** The car chosen so far: a fleet key, or "advise" for no preference */
  selected: string | undefined;
  /** Quantity of each chosen car, matching the website booking form. */
  counts?: Record<string, number>;
  onChoose: (choice: string, name: string | null) => void;
  onCount?: (key: string, count: number) => void;
  onConfirm?: () => void;
  confirmLabel?: string;
  fewerLabel?: string;
  moreLabel?: string;
  copy: CarsCopy;
  fleetDict: FleetDictionary;
  locale: Locale;
  /** Pick-up, Dutch wall clock, so each car can show that day's hourly rate */
  at?: string;
  /** Booked hours. A transfer uses the two-hour minimum until its drive is timed. */
  hours?: number;
  /** One-way cards show the route fare. Hourly cards show the hourly rate. */
  kindOfRide?: "oneway" | "hourly";
  /** Fleet key of the car that fits this party and luggage. */
  recommendedKey?: string;
  /** Fleet keys of the cars that fit this party and luggage. */
  recommendedKeys?: readonly string[];
  /** Short badge, "Recommended" or "Aanbevolen". */
  recommendedLabel?: string;
}) {
  const recommendedSet = new Set([...(recommendedKeys ?? []), ...(recommendedKey ? [recommendedKey] : [])]);
  const cars = keys.map((key) => shownCar(key, offers));
  const slides = cars.length + 1;
  const track = useRef<HTMLUListElement>(null);
  const [index, setIndex] = useState(0);
  const [details, setDetails] = useState<FleetVehicle | null>(null);

  // Which slide is in view, worked out from how far the strip has scrolled
  const onScroll = () => {
    const el = track.current;
    const first = el?.firstElementChild as HTMLElement | null;
    if (!el || !first) return;
    const step = first.offsetWidth + 12;
    setIndex(Math.max(0, Math.min(slides - 1, Math.round(el.scrollLeft / step))));
  };

  const go = (to: number) => {
    const next = Math.max(0, Math.min(slides - 1, to));
    const el = track.current;
    const target = el?.children[next] as HTMLElement | undefined;
    if (!el || !target) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: target.offsetLeft - el.offsetLeft - (el.clientWidth - target.offsetWidth) / 2, behavior: reduce ? "auto" : "smooth" });
    setIndex(next);
  };

  const arrow = "grid size-8 shrink-0 cursor-pointer place-items-center rounded-full border border-ink-600 bg-ink-850 text-ink-200 transition-colors hover:border-ink-400 hover:text-white disabled:cursor-default disabled:opacity-30";
  // The public rate card, as the booking form's car step shows it: the weekday rate until a pick-up is known, then that
  // day's rate, and both rates when the hours run past midnight into another day.
  const booked = at ? hoursByDay(at, hours && hours > 0 ? Math.max(hours, MIN_HOURS) : MIN_HOURS) : [];
  const days: DayKind[] = booked.length > 0 ? [...new Set(booked.map((part) => part.day))] : ["weekday"];
  const split = days.length > 1;
  const dayName = (day: DayKind) => (day === "sunday" ? copy.sunday : day === "saturday" ? copy.saturday : copy.weekday);
  const rateText = (key: string) => {
    if (kindOfRide !== "hourly") {
      const offer = offers.find((item) => item.key === key || item.key === (normalizeVehicleKey(key) ?? key));
      return offer?.fare?.trim() || null;
    }
    if (!copy.rate) return null;
    const parts = days.flatMap((day) => {
      const rate = displayHourly(key, "public", day);
      if (rate === null) return [];
      const price = formatCents(rate, locale);
      const named = split && copy.rateDay && dayName(day);
      return [named ? interpolate(copy.rateDay!, { price, day: dayName(day)! }) : interpolate(copy.rate!, { price })];
    });
    return parts.length > 0 ? parts.join(" · ") : null;
  };

  return (
    <section aria-roledescription="carousel" aria-label={copy.label} className="mt-3 w-full min-w-0">
      <ul
        ref={track}
        onScroll={onScroll}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          go(index + (e.key === "ArrowRight" ? 1 : -1));
        }}
        className="m-0 flex w-full list-none snap-x snap-mandatory gap-3 overflow-x-auto p-0 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {cars.map((car, i) => {
          const count = counts[car.key] ?? 0;
          const isChosen = count > 0 || selected === car.key;
          const recommended = recommendedSet.has(car.key);
          const seats = car.seats;
          const rate = rateText(car.key);
          return (
            <li
              key={car.key}
              role="group"
              aria-roledescription="slide"
              aria-label={interpolate(copy.slide, { car: car.name, number: i + 1, total: slides })}
              className={`w-[82%] shrink-0 snap-center overflow-hidden rounded-2xl border bg-ink-850 ${recommended ? "border-amber-300 ring-2 ring-amber-300/80" : isChosen ? "border-white" : "border-ink-700"}`}
            >
              <div className="relative aspect-[16/10] w-full overflow-hidden bg-ink-900">
                {car.image ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a small cover photo from /public, as in the booking flow's car step
                  <img src={car.image} alt="" loading="eager" decoding="async" draggable={false} className="h-full w-full object-contain" />
                ) : (
                  <span className="grid h-full place-items-center px-4 text-center text-sm font-semibold text-white">{car.name}</span>
                )}
                {recommended && recommendedLabel ? (
                  <span className="absolute top-2.5 left-2.5 rounded-full bg-amber-300 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-ink-950 uppercase">
                    {recommendedLabel}
                  </span>
                ) : null}
                {car.printed ? (
                <button
                  type="button"
                  onClick={() => setDetails(car.printed)}
                  aria-label={interpolate(copy.details, { car: car.name })}
                  className="absolute top-2.5 right-2.5 grid size-9 cursor-pointer place-items-center rounded-full border-0 bg-white/90 text-ink-950 shadow-sm hover:bg-white"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 11v6M12 7.5v.5" />
                  </svg>
                </button>
                ) : null}
              </div>
              <div className="flex flex-col gap-2.5 p-3.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[14px] font-semibold text-white">{car.name}</span>
                  {seats !== null && <span className="text-[12px] whitespace-nowrap text-ink-400">{interpolate(copy.seatsUpTo, { seats })}</span>}
                </div>
                {rate && <span className="text-[13px] font-medium text-white tabular-nums">{rate}</span>}
                {car.printed?.specs?.highlights?.[locale] && (
                  <span className="text-[12px] leading-5 text-ink-300">{car.printed.specs.highlights[locale].join(" · ")}</span>
                )}
                {isChosen && onCount ? (
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      aria-label={`${fewerLabel ?? "Fewer"} ${car.name}`}
                      onClick={() => onCount(car.key, Math.max(0, count - 1))}
                      className="grid size-9 cursor-pointer place-items-center rounded-full border border-white/40 bg-transparent text-white"
                    >
                      −
                    </button>
                    <output className="text-sm font-semibold text-white tabular-nums">{count}</output>
                    <button
                      type="button"
                      aria-label={`${moreLabel ?? "More"} ${car.name}`}
                      disabled={count >= 5}
                      onClick={() => onCount(car.key, count + 1)}
                      className="grid size-9 cursor-pointer place-items-center rounded-full border border-white/40 bg-transparent text-white disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-pressed={isChosen}
                    onClick={() => (onCount ? onCount(car.key, 1) : onChoose(car.key, car.name))}
                    className={`cursor-pointer rounded-xl px-3.5 py-2 text-[13px] font-semibold transition-opacity ${isChosen ? "border border-white bg-transparent text-white" : "border-0 bg-white text-ink-950 hover:opacity-90"}`}
                  >
                    {isChosen ? `✓ ${copy.chosen}` : copy.choose}
                  </button>
                )}
              </div>
            </li>
          );
        })}
        <li
          role="group"
          aria-roledescription="slide"
          aria-label={interpolate(copy.slide, { car: copy.noPreference, number: slides, total: slides })}
          className={`flex w-[82%] shrink-0 snap-center flex-col rounded-2xl border border-dashed bg-ink-900 ${selected === "advise" ? "border-white" : "border-ink-600"}`}
        >
          <div className="flex flex-1 items-center justify-center px-4 py-8 text-center">
            <span className="text-sm font-semibold text-white">{copy.noPreference}</span>
          </div>
          <div className="p-3.5">
            <button
              type="button"
              aria-pressed={selected === "advise"}
              onClick={() => onChoose("advise", null)}
              className={`w-full cursor-pointer rounded-xl px-3.5 py-2 text-[13px] font-semibold transition-opacity ${selected === "advise" ? "border border-white bg-transparent text-white" : "border-0 bg-white text-ink-950 hover:opacity-90"}`}
            >
              {selected === "advise" ? `✓ ${copy.noPreference}` : copy.noPreference}
            </button>
          </div>
        </li>
      </ul>

      <div className="mt-1 flex items-center justify-center gap-3">
        <button type="button" onClick={() => go(index - 1)} disabled={index === 0} aria-label={copy.prev} className={arrow}>
          <Chevron direction="left" />
        </button>
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {Array.from({ length: slides }, (_, i) => (
            <span key={i} className={`size-1.5 rounded-full ${i === index ? "bg-white" : "bg-ink-600"}`} />
          ))}
        </div>
        <button type="button" onClick={() => go(index + 1)} disabled={index === slides - 1} aria-label={copy.next} className={arrow}>
          <Chevron direction="right" />
        </button>
      </div>

      {onConfirm && Object.values(counts).some((count) => count > 0) ? (
        <button
          type="button"
          onClick={onConfirm}
          className="mt-3 w-full cursor-pointer rounded-xl border-0 bg-white px-3.5 py-2 text-[13px] font-semibold text-ink-950"
        >
          {confirmLabel ?? copy.chosen}
        </button>
      ) : null}

      <VehicleDetails vehicle={details} onClose={() => setDetails(null)} fleetDict={fleetDict} locale={locale} closeLabel={copy.close} />
    </section>
  );
}
