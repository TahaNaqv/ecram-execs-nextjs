"use client";

import { startTransition, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { DateTimeCopy } from "@/components/date-time-field";
import { mapFrameSrc, type RouteMapLinks } from "@/lib/fleet/map";
import { bagCapacity, carsTowTrailer, FLEET, LARGEST_CAR_SEATS, normalizeVehicleKey, suggestVehicle, vehicleByKey, type FleetVehicle, type OfferedVehicle, type VehicleKey } from "@/lib/fleet/vehicles";
import { interpolate } from "@/lib/i18n/interpolate";
import type { Locale } from "@/lib/i18n/config";
import { receiptLineItems, type ReceiptLine } from "@/lib/pricing/receipt-lines";
import { amsterdamDay, checkoutSettlement, type CheckoutSettlement } from "@/lib/payments/schedule";
import { customerHourly, displayHourly, formatCents, hoursByDay, kmPerHour, MIN_HOURS, type Price, type Segment, SERVICE_FEE_CENTS } from "@/lib/pricing/rates";
import { EXTRAS, extraName, TRAILER_KEY, TRAILER_SUITCASES } from "@/lib/pricing/extras";
import { labelledRoute } from "@/lib/quotes/route-labels";
import { cleanPhoneInput, PASTE_MAX } from "@/lib/phone";
import { VehicleGallery, type GalleryCopy } from "../vehicle-gallery";
import { isBeforeLead, isBeyondHorizon, MIN_PICKUP_LEAD_MINUTES } from "@/lib/time/amsterdam";
import { wallMinutes } from "@/lib/fleet/schedule";
import { netherlandsNow, type AddOnsCopy, type BookingCopy, type TripMessages } from "./copy";
import { guestsText, luggageLine, partyLine } from "./guests-picker";
import { JourneyBar } from "./journey-bar";
import { carsCapacityProblem, involvesAirport, isTripReady, MAX_PER_CAR, normalizeTrip, pickupAtAirport, tripFields, type Trip } from "./trip";
import { CountryCode } from "./country-code";
import { Check, pretty, SeatIcon } from "./parts";
import { dayLabel, segmentOf } from "./price";
import { CarMixPreview, convoySentence, previewCars, ReviewStep, RouteOutline, selectionLabel } from "./review-step";
import { buildReceiptPdf, downloadReceiptPdf } from "./receipt-pdf";
import { bookingsSent } from "./sent";
import { VehicleDetails, type FleetDictionary } from "./vehicle-details";
import { dropPayTab, holdPayTab } from "./pay-tab";
import { ExtrasStep } from "./extras-step";

/** Collection, each intermediate stop, then destination. An hourly trip is the collection and the hours. */
function numberedStops(trip: Trip, t: BookingCopy, shorten = false): string[] {
  const label = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return "";
    return shorten ? trimmed.split(",")[0].trim() : trimmed;
  };
  const labels = { collection: t.reviewPickup, destination: t.reviewDropoff, stop: t.reviewStop };
  if (trip.mode === "hourly") {
    const from = label(trip.from.text);
    return [from ? `${t.reviewPickup}: ${from}` : "", trip.hours === "" ? "" : interpolate(t.asDirected, { hours: trip.hours })].filter(Boolean);
  }
  const places = [
    label(trip.from.text),
    ...trip.stops
      .filter((s) => s.place.trim())
      .map((s) => {
        const name = label(s.place);
        return s.wait ? `${name} (${interpolate(t.waitMinutes, { minutes: s.wait })})` : name;
      }),
    label(trip.to.text),
  ];
  return labelledRoute(places, labels);
}

export type BookingStep = "journey" | "car" | "extras" | "details" | "review";
export type BookingResult = {
  pending: boolean;
  message: string | null;
  fieldErrors: Partial<Record<string, string>>;
};
export type { OfferedVehicle };
export type DetailDefaults = {
  notes?: string;
  passengerName?: string;
  passengerPhone?: { country: string; number: string };
  entity?: string;
  entityKvk?: string;
};

const JOURNEY_FIELDS = ["collection", "destination", "pickupAt", "durationHours", "flightNumber", "passengers", "luggage", "service"];
const CAR_FIELDS = ["vehicle"];
const EXTRAS_FIELDS = ["extras"];
const DETAILS_FIELDS = ["name", "email", "phone", "phoneCountry", "passengerName", "passengerPhone", "passengerPhoneCountry", "entity", "entityKvk", "notes"];

export type DetailsEntry = { who: "me" | "other"; purpose: "business" | "private"; fields: [string, string][] };

const PASSENGER_FIELDS = ["passengerName", "passengerPhone", "passengerPhoneCountry"];
/** The details step's tick boxes (close protection, newsletter). */
const TICK_BOXES = ["closeProtection", "marketingConsent"];
const COMPANY_FIELDS = ["entity", "entityKvk"];

export function sentFields(entry: DetailsEntry, _variant: "public" | "portal"): [string, string][] {
  return entry.fields.filter(
    ([k]) => !(entry.who === "me" && PASSENGER_FIELDS.includes(k)) && !(entry.purpose === "private" && COMPANY_FIELDS.includes(k)),
  );
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DRAFT_STEPS: BookingStep[] = ["journey", "car", "extras", "details", "review"];

type BookingDraft = { sent: number; step: BookingStep; trip: Trip; draft: Trip; entered: DetailsEntry | null };

const DRAFT_PREFIX = "ee-booking-draft:";
const draftKey = (scope: string) => `${DRAFT_PREFIX}${scope}`;

/** Drop a saved wizard. With no scope, every booking draft in this tab goes. */
export function clearBookingDraft(scope?: string) {
  try {
    const prefix = scope ? draftKey(scope) : DRAFT_PREFIX;
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) sessionStorage.removeItem(key);
  } catch {
    // storage blocked: the in-memory reset still starts the wizard again
  }
}

/** Collection, destination, date, guests, luggage and the hourly/transfer shape. A new landing-page search replaces these. */
function journeyCore(trip: Trip): string {
  return [
    trip.mode,
    trip.from.text.trim(),
    trip.to.text.trim(),
    trip.at,
    String(trip.hours),
    String(trip.pax),
    String(trip.bags),
    trip.guestsSet ? "1" : "0",
    trip.stops.map((stop) => `${stop.place.trim()}|${stop.wait}`).join(";"),
  ].join("\n");
}

const searchSupplied = (trip: Trip) => Boolean(trip.from.text.trim() || trip.to.text.trim() || trip.at);

/** Date, route or duration changed, so the quote (and the car step) has to be confirmed again. */
function routeOrWhenChanged(before: Trip, after: Trip): boolean {
  const place = (p: Trip["from"]) => p.text.trim();
  const stops = (trip: Trip) => trip.stops.map((stop) => `${stop.place.trim()}|${stop.wait}`).join(";");
  return (
    before.mode !== after.mode ||
    place(before.from) !== place(after.from) ||
    place(before.to) !== place(after.to) ||
    before.at !== after.at ||
    String(before.hours) !== String(after.hours) ||
    stops(before) !== stops(after)
  );
}

const isTrip = (value: unknown): value is Trip => {
  if (!value || typeof value !== "object") return false;
  const trip = value as Trip;
  return (trip.mode === "oneway" || trip.mode === "hourly") && !!trip.from && typeof trip.from.text === "string" && !!trip.to && Array.isArray(trip.stops) && Array.isArray(trip.cars);
};

const readDraft = (scope: string): BookingDraft | null => {
  const key = draftKey(scope);
  const legacy = `${DRAFT_PREFIX}${window.location.pathname}${window.location.search}`;
  try {
    const raw = sessionStorage.getItem(key) ?? sessionStorage.getItem(legacy);
    if (!raw) return null;
    let data: BookingDraft;
    try {
      data = JSON.parse(raw) as BookingDraft;
    } catch {
      sessionStorage.removeItem(key);
      return null;
    }
    if (data.sent !== bookingsSent()) {
      sessionStorage.removeItem(key);
      return null;
    }
    if (!DRAFT_STEPS.includes(data.step) || !isTrip(data.trip) || !isTrip(data.draft)) return null;
    const entered = data.entered;
    if (entered != null) {
      if (entered.who !== "me" && entered.who !== "other") return null;
      if (entered.purpose !== "business" && entered.purpose !== "private") return null;
      if (!Array.isArray(entered.fields)) return null;
      entered.fields = entered.fields.map((pair) => [String(pair?.[0] ?? ""), String(pair?.[1] ?? "")] as [string, string]);
    }
    if (data.step === "review" && !entered) return null;
    data.trip = normalizeTrip(data.trip);
    data.draft = normalizeTrip(data.draft);
    return data;
  } catch {
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* ignore */
    }
    return null;
  }
};

const ArrowLeft = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M15 6l-6 6 6 6" />
  </svg>
);
const ArrowRight = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

