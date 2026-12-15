"use client";

import type { ReactNode } from "react";
import { vehicleByKey, type OfferedVehicle } from "@/lib/fleet/vehicles";
import { carsToPrice, customKmFromOffered } from "@/lib/pricing/booking";
import { formatCents, hasHighRateExtras, legSpansDays, lineDay, priceBooking, VAT_RATE, vatByRate, type DayKind, type Price, type RateOverrides, type Segment } from "@/lib/pricing/rates";
import { isCloseProtectionTier, type CloseProtectionRateOverrides } from "@/lib/pricing/close-protection";
import { extraName } from "@/lib/pricing/extras";
import { interpolate } from "@/lib/i18n/interpolate";
import type { Locale } from "@/lib/i18n/config";
import type { AddOnsCopy, BookingCopy } from "./copy";
import { pretty } from "./parts";
import type { Trip } from "./trip";

/** The website's bookings are at the standard rates, the portal's at the corporate rates. */
export const segmentOf = (variant: "public" | "portal"): Segment => (variant === "portal" ? "corporate" : "public");

export const dayLabel = (t: BookingCopy, day: DayKind) => (day === "sunday" ? t.rateSunday : day === "saturday" ? t.rateSaturday : t.rateWeekday);

/** Minutes the chauffeur waits at the trip's stops (a stop left blank is not sent, nor is its wait). */
export const tripWaitMinutes = (trip: Trip) => (trip.mode === "hourly" ? 0 : trip.stops.filter((s) => s.place.trim()).reduce((sum, s) => sum + s.wait, 0));

/** The trip's price by the rate card, as the server will work it out (lib/pricing/quote.ts), from the drive time the review fetched. */
export function tripPrice(
  trip: Trip,
  segment: Segment,
  driveSeconds: number | null,
  distanceMeters: number | null = null,
  // Kept for the callers; stop waiting is billed in full (the free waiting in Settings is at the pick-up)
  _includedWaitingMinutes = 15,
  minHours = 4,
  rateOverrides?: RateOverrides,
  offered?: readonly OfferedVehicle[],
  closeProtectionRates?: CloseProtectionRateOverrides,
): (Price & { suggested: boolean }) | null {
  if (!trip.at) return null;
  const { cars, suggested } = carsToPrice({ vehicles: trip.cars, vehicle: trip.vehicle, passengers: trip.pax, luggage: trip.bags }, offered);
  const customRates: Record<string, Partial<Record<DayKind, number>>> = {};
  if (offered) {
    for (const car of offered) {
      const r = segment === "corporate" ? car.corporateRates ?? car.rates : car.rates;
      if (r) customRates[car.key] = r;
    }
  }
  const hourly = trip.mode === "hourly";
  const price = priceBooking({
    segment,
    pickupAt: trip.at,
    hours: hourly && trip.hours !== "" ? trip.hours : null,
    driveSeconds: hourly ? null : driveSeconds,
    distanceMeters: hourly ? null : distanceMeters,
    // Each stop's wait is billed in full (the free waiting in Settings is at the pick-up, not at a stop)
    waitMinutes: hourly ? 0 : tripWaitMinutes(trip),
    minHours,
    cars,
    suggested,
    extras: trip.extras,
    closeProtection: trip.closeProtectionTier ?? null,
    closeProtectionRates,
    rateOverrides,
    customRates,
    customKm: customKmFromOffered(offered),
  });
  return price ? { ...price, suggested } : null;
}