export function BookingFlow({
  variant,
  locale,
  copy: t,
  addOns,
  dateTimeCopy,
  messages,
  fleetDict,
  vehicleAdvise,
  vehicles: offered,
  initialTrip: givenTrip,
  initialStep,
  result,
  submit,
  booker,
  defaultPhone,
  defaults,
  privacyHref,
  cancelHref,
  notice,
  lockedNotice,
  /** Set once a booking has been sent. The wizard drops that trip and returns to Journey. */
  sealedHref,
  payOnline = false,
  payInNewTab = false,
  sentPayment = null,
  persistKey,
  leadMinutes = MIN_PICKUP_LEAD_MINUTES,
  leadError,
}: {
  /** Online payment is on: the booking is paid at booking (the client's rules of 15 Nov 2026) */
  payOnline?: boolean;
  /** The website's Book and pay: Mollie opens in a tab of its own, opened at the click (pay-tab.ts). */
  payInNewTab?: boolean;
  variant: "public" | "portal";
  locale: Locale;
  copy: BookingCopy;
  /** The add-ons' names and notes */
  addOns: AddOnsCopy;
  dateTimeCopy: DateTimeCopy;
  messages: TripMessages;
  fleetDict: FleetDictionary;
  vehicleAdvise: string;
  vehicles: OfferedVehicle[];
  initialTrip: Trip;
  initialStep: BookingStep;
  result: BookingResult;
  submit: (data: FormData) => void;
  booker?: { name: string; email: string; companyName?: string | null };
  defaultPhone?: { country: string; number: string };
  defaults?: DetailDefaults;
  privacyHref?: string;
  cancelHref?: string;
  notice?: string;
  lockedNotice?: ReactNode;
  sealedHref?: string | null;
  /** Book and pay finished: stay on Review your booking and follow the Mollie tab. */
  sentPayment?: { reference: string; checkoutUrl: string | null; guestKey: string | null; popupBlocked?: boolean } | null;
  /** Same key in both languages, so switching EN/NL keeps the trip the visitor already entered. */
  persistKey: string;
  /** Minutes of notice from Settings → Booking rules. */
  leadMinutes?: number;
  leadError?: string;
}) {
  // A model coming soon (the client, 27 Nov 2026: the VLE 300 until Q2 2027) is shown greyed out and never chosen,
  // recommended or carried in from a link
  const vehicles = offered.filter((v) => !v.expected);
  const soonCars = offered.filter((v) => v.expected);
  const initialTrip = withoutCars(givenTrip, soonCars);
  const [trip, setTrip] = useState<Trip>(initialTrip);
  const [draft, setDraft] = useState<Trip>(initialTrip);
  const [journeyEdit, setJourneyEdit] = useState(0);
  const [editingJourney, setEditingJourney] = useState(false);
  const [returnTo, setReturnTo] = useState<BookingStep | null>(null);
  const [carNotice, setCarNotice] = useState<string | null>(null);
  const [step, setStep] = useState<BookingStep>(initialStep);
  const [entered, setEntered] = useState<DetailsEntry | null>(null);
  const [details, setDetails] = useState<FleetVehicle | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focused = useRef<BookingStep>(initialStep);

  useEffect(() => {
    if (focused.current === step) return;
    focused.current = step;
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest("section")?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [step]);

  const [ready, setReady] = useState(false);
  const seed = useRef(initialTrip);
  const sealed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!sealedHref || sealed.current === sealedHref) return;
    sealed.current = sealedHref;
    clearBookingDraft(persistKey);
    setTrip(seed.current);
    setDraft(seed.current);
    setEntered(null);
    setStep("journey");
    setJourneyEdit((n) => n + 1);
    focused.current = "journey";
  }, [sealedHref, persistKey]);
  useEffect(() => {
    if (sealedHref) {
      clearBookingDraft(persistKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setReady(true);
      return;
    }
    const saved = readDraft(persistKey);
    if (saved && searchSupplied(initialTrip) && journeyCore(saved.trip) !== journeyCore(initialTrip)) {
      const fresh = { ...initialTrip, vehicle: "", cars: [], extras: [] };
      setTrip(fresh);
      setDraft(fresh);
      setEntered(null);
      setStep(initialStep);
      setCarNotice(null);
      setJourneyEdit((n) => n + 1);
      focused.current = initialStep;
    } else if (saved) {
      setTrip(saved.trip);
      setDraft(saved.draft);
      setEntered(saved.entered);
      setStep(saved.step);
      setJourneyEdit((n) => n + 1);
      focused.current = saved.step;
    }
    setReady(true);
  }, [sealedHref, persistKey]);
  useEffect(() => {
    // A send in flight, or one that has already gone, must not write the review step back. That saved step is what a second submit sends again.
    if (!ready || sealedHref || result.pending) return;
    try {
      const saved: BookingDraft = { sent: bookingsSent(), step, trip, draft, entered };
      sessionStorage.setItem(draftKey(persistKey), JSON.stringify(saved));
    } catch {}
  }, [ready, sealedHref, result.pending, step, trip, draft, entered, persistKey]);
  const go = setStep;


  const errorKeys = Object.keys(result.fieldErrors);
  const [answered, setAnswered] = useState(result.fieldErrors);
  if (answered !== result.fieldErrors) {
    setAnswered(result.fieldErrors);
    // Send for review must stay on Review when the server refuses: show the error there.
    // Jumping earlier was wiping the review step and looking like an edit loop.
    if (step !== "review" && errorKeys.length > 0) {
      if (errorKeys.some((k) => JOURNEY_FIELDS.includes(k))) setStep("journey");
      else if (errorKeys.some((k) => CAR_FIELDS.includes(k))) setStep("car");
      else if (errorKeys.some((k) => EXTRAS_FIELDS.includes(k))) setStep("extras");
      else if (errorKeys.some((k) => DETAILS_FIELDS.includes(k))) setStep("details");
    }
  }
  const pickupLive = draft.at.trim();
  const pickupOk = wallMinutes(pickupLive) !== null && !isBeforeLead(pickupLive, netherlandsNow(), leadMinutes) && !isBeyondHorizon(pickupLive, netherlandsNow());
  const journeyErrors = errorKeys
    .filter((k) => JOURNEY_FIELDS.includes(k) && !(k === "pickupAt" && pickupOk))
    .map((k) => result.fieldErrors[k]);

  const chosen = vehicleByKey(trip.vehicle);
  const steps: [BookingStep, string][] = [["journey", t.stepJourney], ["car", t.stepCar], ["extras", t.stepExtras], ["details", t.stepDetails], ["review", t.stepReview]];
  const stepIndex = steps.findIndex(([s]) => s === step);
  const showJourney = () => {
    setDraft(trip);
    setReturnTo(step === "journey" ? null : step);
    setJourneyEdit((n) => n + 1);
    setEditingJourney(true);
    go("journey");
  };
  const editJourney = () => showJourney();

  const canCancelToCar =
    editingJourney ||
    startsAtCar(trip) ||
    trip.cars.length > 0 ||
    Boolean(trip.vehicle && trip.vehicle !== "") ||
    Boolean(trip.from?.text && (trip.to?.text || trip.hours !== ""));

  const handleCancelJourney = () => {
    const origin = returnTo;
    setDraft(trip);
    setReturnTo(null);
    setEditingJourney(false);
    setCarNotice(null);
    go(origin && origin !== "journey" ? origin : "car");
  };

  if (!ready) return null;

  return (
    <div className="flex w-full flex-col gap-6">
      {notice && <p className="m-0 rounded-xl bg-ink-100 px-4 py-3 text-[14px] text-ink-800">{notice}</p>}

      <div className="flex flex-col gap-3">
        <ol
          aria-label={t.progress}
          className="m-0 grid w-full list-none grid-cols-5 gap-2 p-0 text-[12px] text-ink-600 sm:gap-3"
        >
          {steps.map(([s, label], i) => (
            <li key={s} aria-current={s === step ? "step" : undefined} className={`flex min-w-0 flex-col gap-1.5 ${s === step ? "ee-mark font-semibold text-ink-950" : ""}`}>
              <span aria-hidden="true" className={`h-1 rounded-full ${i <= stepIndex ? "ee-mark-bar bg-ink-950" : "bg-ink-225"}`} />
              <span className="truncate max-sm:sr-only">{label}</span>
            </li>
          ))}
        </ol>
      </div>

      {step === "journey" && (
        <section aria-labelledby="booking-journey" className="scroll-mt-6">
          <h2 id="booking-journey" ref={heading} tabIndex={-1} className="m-0 font-serif text-[clamp(32px,4vw,44px)] leading-[1.05] font-normal outline-none">
            {t.heading}
          </h2>
          <p className="m-0 mt-2 mb-6 text-[15px] text-ink-600">{t.journeyIntro}</p>
          {journeyErrors.length > 0 && (
            <p role="alert" className="journey-alert m-0 mb-4 rounded-xl bg-[#fef3f2] px-4 py-3 text-[14px] text-[#7f1d1d]">
              {journeyErrors.join(" ")}
            </p>
          )}
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
            <JourneyBar
              key={journeyEdit}
              locale={locale}
              copy={t}
              dateTimeCopy={dateTimeCopy}
              messages={messages}
              tone="light"
              layout="stacked"
              initial={draft}
              leadMinutes={leadMinutes}
              leadError={leadError}
              cancelHref={canCancelToCar ? undefined : cancelHref}
              onCancel={canCancelToCar ? handleCancelJourney : undefined}
              onTripChange={setDraft}
              onDone={(next) => {
                const origin = returnTo;
                const requote = routeOrWhenChanged(trip, next);
                const chosenCars = next.cars.length > 0 ? next.cars : next.vehicle && next.vehicle !== "advise" ? [{ key: next.vehicle, count: 1 }] : [];
                const fit = carsCapacityProblem(chosenCars, next.pax, next.bags);
                const capacity = fit.passengers || fit.luggage;
                setTrip(next);
                setDraft(next);
                setReturnTo(null);
                setEditingJourney(false);
                if (origin && origin !== "journey" && (requote || capacity)) {
                  setCarNotice(capacity && !requote ? t.carNoticeCapacity : t.carNoticeRequote);
                  go("car");
                  return;
                }
                if (origin && origin !== "journey" && origin !== "car") {
                  setCarNotice(null);
                  go(origin);
                  return;
                }
                setCarNotice(null);
                go("car");
              }}
            />
            <RouteOutline trip={draft} copy={t} locale={locale} />
          </div>
        </section>
      )}

      {step === "car" && (
        <CarStep
          headingRef={heading}
          trip={trip}
          segment={segmentOf(variant)}
          locale={locale}
          vehicles={vehicles}
          soon={soonCars}
          copy={t}
          error={result.fieldErrors.vehicle}
          notice={carNotice}
          onDetails={setDetails}
          onCars={(key, count) => setTrip((current) => {
            const next = withCarCount(current, key, count);
            if (current.pax <= 7) return next;
            const solo = new Set(FLEET.filter((vehicle) => (vehicle.specs?.passengers ?? 0) >= current.pax).map((vehicle) => vehicle.key));
            if (solo.size === 0) return next;
            const cars = next.cars.filter((car) => solo.has(normalizeVehicleKey(car.key) ?? car.key));
            return normalizeTrip({ ...next, cars, vehicle: cars[0]?.key ?? "" });
          })}
          onAdvise={() => setTrip((current) => normalizeTrip({ ...current, cars: [], vehicle: current.vehicle === "advise" ? "" : "advise" }))}
          names={addOns}
          onTrailer={(on) =>
            setTrip((current) =>
              normalizeTrip({ ...current, extras: on ? [...current.extras.filter((e) => e.key !== TRAILER_KEY), { key: TRAILER_KEY, count: 1 }] : current.extras.filter((e) => e.key !== TRAILER_KEY) }),
            )
          }
          onBack={editJourney}
          onNext={() => {
            let next = trip;
            const solo = FLEET.filter((vehicle) => (vehicle.specs?.passengers ?? 0) >= trip.pax);
            const kept = trip.pax > 7 && solo.length > 0 ? trip.cars.filter((car) => solo.some((vehicle) => vehicle.key === (normalizeVehicleKey(car.key) ?? car.key))) : trip.cars;
            if (kept.length > 0) next = { ...trip, cars: kept, vehicle: kept[0].key };
            else if (trip.vehicle !== "advise") {
              if (trip.pax > LARGEST_CAR_SEATS) next = { ...trip, vehicle: "advise" };
              else {
                const pick = suggestVehicle(vehicles, { pax: trip.pax, bags: trip.bags });
                next = pick ? { ...trip, vehicle: pick.key, cars: [{ key: pick.key, count: 1 }] } : { ...trip, vehicle: "advise" };
              }
            }
            setTrip(next);
            setCarNotice(null);
            go("extras");
          }}
        />
      )}

      {step === "extras" && (
        <ExtrasStep
          headingRef={heading}
          extras={trip.extras}
          locale={locale}
          segment={segmentOf(variant)}
          trailerBlocked={trailerBlockReason(trip, t)}
          copy={t}
          names={addOns}
          onChange={(extras) => setTrip((current) => normalizeTrip({ ...current, extras }))}
          onBack={() => go("car")}
          onNext={() => go("details")}
        />
      )}

      {step === "details" && (
        <DetailsStep
          headingRef={heading}
          variant={variant}
          trip={trip}
          copy={t}
          locale={locale}
          chosen={chosen}
          vehicleAdvise={vehicleAdvise}
          result={result}
          booker={booker}
          defaultPhone={defaultPhone}
          defaults={defaults}
          privacyHref={privacyHref}
          entered={entered}
          messages={messages}
          gallery={galleryCopy(fleetDict)}
          vehicles={vehicles}
          onDraft={setEntered}
          onBack={() => go("extras")}
          onReview={(entry) => {
            setEntered(entry);
            go("review");
          }}
        />
      )}

      {step === "review" && entered && (
        <ReviewStep
          headingRef={heading}
          variant={variant}
          trip={trip}
          entered={entered}
          copy={t}
          addOns={addOns}
          locale={locale}
          chosen={chosen}
          vehicleAdvise={vehicleAdvise}
          result={result}
          booker={booker}
          lockedNotice={lockedNotice}
          gallery={galleryCopy(fleetDict)}
          vehicles={vehicles}
          messages={messages}
          dateTimeCopy={dateTimeCopy}
          leadMinutes={leadMinutes}
          leadError={leadError}
          onUpdateTrip={(next) => {
            setTrip(next);
            setDraft(next);
          }}
          onUpdateDetails={setEntered}
          onEdit={(next) => (next === "journey" ? showJourney() : go(next))}
          payOnline={payOnline}
          sentPayment={sentPayment}
          onSend={(quoted, shown) => {
            if (sealedHref && sealed.current !== sealedHref) return;
            try {
              // Still inside the click: the only moment a browser lets this page open Mollie's tab
              if (payInNewTab && shown?.payNow) holdPayTab(t.payTabOpening);
              rememberRideReceipt(buildRideReceipt({ trip, entered, booker, quoted, copy: t, addOns, locale }));
              const data = new FormData();
              for (const [k, v] of sentFields(entered, variant)) data.append(k, v);
              for (const [k, v] of tripFields(trip, entered.purpose)) data.append(k, v);
              data.set("locale", locale);
              // Only reached with the terms ticked: the server records the agreement with the payment at booking, if the
              // plan and total it works out are the ones shown here
              data.set("consent", "1");
              if (shown) {
                data.set("consentPlan", shown.plan);
                data.set("consentTotal", String(shown.totalCents));
              }
              startTransition(() => submit(data));
            } catch (err) {
              console.error("[booking] send for review failed before submit", err);
              dropPayTab();
            }
          }}
        />
      )}

      <VehicleDetails vehicle={details} onClose={() => setDetails(null)} fleetDict={fleetDict} locale={locale} closeLabel={fleetDict.galleryClose} />
    </div>
  );
}

function galleryCopy(t: FleetDictionary): GalleryCopy {
  return {
    label: t.galleryLabel,
    prev: t.galleryPrev,
    next: t.galleryNext,
    enlarge: t.galleryEnlarge,
    close: t.galleryClose,
    counter: t.galleryCounter,
    lightbox: t.galleryLightbox,
  };
}

/** The trip with this many of one car, the other cars kept. Choosing a car is choosing yourself, so "let us choose" goes. */
function withCarCount(trip: Trip, key: string, count: number): Trip {
  const others = trip.cars.filter((c) => c.key !== key);
  const cars = count > 0 ? [...others, { key, count: Math.min(MAX_PER_CAR, count) }] : others;
  return normalizeTrip({ ...trip, cars, vehicle: cars.length > 0 ? cars[0].key : "" });
}

/** Why the luggage trailer cannot be added yet, or null when it can: no car chosen, or only cars without a tow bar */
function trailerBlockReason(trip: Trip, t: { trailerNeedsCar: string; trailerNoTow: string }): string | null {
  if (trip.vehicle === "advise" && trip.cars.length === 0) return null;
  const keys = trip.cars.length > 0 ? trip.cars.map((c) => c.key) : trip.vehicle ? [trip.vehicle] : [];
  if (keys.length === 0) return t.trailerNeedsCar;
  return carsTowTrailer(keys) ? null : t.trailerNoTow;
}

/** The trip without any car that cannot be booked (a model coming soon). */
function withoutCars(trip: Trip, notBookable: OfferedVehicle[]): Trip {
  if (notBookable.length === 0) return trip;
  const keys = new Set(notBookable.map((v) => normalizeVehicleKey(v.key) ?? v.key));
  const blocked = (key: string) => keys.has(normalizeVehicleKey(key) ?? key);
  if (!blocked(trip.vehicle) && !trip.cars.some((car) => blocked(car.key))) return trip;
  return { ...trip, vehicle: blocked(trip.vehicle) ? "" : trip.vehicle, cars: trip.cars.filter((car) => !blocked(car.key)) };
}