/** The price on the review step: each car on each leg, the service fee, VAT and the total, with what the figure rests on. */
export function PriceBreakdown({
  price,
  names,
  pending,
  hourly,
  timed,
  copy: t,
  locale,
  vehicles,
}: {
  price: (Price & { suggested: boolean }) | null;
  /** The add-ons' names */
  names: AddOnsCopy;
  pending: boolean;
  hourly: boolean;
  /** Whether Google timed the drive (a transfer's hours rest on it) */
  timed: boolean;
  copy: BookingCopy;
  locale: Locale;
  vehicles?: readonly OfferedVehicle[];
}) {
  const carName = (key: string) => vehicles?.find((v) => v.key === key)?.name ?? vehicleByKey(key)?.name ?? key;
  const euro = (cents: number) => formatCents(cents, locale);
  if (pending) return <p className="m-0 text-[14px] text-ink-500">{t.pricePending}</p>;
  if (!price) return <p className="m-0 text-[14px] text-ink-700">{t.reviewPriceNote}</p>;

  // `divider` opens the 21% group with a line (the total has its own)
  const row = (key: string, label: ReactNode, value: ReactNode, strong = false, divider = false) => (
    <div
      key={key}
      className={`flex items-start justify-between gap-4 py-1 text-[14px] ${strong ? "border-0 border-t border-solid border-ink-150 pt-2 text-[16px] font-semibold" : divider ? "mt-1 border-0 border-t border-solid border-ink-150 pt-2" : ""}`}
    >
      <dt className={`min-w-0 flex-1 break-words ${strong ? "" : "text-ink-600"}`}>{label}</dt>
      <dd className="m-0 shrink-0 text-right whitespace-nowrap tabular-nums">{value}</dd>
    </div>
  );
  const legs = price.legs.length > 1;
  // VAT as an invoice groups it, each rate's lines together with a line between them (the client, 11 Nov 2026): the rides
  // and the flowers, then the 9% VAT; the other add-ons and the service fee, then the 21% VAT
  const vat = vatByRate(price);
  const extra = (line: NonNullable<Price["extras"]>[number], divider = false) => {
    const isCp = isCloseProtectionTier(line.key);
    const amountLabel = line.onRequest
      ? names.closeProtectionOnRequest
      : line.fromRate
        ? `${names.closeProtectionFromPrefix} ${euro(line.amount)}`
        : euro(line.amount);
    return row(
      `extra-${line.key}`,
      <span className="flex flex-col">
        <span className="text-ink-950">{extraName(names, line)}</span>
        {!isCp && (
          /* The trailer is billed by the hour over the rides: its hours, not a count and an item price */
          <span className="text-[12px]">{line.hours ? `${line.hours} h` : `${line.count} × ${euro(line.unit)}`}</span>
        )}
      </span>,
      amountLabel,
      false,
      divider,
    );
  };
  const lowExtras = (price.extras ?? []).filter((line) => line.vatRate === VAT_RATE);
  const highExtras = (price.extras ?? []).filter((line) => line.vatRate !== VAT_RATE);

  return (
    <div className="flex flex-col gap-3">
      <dl className="m-0 flex flex-col">
        {price.legs.flatMap((leg) => [
          ...(legs ? [<div key={`${leg.leg}-head`} className="pt-2 text-[12px] font-semibold tracking-[0.08em] text-ink-500 uppercase">{interpolate(leg.leg === "return" ? t.priceReturn : t.priceOutward, { date: pretty(leg.at, locale) })}</div>] : []),
          ...leg.lines.map((line) => {
            // A leg that runs into the weekend has a line per rate, each saying which rate it is
            const part = lineDay(leg, line);
            const hours = { hours: part.hours, rate: euro(line.rate) };
            return row(
              `${leg.leg}-${line.key}-${part.day}`,
              <span className="flex flex-col">
                <span className="text-ink-950">{`${line.count} × ${carName(line.key)}`}</span>
                <span className="text-[12px]">
                  {legSpansDays(leg) ? interpolate(t.priceLineHoursDay, { ...hours, day: dayLabel(t, part.day) }) : interpolate(t.priceLineHours, hours)}
                </span>
              </span>,
              euro(line.amount),
            );
          }),
          // Kilometres beyond each car's allowance (the 2027 card): "320 km × €1.75 · 280 km included"
          ...(leg.km?.lines ?? []).map((line) =>
            row(
              `${leg.leg}-${line.key}-km`,
              <span className="flex flex-col">
                <span className="text-ink-950">{interpolate(t.priceKmTitle, { car: `${line.count} × ${carName(line.key)}` })}</span>
                <span className="text-[12px]">{interpolate(t.priceKmLine, { extra: line.extra, rate: euro(line.rate), included: line.included, distance: leg.km!.distance })}</span>
              </span>,
              euro(line.amount),
            ),
          ),
        ])}
        {lowExtras.map((line) => extra(line))}
        {row("vat", t.priceVat, euro(vat.low))}
        {highExtras.map((line, i) => extra(line, i === 0))}
        {row("fee", t.priceServiceFee, euro(price.fee), false, highExtras.length === 0)}
        {vat.high ? row("feeVat", hasHighRateExtras(price) ? t.priceVatHigh : t.priceFeeVat, euro(vat.high)) : null}
        {row("total", t.priceTotal, price.exact ? euro(price.total) : interpolate(t.priceFrom, { price: euro(price.total) }), true)}
        {price.onRequest ? (
          <p className="mt-2 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-[12.5px] leading-[1.45] text-amber-950">
            {t.closeProtectionManualNote}
          </p>
        ) : null}
      </dl>
    </div>
  );
}