function CarStep({ headingRef, trip, segment, locale, vehicles, soon, copy: t, names, error, notice, onDetails, onCars, onAdvise, onTrailer, onBack, onNext }: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  trip: Trip;
  /** The add-ons' words: the luggage trailer is offered here too, beside the cars */
  names: AddOnsCopy;
  onTrailer: (on: boolean) => void;
  segment: Segment;
  locale: Locale;
  vehicles: OfferedVehicle[];
  /** Shown greyed out with when they are expected, not choosable */
  soon: OfferedVehicle[];
  copy: BookingCopy;
  error?: string;
  notice?: string | null;
  onDetails: (v: FleetVehicle) => void;
  onCars: (key: string, count: number) => void;
  onAdvise: () => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const cars = vehicles.flatMap((offer) => {
    const known = FLEET.find((vehicle) => vehicle.key === normalizeVehicleKey(offer.key));
    if (known) {
      return [{
        vehicle: { ...known, images: offer.images?.length ? offer.images : known.images },
        seats: offer.seats ?? known.specs?.passengers ?? null,
        bags: offer.bags ?? bagCapacity(known),
        rates: null as OfferedVehicle["rates"],
      }];
    }
    if (!offer.name) return [];
    const seats = offer.seats ?? null;
    return [{
      vehicle: {
        key: offer.key,
        name: offer.name,
        images: offer.images ?? [],
        drivetrain: "bev" as const,
        specs: seats
          ? {
              passengers: seats,
              rangeKm: 0,
              rangeStandard: "WLTP" as const,
              luggage: offer.bags
                ? { en: `Up to ${offer.bags} large suitcases.`, nl: `Tot ${offer.bags} grote koffers.` }
                : undefined,
              amenities: [],
              verified: { status: "draft" as const, source: "Fleet register", url: "", checkedOn: "", by: "admin" },
            }
          : undefined,
      },
      seats,
      bags: offer.bags ?? seats ?? 1,
      rates: offer.rates ?? null,
    }];
  });
  const party = guestsText(t, trip.pax);
  const totalCars = trip.cars.reduce((n, c) => n + c.count, 0);
  const advise = trip.vehicle === "advise" && trip.cars.length === 0;
  // A party the smaller cars cannot seat in one vehicle is offered only the cars that can, so 16 guests land on the eSprinter.
  const soloCars = cars.filter((car) => (car.seats ?? 0) >= trip.pax);
  const offeredCars = trip.pax > 7 && soloCars.length > 0 ? soloCars : cars;
  const recommendation = suggestVehicle(offeredCars.map((c) => c.vehicle), { pax: trip.pax, bags: trip.bags });
  // The days the booking is billed at: an hourly booking's own hours, a transfer's two-hour minimum (its drive is timed
  // on the review). Past midnight into the weekend the next day's rate applies, so both rates are shown.
  const days = trip.at ? hoursByDay(trip.at, trip.mode === "hourly" && trip.hours !== "" ? trip.hours : MIN_HOURS).map((part) => part.day) : [];
  const split = days.length > 1;
  const rateOf = (key: string) =>
    days.flatMap((day) => {
      const custom = cars.find((car) => car.vehicle.key === key)?.rates;
      const rate = displayHourly(key, segment, day) ?? custom?.[day] ?? null;
      if (rate === null) return [];
      const price = formatCents(rate, locale);
      return [split ? interpolate(t.carRateDay, { price, day: dayLabel(t, day) }) : interpolate(t.carRate, { price })];
    });
  // Several cars may be chosen (the client, 7 Nov 2026): together they have to seat the party and take its suitcases
  const fit = (() => {
    let seats = 0;
    let boots = 0;
    let any = false;
    for (const pick of trip.cars) {
      const card = cars.find((car) => car.vehicle.key === pick.key);
      if (!card || !Number.isInteger(pick.count) || pick.count < 1) continue;
      any = true;
      seats += (card.seats ?? 99) * pick.count;
      boots += (card.bags ?? 99) * pick.count;
    }
    // The trailer takes 15 suitcases on top of the boots
    const bagsNeeded = Math.max(0, trip.bags - (trip.extras.some((e) => e.key === TRAILER_KEY) ? TRAILER_SUITCASES : 0));
    if (!any) return carsCapacityProblem(trip.cars, trip.pax, bagsNeeded);
    return { passengers: trip.pax > seats, luggage: bagsNeeded > boots };
  })();
  const blockedSelection = fit.passengers || fit.luggage;
  // The luggage trailer (the client, 26 Nov 2026): beside the cars, only once a car that can tow it is chosen (not the
  // Audi e-tron GT on its own), or the car is left to us
  const trailerOn = trip.extras.some((e) => e.key === TRAILER_KEY);
  const trailerBlocked = trailerBlockReason(trip, t);
  const trailerAllowed = !trailerBlocked;
  const trailerRate = EXTRAS[TRAILER_KEY].hourly!;
  const luggage = luggageLine(t, trip.bags, trip.small);
  const fitMessage = fit.passengers && fit.luggage
    ? interpolate(t.carsFitBoth, { party, bags: luggage })
    : fit.passengers
      ? interpolate(t.carsFitPassengers, { party })
      : fit.luggage
        ? interpolate(t.carsFitLuggage, { bags: luggage })
        : null;
  const qtyButton = "grid size-9 cursor-pointer place-items-center rounded-full border border-solid border-ink-225 bg-white text-[18px] leading-none text-ink-950 hover:border-ink-950 disabled:cursor-default disabled:opacity-40";
  const card = (c: (typeof cars)[number]) => {
    const count = trip.cars.find((pick) => pick.key === c.vehicle.key)?.count ?? 0;
    const selected = count > 0;
    // The car we would book is marked on its own card, so it can be chosen and counted like any other (the client, 8 Nov 2026)
    const recommended = recommendation?.key === c.vehicle.key;
    return (
      <li key={c.vehicle.key} className="relative">
        {/* border-box: the site has no CSS reset, so without it the border and padding come on top of h-full and the card runs 18px into the next row (the client, 9 Nov 2026) */}
        <div
          className={`box-border flex h-full flex-col rounded-2xl bg-white text-ink-950 ${
            recommended
              ? `border-2 border-solid border-emerald-500 p-[7px] ${selected ? "shadow-[0_0_0_4px_rgba(16,185,129,0.25)]" : ""}`
              : selected
                ? "border-2 border-solid border-ink-950 p-[7px] shadow-[0_12px_30px_rgba(var(--ec-black-rgb),0.12)]"
                : "border border-solid border-ink-225 p-2"
          }`}
        >
          <button
            type="button"
            aria-pressed={selected}
            // The badge sits above the button, so it is read out as the button's description
            aria-describedby={recommended ? `recommended-${c.vehicle.key}` : undefined}
            onClick={() => onCars(c.vehicle.key, selected ? 0 : 1)}
            className="flex w-full flex-1 cursor-pointer flex-col border-0 bg-transparent p-0 text-left text-inherit"
          >
            {c.vehicle.images[0] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={c.vehicle.images[0]} alt="" className="aspect-[16/9.5] w-full rounded-[11px] object-cover" />
            ) : (
              <span className="block aspect-[16/9.5] w-full rounded-[11px] bg-ink-100" />
            )}
            <span className="flex min-w-0 items-center justify-between gap-3 px-1.5 pt-3 pb-1.5">
              <span className="min-w-0 text-[15px] font-semibold">{c.vehicle.name}</span>
              {c.seats !== null && (
                <span className="flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap text-ink-700">
                  <SeatIcon />
                  {interpolate(t.seatsUpTo, { seats: c.seats })}
                </span>
              )}
            </span>
            {rateOf(c.vehicle.key).map((rate) => (
              <span key={rate} className="px-1.5 pb-1 text-[14px] font-medium text-ink-700 tabular-nums">
                {rate}
              </span>
            ))}
            {(c.rates ? 40 : kmPerHour(c.vehicle.key)) !== null && (
              <span className="px-1.5 pb-1 text-[12px] text-ink-600">{interpolate(t.carKmIncluded, { km: c.rates ? 40 : kmPerHour(c.vehicle.key)! })}</span>
            )}
            {recommended && <span className="px-1.5 pt-0.5 pb-1 text-[13px] font-semibold text-emerald-600">{interpolate(t.recommendedBasis, { party, bags: luggage })}</span>}
            {/* At the foot of every card, so the buttons of a row line up; once chosen it makes room for the counter beside it, so nothing moves */}
            <span
              className={`m-1.5 mt-auto box-border flex h-11 items-center justify-center gap-2 rounded-xl text-[14px] font-semibold ${
                selected ? "mr-[134px] bg-ink-950 text-white" : "border border-solid border-ink-225 text-ink-950"
              }`}
            >
              {selected ? (
                <>
                  <Check />
                  {t.carSelected}
                </>
              ) : (
                t.carSelect
              )}
            </span>
          </button>
          {selected && (
            <span className="absolute right-[15px] bottom-[15px] flex h-11 w-[120px] items-center justify-between">
              <button type="button" aria-label={interpolate(t.fewerOf, { car: c.vehicle.name })} onClick={() => onCars(c.vehicle.key, count - 1)} className={qtyButton}>
                −
              </button>
              <output aria-label={interpolate(t.countOf, { car: c.vehicle.name })} className="w-10 text-center text-[16px] font-semibold tabular-nums">
                {count}
              </output>
              <button
                type="button"
                aria-label={interpolate(t.moreOf, { car: c.vehicle.name })}
                disabled={count >= MAX_PER_CAR}
                onClick={() => onCars(c.vehicle.key, count + 1)}
                className={qtyButton}
              >
                +
              </button>
            </span>
          )}
          {/* On the photo, so every card's photo, name and price start at the same height */}
          {(selected || recommended) && (
            <span className="pointer-events-none absolute top-[18px] left-[18px] flex items-center gap-1.5">
              {selected && (
                <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-ink-950 text-white">
                  <Check size={15} />
                </span>
              )}
              {recommended && (
                <span id={`recommended-${c.vehicle.key}`} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-emerald-500 px-3 text-[11px] font-semibold tracking-[0.14em] whitespace-nowrap text-[#ffffff] uppercase shadow-sm">
                  <Check size={12} />
                  {t.recommendedTitle}
                </span>
              )}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onDetails(c.vehicle)}
          aria-label={interpolate(t.carDetails, { car: c.vehicle.name })}
          className={`absolute top-[18px] right-[18px] grid size-9 cursor-pointer place-items-center rounded-full border-0 bg-[#ffffff] text-[#10224f] shadow-sm hover:bg-[#e8eeff]`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v6M12 7.5v.5" />
          </svg>
        </button>
      </li>
    );
  };

  const inclusiveStep = offeredCars.length > 0 && offeredCars.every((car) => customerHourly(car.vehicle.key, segment, "weekday") != null);
  const rateNote = split
    ? interpolate(inclusiveStep ? t.carRatesSplitIncluded : t.carRatesSplit, { days: days.map((day) => dayLabel(t, day)).join(t.carRatesAnd), fee: formatCents(SERVICE_FEE_CENTS, locale) })
    : days[0]
      ? interpolate(inclusiveStep ? t.carRatesIncluded : t.carRates, { day: dayLabel(t, days[0]), fee: formatCents(SERVICE_FEE_CENTS, locale) })
      : "";

  return (
    <section aria-labelledby="booking-car" className="scroll-mt-6">
      <h2 id="booking-car" ref={headingRef} tabIndex={-1} className="m-0 font-serif text-[clamp(32px,4vw,44px)] leading-[1.05] font-normal outline-none">
        {t.carTitle}
      </h2>
      {days.length > 0 && (
        <p className="m-0 mt-2 text-[13px] text-ink-600">{rateNote}</p>
      )}
      <p className="m-0 mt-2 text-[13px] text-ink-600">{t.carsSeveral}</p>
      {notice && (
        <p role="status" className="m-0 mt-4 inline-flex max-w-full rounded-full bg-[#fef3c7] px-3 py-1.5 text-[13px] font-medium text-[#92400e]">
          {notice}
        </p>
      )}
      <ul aria-labelledby="booking-car" className="m-0 mt-6 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {[...offeredCars].sort((a, b) => Number(b.vehicle.key === recommendation?.key) - Number(a.vehicle.key === recommendation?.key)).map(card)}
        {soon.flatMap((offer) => {
          const known = FLEET.find((vehicle) => vehicle.key === normalizeVehicleKey(offer.key));
          if (!known) return [];
          const image = offer.images?.[0] ?? known.images[0];
          const seats = offer.seats ?? known.specs?.passengers ?? null;
          return [
            <li key={known.key} className="relative">
              <div aria-disabled="true" className="box-border flex h-full flex-col rounded-2xl border border-solid border-ink-225 bg-white p-2 text-ink-950">
                {image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={image} alt="" className="aspect-[16/9.5] w-full rounded-[11px] object-cover opacity-60 grayscale-[35%]" />
                ) : (
                  <span className="block aspect-[16/9.5] w-full rounded-[11px] bg-ink-100" />
                )}
                <span className="flex min-w-0 items-center justify-between gap-3 px-1.5 pt-3 pb-1.5">
                  <span className="min-w-0 text-[15px] font-semibold text-ink-700">{known.name}</span>
                  {seats !== null && (
                    <span className="flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap text-ink-600">
                      <SeatIcon />
                      {interpolate(t.seatsUpTo, { seats })}
                    </span>
                  )}
                </span>
                <span className="px-1.5 pb-1 text-[13px] text-ink-600">{t.carNotYetBookable}</span>
                <span className="m-1.5 mt-auto box-border flex h-11 items-center justify-center gap-2 rounded-xl border border-dashed border-ink-225 text-[14px] font-semibold text-ink-600">
                  {interpolate(t.carExpected, { when: offer.expected ?? "" })}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onDetails(known)}
                aria-label={interpolate(t.carDetails, { car: known.name })}
                className="absolute top-[18px] right-[18px] grid size-9 cursor-pointer place-items-center rounded-full border-0 bg-[#ffffff] text-[#10224f] shadow-sm hover:bg-[#e8eeff]"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 11v6M12 7.5v.5" />
                </svg>
              </button>
              <span className="pointer-events-none absolute top-[18px] left-[18px] inline-flex h-8 items-center rounded-full bg-[#ffffff] px-3 text-[11px] font-semibold tracking-[0.14em] whitespace-nowrap text-[#10224f] uppercase shadow-sm">
                {t.carComingSoon}
              </span>
            </li>,
          ];
        })}
        <li className="col-span-full">
          {/* We choose the car. The car we would book is marked on its own card above */}
          <button
            type="button"
            aria-pressed={advise}
            onClick={onAdvise}
            className={`box-border flex min-h-[160px] w-full cursor-pointer flex-col justify-between gap-4 rounded-2xl text-left text-ink-950 sm:min-h-[180px] sm:flex-row sm:items-center ${
              advise ? "border-2 border-solid border-ink-950 bg-white p-[21px]" : "border border-dashed border-ink-400 bg-transparent p-[22px] hover:border-ink-950"
            }`}
          >
            <span className="grid size-11 place-items-center rounded-xl border border-solid border-ink-225 bg-white">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />
              </svg>
            </span>
            <span className="flex flex-col gap-1.5">
              <span className="font-serif text-[26px] leading-none">{t.noPreference}</span>
              <span className="text-[13px] text-ink-600">{interpolate(t.noPreferenceNote, { party, bags: luggage })}</span>
            </span>
          </button>
        </li>
      </ul>

      <section aria-labelledby="booking-trailer" className="mt-6">
        <h3 id="booking-trailer" className="m-0 text-[13px] font-semibold tracking-[0.14em] text-ink-600 uppercase">{t.trailerHeading}</h3>
        <div
          className={`mt-3 box-border flex flex-col gap-4 rounded-2xl bg-white text-ink-950 sm:flex-row sm:items-center ${
            trailerOn ? "border-2 border-solid border-ink-950 p-[11px] shadow-[0_12px_30px_rgba(var(--ec-black-rgb),0.12)]" : "border border-solid border-ink-225 p-3"
          }`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- small product photo from /public, as on the add-ons step */}
          <img src={EXTRAS[TRAILER_KEY].image} alt="" className="aspect-[4/3] w-full shrink-0 rounded-[11px] object-cover sm:w-[180px]" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[15px] font-semibold">{names.trailer}</span>
            <span className="text-[13px] leading-snug text-ink-600">{names.trailerNote}</span>
            <span className="pt-1 text-[14px] font-medium text-ink-700 tabular-nums">
              {interpolate(t.extrasHourly, {
                price: formatCents(trailerRate.gross[segment], locale),
                rate: Math.round(EXTRAS[TRAILER_KEY].vatRate * 100),
                hours: trailerRate.minHours,
                minimum: formatCents(trailerRate.gross[segment] * trailerRate.minHours, locale),
              })}
            </span>
            {!trailerAllowed && !trailerOn && <span className="text-[13px] font-medium text-ink-950">{trailerBlocked}</span>}
          </div>
          <button
            type="button"
            aria-pressed={trailerOn}
            disabled={!trailerAllowed && !trailerOn}
            onClick={() => onTrailer(!trailerOn)}
            aria-label={`${trailerOn ? t.extrasAdded : t.extrasAdd}: ${names.trailer}`}
            className={`flex h-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl px-6 text-[14px] font-semibold sm:w-[150px] disabled:cursor-not-allowed disabled:opacity-50 ${
              trailerOn ? "border-0 bg-ink-950 text-white" : "border border-solid border-ink-225 bg-white text-ink-950 hover:border-ink-950"
            }`}
          >
            {trailerOn ? (
              <>
                <Check />
                {t.extrasAdded}
              </>
            ) : (
              t.extrasAdd
            )}
          </button>
        </div>
      </section>

      {(fitMessage || error) && (
        <p role="alert" className="m-0 mt-6 text-[13px] leading-snug text-error">
          {fitMessage ?? error}
        </p>
      )}
      <div className="sticky bottom-0 z-10 mt-8 box-border border-t border-solid border-ink-150 bg-white/95 pt-3.5 pb-[calc(14px+env(safe-area-inset-bottom,0px))] backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <ul className="m-0 hidden list-none flex-wrap gap-x-5 gap-y-1.5 p-0 text-[13px] text-ink-700 md:flex">
            {[t.includedElectric, t.includedArrivals, t.includedWaiting].map((item) => (
              <li key={item} className="flex items-center gap-2">
                <Check />
                {item}
              </li>
            ))}
          </ul>
          <div className="ml-auto flex w-full gap-2.5 md:w-auto">
            <button type="button" onClick={onBack} className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-solid border-ink-225 bg-white px-4 text-[13px] font-semibold tracking-wide text-ink-950 hover:border-ink-950">
              <ArrowLeft />
              {t.back}
            </button>
            <button
              type="button"
              onClick={onNext}
              disabled={blockedSelection}
              className={`inline-flex h-11 flex-1 items-center justify-center rounded-lg border-0 px-5 text-[13px] font-semibold tracking-wide md:flex-none ${
                blockedSelection ? "cursor-not-allowed bg-ink-225 text-ink-600" : "cursor-pointer bg-ink-950 text-white hover:bg-ink-800"
              }`}
            >
              {totalCars > 1
                ? interpolate(t.continueWithCount, { count: totalCars })
                : totalCars === 1
                  ? interpolate(t.continueWith, { car: vehicleByKey(trip.cars[0].key)?.name ?? "" })
                  : advise
                    ? t.continueWithout
                    : t.skipCar}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function DetailsStep({ headingRef, variant, trip, copy: t, locale, chosen, vehicleAdvise, result, booker, defaultPhone, defaults, privacyHref, entered, messages, gallery, vehicles, onDraft, onBack, onReview }: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  variant: "public" | "portal";
  trip: Trip;
  copy: BookingCopy;
  locale: Locale;
  chosen: FleetVehicle | undefined;
  vehicleAdvise: string;
  result: BookingResult;
  booker?: { name: string; email: string; companyName?: string | null };
  defaultPhone?: { country: string; number: string };
  defaults?: DetailDefaults;
  privacyHref?: string;
  entered: DetailsEntry | null;
  messages: TripMessages;
  gallery: GalleryCopy;
  vehicles: OfferedVehicle[];
  onDraft: (entry: DetailsEntry) => void;
  onBack: () => void;
  onReview: (entry: DetailsEntry) => void;
}) {
  const uid = useId();
  const saved = new Map(entered?.fields);
  const typed = (name: string, fallback?: string) => saved.get(name) ?? fallback;
  const [who, setWho] = useState<"me" | "other">(entered?.who ?? (defaults?.passengerName ? "other" : "me"));
  const [purpose, setPurpose] = useState<"business" | "private">(entered?.purpose ?? "business");
  const [phoneCountry, setPhoneCountry] = useState(typed("phoneCountry", defaultPhone?.country) ?? "31");
  const [passengerCountry, setPassengerCountry] = useState(typed("passengerPhoneCountry", defaults?.passengerPhone?.country) ?? "31");
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const storedHear = typed("hearAbout") ?? "";
  const [hear, setHear] = useState(storedHear === "other" || storedHear.startsWith("other:") ? "other" : storedHear);
  const errors: Record<string, string | undefined> = { ...result.fieldErrors, ...localErrors };
  const portal = variant === "portal";
  const formRef = useRef<HTMLFormElement>(null);
  const purposeStarted = useRef(true);

  const snapshot = (form: HTMLFormElement): DetailsEntry => {
    const fields = new Map(entered?.fields);
    // A tick box that is not ticked sends nothing: forget its earlier "on", or unticking it would never count
    for (const box of TICK_BOXES) fields.delete(box);
    for (const [k, v] of new FormData(form).entries()) fields.set(k, String(v));
    if (who === "me") for (const key of PASSENGER_FIELDS) fields.delete(key);
    if (purpose === "private") for (const key of COMPANY_FIELDS) fields.delete(key);
    return { who, purpose, fields: [...fields] };
  };

  useEffect(() => {
    if (purposeStarted.current) {
      purposeStarted.current = false;
      return;
    }
    const form = formRef.current;
    if (form) onDraft(snapshot(form));
  }, [who, purpose, phoneCountry, passengerCountry]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const value = (k: string) => String(data.get(k) ?? "").trim();
    const found: Record<string, string> = {};
    if (!portal && !value("name")) found.name = messages.nameRequired;
    if (!portal && !EMAIL.test(value("email"))) found.email = messages.emailInvalid;
    if (value("phone").replace(/\D/g, "").length < 6) found.phone = messages.phoneNumberInvalid;
    if (who === "other" && !value("passengerName")) found.passengerName = t.passengerNameRequired;
    if (purpose === "business" && !value("entity")) found.entity = locale === "nl" ? "Vul het bedrijf in." : "Please enter the company or organization.";
    if (purpose === "business" && value("entityKvk").replace(/\D/g, "").length !== 8) found.entityKvk = locale === "nl" ? "Vul een KVK-nummer van 8 cijfers in." : "Enter an 8-digit KVK / CoC number.";
    setLocalErrors(found);
    const first = ["name", "email", "phone", "passengerName", "entity", "entityKvk"].find((k) => found[k]);
    if (first) {
      document.getElementById(`${uid}-${first}`)?.focus();
      return;
    }
    const entry = snapshot(e.currentTarget);
    onDraft(entry);
    onReview(entry);
  };

  const field = (name: string, label: string, control: ReactNode, wide = false, extra = "") => (
    <div className={`flex min-w-0 flex-col gap-1 rounded-xl border border-solid bg-white px-3.5 py-2.5 focus-within:border-ink-950 focus-within:shadow-[0_0_0_1px_#0a0a0b] ${errors[name] ? "border-error shadow-[0_0_0_1px_#b42318]" : "border-ink-225"} ${wide ? "md:col-span-2" : ""} ${extra}`}>
      <label htmlFor={`${uid}-${name}`} className="text-[12px] text-ink-600">{label}</label>
      {control}
      {errors[name] && <span id={`${uid}-${name}-error`} className="text-[12px] text-error">{errors[name]}</span>}
    </div>
  );
  const input = "w-full min-w-0 border-0 bg-transparent p-0 font-sans text-[16px] font-medium text-ink-950 outline-none placeholder:font-normal placeholder:text-ink-475";
  const aria = (name: string) => ({ id: `${uid}-${name}`, "aria-invalid": Boolean(errors[name]) || undefined, "aria-describedby": errors[name] ? `${uid}-${name}-error` : undefined });
  const phone = (prefix: "" | "passenger", country: string, setCountry: (c: string) => void, label: string, defaultValue?: string) => {
    const number = prefix ? "passengerPhone" : "phone";
    const code = prefix ? "passengerPhoneCountry" : "phoneCountry";
    return field(
      number,
      label,
      <span className="flex min-w-0 items-stretch">
        <CountryCode
          name={code}
          label={t.phoneCountry}
          country={country}
          onChange={(next) => {
            setCountry(next);
            const typed = document.getElementById(`${uid}-${number}`);
            if (typed instanceof HTMLInputElement) typed.value = cleanPhoneInput(typed.value, next);
          }}
        />
        <input
          {...aria(number)}
          name={number}
          type="text"
          inputMode="tel"
          autoComplete={prefix ? "off" : "tel-national"}
          maxLength={PASTE_MAX}
          defaultValue={defaultValue}
          placeholder={t.phonePlaceholder}
          onInput={(e) => { e.currentTarget.value = cleanPhoneInput(e.currentTarget.value, country); }}
          className="phone-number min-w-0 flex-1 border-0 bg-transparent py-0 pr-0 pl-3 font-sans text-[16px] font-medium text-ink-950 outline-none placeholder:font-normal placeholder:text-ink-475"
        />
      </span>,
      false,
      "phone-field",
    );
  };

  const formId = `${uid}-details`;
  const actionButtons = () => (
    <div className="flex w-full min-w-0 gap-2 sm:gap-2.5">
      <button type="button" onClick={onBack} className="inline-flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-solid border-ink-225 bg-white px-3 text-[13px] font-semibold tracking-wide text-ink-950 hover:border-ink-950 sm:flex-none sm:px-4">
        <ArrowLeft />
        {t.back}
      </button>
      <button type="submit" form={formId} className="inline-flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border-0 bg-ink-950 px-4 text-[13px] font-semibold tracking-wide text-white hover:bg-ink-800 sm:flex-none sm:px-5">
        {t.reviewButton}
        <ArrowRight />
      </button>
    </div>
  );

  return (
    <section aria-labelledby="booking-details" className="scroll-mt-6">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <form
          id={formId}
          ref={formRef}
          onSubmit={onSubmit}
          onInput={(e) => onDraft(snapshot(e.currentTarget))}
          noValidate
          className="flex min-w-0 max-w-full flex-col gap-5 rounded-[20px] border border-solid border-ink-150 bg-white p-4 sm:gap-6 sm:p-5 md:p-8"
        >
          <h2 id="booking-details" ref={headingRef} tabIndex={-1} className="m-0 font-serif text-[clamp(30px,3.6vw,40px)] leading-[1.05] font-normal outline-none">
            {portal ? t.detailsTitlePortal : t.detailsTitle}
          </h2>

          <div role="group" aria-label={t.whoLabel} className="grid w-full max-w-full grid-cols-2 gap-1 self-start rounded-full bg-ink-100 p-1 sm:inline-grid sm:w-auto">
            {(["me", "other"] as const).map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={who === w}
                onClick={() => setWho(w)}
                className={`min-h-10 min-w-0 cursor-pointer rounded-full border-0 px-3 py-1 text-center text-[13px] leading-tight sm:px-[18px] sm:text-[14px] ${who === w ? "bg-ink-950 font-semibold text-white" : "bg-transparent font-medium text-ink-950"}`}
              >
                {w === "me" ? t.whoMe : t.whoOther}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {portal && booker ? (
              <div className="flex flex-col gap-1 rounded-xl bg-ink-50 px-3.5 py-2.5 md:col-span-2">
                <span className="text-[12px] text-ink-600">{t.yourName}</span>
                <span className="text-[16px] font-medium text-ink-950">
                  {booker.name}{booker.companyName ? ` (${booker.companyName})` : ""} · <span className="font-normal text-ink-700">{booker.email}</span>
                </span>
              </div>
            ) : (
              <>
                {field("name", t.yourName, <input {...aria("name")} name="name" type="text" autoComplete="name" maxLength={120} defaultValue={typed("name")} className={input} />, true)}
                {field("email", t.email, <input {...aria("email")} name="email" type="text" inputMode="email" autoComplete="email" spellCheck={false} maxLength={200} defaultValue={typed("email")} placeholder={t.emailPlaceholder} className={input} />)}
              </>
            )}
            {phone("", phoneCountry, setPhoneCountry, t.mobile, typed("phone", defaultPhone?.number))}
            {who === "other" && (
              <>
                {field("passengerName", t.passengerName, <input {...aria("passengerName")} name="passengerName" type="text" autoComplete="off" maxLength={120} defaultValue={typed("passengerName", defaults?.passengerName)} placeholder={t.passengerNamePlaceholder} className={input} />)}
                {phone("passenger", passengerCountry, setPassengerCountry, t.passengerPhone, typed("passengerPhone", defaults?.passengerPhone?.number))}
              </>
            )}
          </div>

          <div>
            <p id={`${uid}-purpose`} className="m-0 mb-2.5 text-[13px] font-semibold">{t.purposeLabel}</p>
            <div role="group" aria-labelledby={`${uid}-purpose`} className="flex flex-wrap gap-2">
              {(["business", "private"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={purpose === p}
                  onClick={() => setPurpose(p)}
                  className={`purpose-choice h-11 cursor-pointer rounded-xl border border-solid bg-white px-[18px] text-[14px] text-ink-950 ${purpose === p ? "border-ink-950 font-semibold" : "border-ink-225 font-medium"}`}
                >
                  {p === "business" ? t.purposeBusiness : t.purposePrivate}
                </button>
              ))}
            </div>
          </div>

          {purpose === "business" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {field(
                "entity",
                locale === "nl" ? "Bedrijfsnaam *" : "Company / Organization *",
                <input {...aria("entity")} name="entity" type="text" required autoComplete="organization" maxLength={200} defaultValue={typed("entity", defaults?.entity ?? booker?.companyName ?? undefined)} placeholder={locale === "nl" ? "Verplicht, bv. Acme B.V." : "Required, e.g. Acme Corporation"} className={input} />,
              )}
              {field(
                "entityKvk",
                locale === "nl" ? "KVK-nummer *" : "KVK / CoC Number *",
                <input
                  {...aria("entityKvk")}
                  name="entityKvk"
                  type="text"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                  maxLength={8}
                  defaultValue={typed("entityKvk", defaults?.entityKvk)}
                  placeholder={locale === "nl" ? "Verplicht, 8 cijfers" : "Required, 8 digits"}
                  onInput={(e) => {
                    e.currentTarget.value = e.currentTarget.value.replace(/\D/g, "").slice(0, 8);
                  }}
                  className={input}
                />,
              )}
            </div>
          )}

          {field("notes", t.notes, <textarea {...aria("notes")} name="notes" rows={3} maxLength={2000} defaultValue={typed("notes", defaults?.notes)} placeholder={t.notesPlaceholder} className={`${input} min-h-[64px] resize-y font-normal`} />)}
          {!portal && field("hearAbout", t.hearAbout, (
            <div className="flex flex-col gap-2">
              {/* Uncontrolled: the form's onInput saves a draft and re-renders before a select's change event, so a
                  controlled value would be put back to "Choose one" (the client, 29 Nov 2026). `hear` only shows the
                  "Other" box. */}
              <select
                {...aria("hearAbout")}
                name="hearAbout"
                defaultValue={hear}
                onInput={(event) => setHear(event.currentTarget.value)}
                onChange={(event) => setHear(event.target.value)}
                className={`${input} cursor-pointer`}
              >
                <option value="">{t.hearAboutChoose}</option>
                <option value="google">{t.hearGoogle}</option>
                <option value="recommendation">{t.hearRecommendation}</option>
                <option value="social">{t.hearSocial}</option>
                <option value="corporate">{t.hearCorporate}</option>
                <option value="other">{t.hearOther}</option>
              </select>
              {hear === "other" ? <input name="hearAboutOther" maxLength={100} defaultValue={storedHear.startsWith("other:") ? storedHear.slice(6).trim() : typed("hearAboutOther")} placeholder={t.hearOtherDetail} className={input} /> : null}
            </div>
          ))}
          {!portal && (
            <label className="flex items-start gap-2 text-[13px] text-ink-800">
              <input type="checkbox" name="marketingConsent" defaultChecked={typed("marketingConsent") === "on"} className="mt-1" />
              <span>{t.marketingConsent}</span>
            </label>
          )}
          <label className="flex items-start gap-2 text-[13px] text-ink-800">
            <input type="checkbox" name="closeProtection" defaultChecked={typed("closeProtection") === "on"} className="mt-1" />
            <span>{t.closeProtection}</span>
          </label>

          {!portal && (
            <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
              <input type="text" name="company_website" tabIndex={-1} autoComplete="off" defaultValue="" />
            </div>
          )}

          <div className="flex min-w-0 flex-col items-stretch gap-4 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
            <p className="m-0 max-w-[40ch] text-[12px] text-ink-600">
              {portal ? null : (
                <>
                  {t.privacyNote}{" "}
                  {privacyHref && <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="text-ink-950 underline underline-offset-2">{t.privacyLink}</a>}
                </>
              )}
            </p>
            <div className="hidden lg:block">{actionButtons()}</div>
          </div>
          <p aria-live="polite" className="m-0 min-h-5 text-[13px] text-error">
            {Object.keys(result.fieldErrors).some((k) => DETAILS_FIELDS.includes(k)) ? (result.message ?? "") : ""}
          </p>
        </form>

        <Summary trip={trip} copy={t} locale={locale} chosen={chosen} vehicleAdvise={vehicleAdvise} portal={portal} gallery={gallery} vehicles={vehicles} />
        <div className="lg:hidden">{actionButtons()}</div>
      </div>
    </section>
  );
}

function Summary({ trip, copy: t, locale, chosen, vehicleAdvise, portal, gallery, vehicles }: { trip: Trip; copy: BookingCopy; locale: Locale; chosen: FleetVehicle | undefined; vehicleAdvise: string; portal: boolean; gallery: GalleryCopy; vehicles: OfferedVehicle[] }) {
  const route = numberedStops(trip, t);

  const rows: [string, ReactNode][] = [
    [t.summaryRoute, route.map((line, i) => <span key={i} className="block">{line}</span>)],
    [t.summaryWhen, trip.at ? pretty(trip.at, locale) : ""],
  ];
  rows.push([t.summaryParty, partyLine(t, trip.pax, trip.bags, trip.small)]);
  if (pickupAtAirport(trip) && trip.flight.trim()) rows.push([t.summaryFlight, trip.flight.trim()]);

  const picks = trip.cars.filter((c) => c.count > 0);
  const convoy = convoySentence(t, trip);
  const listed = picks.length > 1 || (picks[0]?.count ?? 0) > 1
    ? picks.map((p) => `${p.count} × ${vehicleByKey(p.key)?.name ?? p.key}`).join(", ")
    : null;
  if (listed) rows.push([t.reviewVehicle, listed]);
  else if (convoy) rows.push([t.reviewVehicle, convoy]);
  const label = selectionLabel(t, trip);
  const mix = previewCars(trip, vehicles);
  // Suggested from the cars that can be booked now: a model coming soon is left out of `vehicles`
  const advised =
    trip.vehicle === "advise" && picks.length === 0
      ? suggestVehicle(FLEET.filter((car) => vehicles.some((offer) => (normalizeVehicleKey(offer.key) ?? offer.key) === car.key)), { pax: trip.pax, bags: trip.bags })
      : undefined;
  const shown = picks.length > 0 ? vehicleByKey(picks[0].key) : chosen ?? advised;
  const extra = picks[0] ? vehicles.find((item) => item.key === picks[0].key) : undefined;
  const displayName = advised?.name || label || shown?.name || extra?.name || vehicleAdvise;
  const galleryImages = mix.length > 0 ? [] : (extra?.images?.length ? extra.images : shown?.images ?? []);
  const seats = label ? null : (shown?.specs?.passengers ?? null);

  return (
    <aside aria-label={t.summaryLabel} className="overflow-hidden rounded-[24px] border border-solid border-ink-225 bg-white text-ink-950 shadow-[0_12px_30px_rgba(var(--ec-black-rgb),0.08)] lg:sticky lg:top-6">
      {mix.length > 0 ? (
        <div className="p-4 pb-0">
          <CarMixPreview cars={mix} copy={gallery} />
        </div>
      ) : (
        <div className="relative aspect-[16/9.5] w-full bg-[#081b62]">
          <div className="relative isolate h-full w-full overflow-hidden">
            {galleryImages.length > 0 ? (
              <VehicleGallery key={galleryImages.join("|")} name={shown?.name ?? displayName} images={galleryImages} alt={shown?.name ?? displayName} copy={gallery} />
            ) : (
              <div className="grid h-full place-items-center px-6 text-center font-serif text-[22px] text-[#fff]">{displayName}</div>
            )}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-5 p-6 pt-4">
        <div className="flex items-start justify-between gap-3 border-0 border-b border-solid border-ink-150 pb-4">
          {listed ? (
            <span className="flex flex-col gap-1 font-serif text-[22px] leading-tight font-normal">
              {picks.map((p) => (
                <span key={p.key}>{p.count} × {vehicleByKey(p.key)?.name ?? p.key}</span>
              ))}
            </span>
          ) : (
            <span className="font-serif text-[22px] leading-tight font-normal">{displayName}</span>
          )}
          {seats !== null && (
            <span className="flex items-center gap-1.5 text-[13px] text-ink-700 whitespace-nowrap">
              <SeatIcon />
              {interpolate(t.seatsUpTo, { seats })}
            </span>
          )}
        </div>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[14px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-500">{k}</dt>
              <dd className="m-0 text-ink-950 wrap-break-word">{v}</dd>
            </div>
          ))}
        </dl>
        <hr className="m-0 h-px border-0 bg-ink-150" />
        <span className="text-[11px] font-semibold tracking-[0.16em] text-ink-500 uppercase">{t.nextTitle}</span>
        <ol className="m-0 flex list-none flex-col gap-3.5 p-0 text-[14px] leading-[1.45] text-ink-800">
          {[t.next1, portal ? t.next2Portal : t.next2, t.next3].map((line, i) => (
            <li key={i} className="flex gap-3">
              <span aria-hidden="true" className="inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-visible rounded-full bg-ink-950 text-[13px] leading-none font-semibold tracking-normal text-white">
                <span className="block">{i + 1}</span>
              </span>
              {line}
            </li>
          ))}
        </ol>
      </div>
    </aside>
  );
}

const RECEIPT_KEY = "ee-booking-receipt";

export type RideReceipt = {
  passengerName: string;
  passengerEmail: string;
  passengerPhone: string;
  leadPassenger: string;
  pickup: string;
  dropoff: string;
  when: string;
  hourly: boolean;
  stops: string[];
  price: Price | null;
  /** The add-ons' names as shown when booking, in the order of `price.extras` */
  extraNames?: string[];
  /** Vehicle model as shown when booking, for the receipt itinerary. */
  vehicle?: string;
  /** Passenger and luggage line, for the receipt itinerary. */
  passengers?: string;
  /** What is taken today and what remains, from the lead-time plan at booking. */
  settlement?: CheckoutSettlement;
};

const detailValue = (entry: DetailsEntry, key: string) => (entry.fields.find(([name]) => name === key)?.[1] ?? "").trim();

const phoneText = (country: string, number: string) => {
  const trimmed = number.trim();
  return trimmed ? `+${country.trim()} ${trimmed}` : "";
};

const storedPrice = (quoted: (Price & { suggested?: boolean }) | null): Price | null => {
  if (!quoted) return null;
  return {
    version: quoted.version,
    segment: quoted.segment,
    legs: quoted.legs,
    rides: quoted.rides,
    vat: quoted.vat,
    fee: quoted.fee,
    feeVat: quoted.feeVat,
    ...(quoted.extras ? { extras: quoted.extras, extrasVat: quoted.extrasVat } : {}),
    total: quoted.total,
    exact: quoted.exact,
  };
};

function buildRideReceipt({
  trip,
  entered,
  booker,
  quoted,
  copy: t,
  addOns,
  locale,
}: {
  trip: Trip;
  entered: DetailsEntry;
  booker?: { name: string; email: string };
  quoted: (Price & { suggested?: boolean }) | null;
  copy: BookingCopy;
  addOns: AddOnsCopy;
  locale: Locale;
}): RideReceipt {
  const hourly = trip.mode === "hourly";
  const lead = entered.who === "other"
    ? [detailValue(entered, "passengerName"), phoneText(detailValue(entered, "passengerPhoneCountry") || detailValue(entered, "phoneCountry"), detailValue(entered, "passengerPhone"))].filter(Boolean).join(" · ")
    : t.reviewSameAsBooker;
  return {
    passengerName: (booker?.name ?? detailValue(entered, "name")).trim(),
    passengerEmail: (booker?.email ?? detailValue(entered, "email")).trim(),
    passengerPhone: phoneText(detailValue(entered, "phoneCountry"), detailValue(entered, "phone")),
    leadPassenger: lead,
    pickup: trip.from.text.trim(),
    dropoff: hourly ? (trip.hours === "" ? "" : interpolate(t.asDirected, { hours: trip.hours })) : trip.to.text.trim(),
    when: trip.at ? pretty(trip.at, locale) : "",
    hourly,
    stops: hourly ? [] : trip.stops.map((s) => s.place.trim()).filter(Boolean),
    price: storedPrice(quoted),
    extraNames: (quoted?.extras ?? []).map((line) => extraName(addOns, line)),
    vehicle: receiptVehicle(trip, t),
    passengers: partyLine(t, trip.pax, trip.bags, trip.small),
    settlement: quoted && quoted.total > 0 ? checkoutSettlement(trip.at, amsterdamDay(), quoted.total, quoted) ?? undefined : undefined,
  };
}

function receiptVehicle(trip: Trip, t: BookingCopy): string {
  const picks = trip.cars.filter((c) => c.count > 0);
  if (picks.length > 0) return picks.map((p) => `${p.count} × ${vehicleByKey(p.key)?.name ?? p.key}`).join(", ");
  if (trip.vehicle === "advise") return t.noPreference;
  return vehicleByKey(trip.vehicle)?.name ?? "";
}

function rememberRideReceipt(receipt: RideReceipt) {
  try {
    sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(receipt));
  } catch {}
}

function isRideReceipt(value: unknown): value is RideReceipt {
  if (!value || typeof value !== "object") return false;
  const receipt = value as RideReceipt;
  if (typeof receipt.passengerName !== "string" || typeof receipt.passengerEmail !== "string" || typeof receipt.passengerPhone !== "string") return false;
  if (typeof receipt.leadPassenger !== "string" || typeof receipt.pickup !== "string" || typeof receipt.dropoff !== "string") return false;
  if (typeof receipt.when !== "string" || typeof receipt.hourly !== "boolean" || !Array.isArray(receipt.stops)) return false;
  if (receipt.extraNames !== undefined && !(Array.isArray(receipt.extraNames) && receipt.extraNames.every((n) => typeof n === "string"))) return false;
  if (receipt.vehicle !== undefined && typeof receipt.vehicle !== "string") return false;
  if (receipt.passengers !== undefined && typeof receipt.passengers !== "string") return false;
  if (receipt.price == null) return true;
  return typeof receipt.price === "object" && typeof receipt.price.total === "number" && Array.isArray(receipt.price.legs);
}

const RECEIPT_FOR_KEY = "ee-booking-receipt-for";

/** Ties the receipt kept in this tab to the booking it was sent as, once the server has given it a reference. */
export function claimRideReceipt(reference: string) {
  try {
    sessionStorage.setItem(RECEIPT_FOR_KEY, reference);
  } catch {}
}

/** The receipt kept in this tab, as stored, but only for the booking it belongs to (a link to another booking has none). */
export function storedRideReceipt(reference: string): string | null {
  try {
    return sessionStorage.getItem(RECEIPT_FOR_KEY) === reference ? sessionStorage.getItem(RECEIPT_KEY) : null;
  } catch {
    return null;
  }
}

/** A stored receipt read back, or null when it is missing or not one. */
export function parseRideReceipt(raw: string | null): RideReceipt | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as unknown;
    return isRideReceipt(data) ? data : null;
  } catch {
    return null;
  }
}

function readRideReceipt(): RideReceipt | null {
  try {
    const raw = sessionStorage.getItem(RECEIPT_KEY);
    if (!raw) return null;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      sessionStorage.removeItem(RECEIPT_KEY);
      sessionStorage.removeItem(RECEIPT_FOR_KEY);
      return null;
    }
    return isRideReceipt(data) ? data : null;
  } catch {
    return null;
  }
}

const DownloadIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
  </svg>
);

const ReceiptIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1z" />
    <path d="M8 8h8M8 12h8M8 16h4" />
  </svg>
);

const CloseIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
);

export function BookingStatusBadge({ label, tone = "neutral" }: { label: string; tone?: "neutral" | "confirmed" }) {
  const confirmed = tone === "confirmed";
  return (
    <span className={`inline-flex w-fit items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.18em] uppercase ${confirmed ? "bg-emerald-700 text-white" : "bg-ink-950 text-white"}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-white" />
      {label}
    </span>
  );
}

/**
 * The receipt's price lines: the chauffeur service, each add-on, the service fee, the total before VAT and the VAT by
 * rate (9% on the rides and flowers, 21% on the service fee and the other add-ons), from the price the visitor confirmed.
 * None when that price is unknown or the server's total differs from it, so the receipt never splits a total it cannot.
 */
function receiptLines(p: Price | null, serverTotal: number | null, names: string[], t: BookingCopy): ReceiptLine[] {
  if (!p || (serverTotal !== null && serverTotal !== p.total)) return [];
  // A receipt kept from an older page may lack the add-on lines: show no breakdown rather than one that does not add up
  return receiptLineItems(p, t, names) ?? [];
}

function readSettlement(value: CheckoutSettlement | undefined): CheckoutSettlement | null {
  if (!value) return null;
  if (value.dueTodayKind !== "fee" && value.dueTodayKind !== "pending" && value.dueTodayKind !== "full") return null;
  if (![value.totalCents, value.dueTodayCents, value.remainingCents].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (value.remainingOn != null && !/^\d{4}-\d{2}-\d{2}$/.test(value.remainingOn)) return null;
  return value;
}

function settlementRows(
  settlement: CheckoutSettlement | null,
  t: BookingCopy,
  locale: Locale,
  euro: (cents: number) => string,
): { label: string; value: string }[] {
  if (!settlement) return [];
  const due =
    settlement.dueTodayKind === "fee"
      ? interpolate(t.receiptDueTodayFee, { amount: euro(settlement.dueTodayCents) })
      : settlement.dueTodayKind === "full"
        ? interpolate(t.receiptDueTodayFull, { amount: euro(settlement.dueTodayCents) })
        : interpolate(t.receiptDueTodayPending, { amount: euro(settlement.dueTodayCents) });
  const rows = [{ label: t.receiptDueToday, value: due }];
  if (settlement.remainingCents > 0) {
    const date = settlement.remainingOn
      ? new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
          new Date(`${settlement.remainingOn}T12:00:00Z`),
        )
      : "";
    rows.push({
      label: date
        ? interpolate(t.receiptRemaining, { amount: euro(settlement.remainingCents), date })
        : interpolate(t.receiptRemainingOnConfirm, { amount: euro(settlement.remainingCents) }),
      value: "",
    });
  }
  return rows;
}

/** Small pill button on the side that opens the complete styled booking confirmation receipt modal */
export function DownloadableReceiptCard({
  copy: t,
  locale,
  reference,
  status,
  name,
  receipt,
  price,
}: {
  copy: BookingCopy;
  locale: Locale;
  reference: string;
  status: string;
  name: string;
  receipt: RideReceipt | null;
  price?: { total: number; exact: boolean } | null;
}) {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const quoted = receipt?.price ?? null;
  const totalAmount = price?.total ?? quoted?.total ?? 0;
  const euro = (cents: number) => formatCents(cents, locale);
  const settlement = readSettlement(receipt?.settlement);
  const settlementLines = settlementRows(settlement, t, locale, euro);
  const lines = receiptLines(quoted, price?.total ?? null, receipt?.extraNames ?? [], t).map(({ label, cents, divider }) => ({ label, value: euro(cents), divider }));
  const total = euro(totalAmount);
  const clientName = receipt?.passengerName || name;
  const route = receipt ? `${receipt.pickup} → ${receipt.dropoff}` : "";

  const onDownload = () => {
    const safe = reference.replace(/[^\w.-]+/g, "") || "receipt";
    downloadReceiptPdf(
      `ecram-execs-receipt-${safe}.pdf`,
      buildReceiptPdf({
        reference,
        status,
        clientName,
        clientEmail: receipt?.passengerEmail ?? "",
        clientPhone: receipt?.passengerPhone ?? "",
        route,
        when: receipt?.when ?? "",
        pickup: receipt?.pickup ? `${t.reviewPickup}: ${receipt.pickup}` : undefined,
        stops: receipt?.stops.map((stop, index) => `${interpolate(t.reviewStop, { number: index + 1 })}: ${stop}`),
        dropoff: receipt?.dropoff ? `${t.reviewDropoff}: ${receipt.dropoff}` : undefined,
        vehicle: receipt?.vehicle,
        passengers: receipt?.passengers,
        lines: [...lines, ...settlementLines.map((line) => ({ label: line.label, value: line.value || "—" }))],
        total,
      }),
    );
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="inline-flex shrink-0 cursor-pointer items-center gap-2 self-start rounded-full border border-[#10224f]/15 bg-[#f6f1e7] px-4 py-2.5 text-[13px] font-semibold tracking-wide text-[#10224f] shadow-sm transition hover:border-[#10224f]/35 hover:bg-[#ffffff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#10224f]"
      >
        <ReceiptIcon />
        <span>{t.receiptTitle}</span>
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-3" onClick={() => setIsOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="receipt-title"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[calc(100dvh-24px)] w-full max-w-[440px] flex-col overflow-hidden rounded-2xl bg-[#081b62] font-sans text-[#ffffff] shadow-2xl"
          >
            <div className="grid shrink-0 grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-start gap-2 px-4 pt-4 pb-3">
              <span aria-hidden="true" />
              <div className="min-w-0 text-center">
                <p className="m-0 font-serif text-[11px] tracking-[0.22em] text-zinc-300 uppercase">Ecram Execs</p>
                <h3 id="receipt-title" className="m-0 mt-1 font-serif text-[20px] leading-none font-normal tracking-wide text-[#ffffff] uppercase">{t.receiptHeading}</h3>
                <p className="m-0 mt-1.5 text-[12px] text-zinc-200">Reference: {reference}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label={t.receiptClose}
                className="receipt-contrast grid size-8 cursor-pointer place-items-center justify-self-end rounded-full border-0 bg-[#f8fafc] text-[#0f172a] hover:bg-[#e2e8f0] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffffff]"
              >
                <CloseIcon />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-3">
              <div className="grid grid-cols-2 gap-3 border-t border-zinc-400/30 pt-3 text-[13px]">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[10px] font-semibold tracking-[0.14em] text-zinc-400 uppercase">Client</span>
                  <strong className="text-[13px] font-semibold break-words text-[#ffffff]">{clientName}</strong>
                  {receipt?.passengerEmail && <span className="break-all text-[12px] text-zinc-200">{receipt.passengerEmail}</span>}
                  {receipt?.passengerPhone && <span className="text-[12px] text-zinc-200">{receipt.passengerPhone}</span>}
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[10px] font-semibold tracking-[0.14em] text-zinc-400 uppercase">Itinerary</span>
                  {receipt?.pickup && <strong className="text-[13px] font-semibold break-words text-[#ffffff]">{t.reviewPickup}: {receipt.pickup}</strong>}
                  {receipt?.stops.map((stop, index) => (
                    <span key={`${stop}-${index}`} className="break-words text-[12px] text-zinc-200">
                      {interpolate(t.reviewStop, { number: index + 1 })}: {stop}
                    </span>
                  ))}
                  {receipt?.dropoff && <span className="break-words text-[13px] font-semibold text-[#ffffff]">{t.reviewDropoff}: {receipt.dropoff}</span>}
                  {!receipt?.pickup && !receipt?.dropoff && route && <strong className="text-[13px] font-semibold break-words text-[#ffffff]">{route}</strong>}
                  {receipt?.when && <span className="text-[12px] text-zinc-200">{receipt.when}</span>}
                  {receipt?.vehicle && <span className="text-[12px] text-zinc-200">{receipt.vehicle}</span>}
                  {receipt?.passengers && <span className="text-[12px] text-zinc-200">{receipt.passengers}</span>}
                  {receipt?.leadPassenger && <span className="text-[12px] text-zinc-200">{receipt.leadPassenger}</span>}
                </div>
              </div>

              <div className="mt-3 flex flex-col gap-1.5 border-t border-zinc-400/30 pt-3 text-[13px] text-zinc-200">
                {lines.map((line) => (
                  <div key={line.label} className={`flex items-center justify-between gap-3 ${line.divider ? "mt-1.5 border-t border-zinc-400/30 pt-3" : ""}`}>
                    <span className="min-w-0">{line.label}</span>
                    <span className="shrink-0 font-medium text-[#ffffff] tabular-nums">{line.value}</span>
                  </div>
                ))}
              </div>

              <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-[#06144a] px-3.5 py-3">
                <span className="font-serif text-[12px] tracking-wide text-zinc-200 uppercase">{t.receiptSettlementTotal}</span>
                <span className="font-medium text-[#ffffff] tabular-nums">{settlement ? euro(settlement.totalCents) : total}</span>
              </div>
              {settlementLines.length > 0 && (
                <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[#f8fafc] px-3.5 py-3 text-[#0f172a]">
                  {settlementLines.map((line) => (
                    <div key={line.label} className="flex items-start justify-between gap-3 text-[13px] leading-snug">
                      <span className={`min-w-0 ${line.value ? "font-medium" : "font-semibold"}`}>{line.label}</span>
                      {line.value ? <span className="shrink-0 text-right font-semibold tabular-nums">{line.value}</span> : null}
                    </div>
                  ))}
                </div>
              )}

              <p className="m-0 mt-3 text-center text-[11px] text-zinc-400">Ecram Execs · Amsterdam, Netherlands</p>
            </div>

            <div className="flex shrink-0 border-t border-zinc-400/30 px-5 py-3">
              <button
                type="button"
                onClick={onDownload}
                className="receipt-contrast flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-0 bg-[#f8fafc] text-[13px] font-semibold text-[#0f172a] hover:bg-[#e2e8f0]"
              >
                <DownloadIcon />
                {t.receiptDownload}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const PAID = "paid";

function checkoutUrlOk(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && (url.hostname === "mollie.com" || url.hostname.endsWith(".mollie.com"))) return true;
    return (url.protocol === "http:" || url.protocol === "https:") && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

function openBlank(url: string): boolean {
  const opened = window.open(url, "_blank", "noopener,noreferrer");
  if (!opened) return false;
  opened.opener = null;
  return true;
}

/** The thank-you after a website request */
export function BookingDone({ copy: t, locale, name, reference, map, price, onAgain, payment }: {
  copy: BookingCopy;
  locale: Locale;
  name: string;
  reference: string;
  map?: RouteMapLinks | null;
  price?: { total: number; exact: boolean } | null;
  onAgain: () => void;
  /** Present after Book and pay: Mollie stays in another tab, and this screen follows Paid or Pay now. */
  payment?: { checkoutUrl: string | null; guestKey: string | null; popupBlocked: boolean } | null;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(false);
  const [receipt, setReceipt] = useState<RideReceipt | null>(null);
  const [payState, setPayState] = useState<string | null>(payment ? "open" : null);
  const [checking, setChecking] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [receiptBlocked, setReceiptBlocked] = useState(false);
  const paid = payState === PAID;
  const checkoutUrl = checkoutUrlOk(payment?.checkoutUrl) ? payment.checkoutUrl : null;

  const checkPayment = useRef<() => void>(() => {});
  checkPayment.current = () => {
    const key = payment?.guestKey;
    const ref = reference.trim();
    if (!key || !/^EE-[A-Z0-9]{6}$/i.test(ref)) {
      setPayError(t.payLiveRetry);
      return;
    }
    setChecking(true);
    const params = new URLSearchParams({ ref, k: key, sync: "1" });
    fetch(`/api/booking/state?${params}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { payment?: string | null } | null) => {
        if (!data) {
          setPayError(t.payLiveRetry);
          return;
        }
        setPayError(null);
        setPayState(typeof data.payment === "string" && data.payment ? data.payment : "open");
      })
      .catch(() => setPayError(t.payLiveRetry))
      .finally(() => setChecking(false));
  };

  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    setReceipt(readRideReceipt());
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest("section")?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, []);

  const guestKey = payment?.guestKey ?? null;
  const livePayment = Boolean(payment);
  useEffect(() => {
    if (!livePayment || paid) return;
    if (!guestKey) {
      setPayError(t.payLiveRetry);
      return;
    }
    checkPayment.current();
    const timer = window.setInterval(() => checkPayment.current(), 5000);
    return () => window.clearInterval(timer);
  }, [livePayment, guestKey, paid, t.payLiveRetry]);

  const openReceipt = () => {
    if (!receipt) return;
    const amount = formatCents(price?.total ?? receipt.price?.total ?? 0, locale);
    const rows = [
      [t.receiptReference, reference],
      [t.receiptStatus, paid ? t.payLivePaid : t.doneEyebrow],
      [t.receiptPassenger, receipt.passengerName],
      [t.reviewPickup, receipt.pickup],
      [t.reviewDropoff, receipt.dropoff],
      [t.pickupWhen, receipt.when],
      [t.reviewVehicle, receipt.vehicle],
      [t.summaryParty, receipt.passengers],
      [t.priceTotal, amount],
    ].filter((row): row is [string, string] => Boolean(row[1]));
    const html = `<!DOCTYPE html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><title>${escapeHtml(reference || t.receiptTitle)}</title></head><body style="font-family:Georgia,serif;margin:32px;color:#0a1942"><h1>${escapeHtml(t.receiptTitle)}</h1><table>${rows
      .map(([label, value]) => `<tr><th align="left" style="padding:6px 16px 6px 0">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
      .join("")}</table></body></html>`;
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const opened = openBlank(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setReceiptBlocked(!opened);
  };

  return (
    <div role="status" className="mx-auto flex max-w-[640px] flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
         
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <BookingStatusBadge label={paid ? t.payLivePaid : t.doneEyebrow} />
              {reference ? <span className="text-[12px] font-semibold tracking-[0.16em] text-ink-600 uppercase">{reference}</span> : null}
            </div>
            <h2 ref={heading} tabIndex={-1} className="m-0 font-serif text-[clamp(32px,5vw,44px)] leading-[1.08] font-normal outline-none">
              {interpolate(t.doneHeading, { name })}
            </h2>
          </div>
        </div>
        <DownloadableReceiptCard copy={t} locale={locale} reference={reference || t.receiptReference} status={paid ? t.payLivePaid : t.doneEyebrow} name={name} receipt={receipt} price={price} />
      </div>
      <p className="m-0 text-[15px] text-ink-600">{t.doneNote}</p>
      {payment && (
        <div className="flex flex-col gap-3 rounded-[20px] border border-solid border-ink-150 bg-white p-4 text-ink-950">
          <p className="m-0 text-[15px] font-semibold">{paid ? t.payLivePaid : t.payLiveDue}</p>
          {price && Number.isFinite(price.total) ? <p className="m-0 text-[14px] tabular-nums">{formatCents(price.total, locale)}</p> : null}
          {payment.popupBlocked && !paid ? <p className="m-0 text-[13px] text-ink-700">{t.payLiveBlocked}</p> : null}
          {!paid && !checkoutUrl ? <p className="m-0 text-[13px] text-ink-700">{t.payLiveMissing}</p> : null}
          {payError ? <p role="alert" className="m-0 text-[13px] text-error">{payError}</p> : null}
          {receiptBlocked ? <p className="m-0 text-[13px] text-ink-700">{t.payLiveNoReceipt}</p> : null}
          <div className="flex flex-wrap gap-2">
            {paid ? (
              <button
                type="button"
                disabled={!receipt}
                onClick={openReceipt}
                className="inline-flex h-11 cursor-pointer items-center rounded-lg border-0 bg-ink-950 px-5 text-[13px] font-semibold tracking-wide text-white hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {receipt ? t.payLiveReceipt : t.payLiveNoReceipt}
              </button>
            ) : checkoutUrl ? (
              <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 cursor-pointer items-center rounded-lg border-0 bg-ink-950 px-5 text-[13px] font-semibold tracking-wide text-white no-underline hover:bg-ink-800">
                {t.payLiveNow}
              </a>
            ) : (
              <button type="button" disabled className="inline-flex h-11 cursor-not-allowed items-center rounded-lg border-0 bg-ink-950 px-5 text-[13px] font-semibold tracking-wide text-white opacity-60">
                {t.payLiveNow}
              </button>
            )}
            {!paid && (
              <button
                type="button"
                disabled={checking}
                onClick={() => checkPayment.current()}
                className="inline-flex h-11 cursor-pointer items-center rounded-lg border border-solid border-ink-225 bg-white px-5 text-[13px] font-semibold tracking-wide text-ink-950 hover:border-ink-950 disabled:cursor-progress disabled:opacity-70"
              >
                {checking ? t.payLiveChecking : t.payLiveCheck}
              </button>
            )}
          </div>
        </div>
      )}
      {map && <RouteMap map={map} copy={t} />}
      <div>
        <button type="button" onClick={onAgain} className="inline-flex h-11 cursor-pointer items-center rounded-lg border-0 bg-ink-950 px-5 text-[13px] font-semibold tracking-wide text-white hover:bg-ink-800">
          {t.doneAgain}
        </button>
      </div>
    </div>
  );
}

export function RouteMap({ map, copy: t }: { map: RouteMapLinks; copy: Pick<BookingCopy, "doneMapTitle" | "doneMapFrame"> }) {
  return (
    <div className="flex flex-col gap-3 rounded-[20px] border border-solid border-ink-150 bg-white p-4 text-ink-950">
      <span className="text-[11px] font-semibold tracking-[0.16em] text-ink-500 uppercase">{t.doneMapTitle}</span>
      <div className="h-[280px] max-h-[280px] w-full overflow-hidden rounded-[12px]">
        <iframe title={t.doneMapFrame} src={mapFrameSrc(map)} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" className="h-full w-full border-0" />
      </div>
    </div>
  );
}

export const startsAtCar = (trip: Trip) => isTripReady(trip, netherlandsNow());