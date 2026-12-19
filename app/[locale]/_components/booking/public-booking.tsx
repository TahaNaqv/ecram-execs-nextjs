"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useActionState, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { DateTimeCopy } from "@/components/date-time-field";
import type { CloseProtectionRateOverrides } from "@/lib/pricing/close-protection";
import type { RateOverrides } from "@/lib/pricing/rates";
import { normalizeVehicleKey } from "@/lib/fleet/vehicles";
import type { Locale } from "@/lib/i18n/config";
import { submitQuote, type QuoteFormState } from "@/lib/quotes/actions";
import { BookingDone, BookingFlow, claimRideReceipt, clearBookingDraft, startsAtCar, type BookingStep, type OfferedVehicle } from "./booking-flow";
import type { BookingCopy, TripMessages } from "./copy";
import { markBookingSent, useResetAfterBooking } from "./sent";
import { tripFromParams } from "./trip";
import { useLiveFleetRates } from "./use-live-rates";
import type { FleetDictionary } from "./vehicle-details";
import type { AddOnsCopy } from "./copy";

// One object for "no errors": the flow treats a new errors object as a new answer from the server
const NO_ERRORS = {};
/** The booking this page already opened. A later visit to the form must not open it again. */
const OPENED_KEY = "ee-public-booking-opened";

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

/** Open Mollie strictly in a new tab — never navigate the current booking/confirmation tab to Mollie. */
function openCheckout(url: string): "tab" | "blocked" {
  try {
    const opened = window.open(url, "_blank");
    if (opened) return "tab";
  } catch {
    // fall through
  }
  return "blocked";
}

type Props = {
  locale: Locale;
  copy: BookingCopy;
  addOns: AddOnsCopy;
  dateTimeCopy: DateTimeCopy;
  messages: TripMessages;
  fleetDict: FleetDictionary;
  vehicleAdvise: string;
  vehicles: OfferedVehicle[];
  trailerBookable?: boolean;
  addonOffers?: { key: string; name?: string; availability: string; expected: string | null; bookable: boolean }[];
  rateOverrides?: RateOverrides;
  closeProtectionRates?: CloseProtectionRateOverrides;
  bookPath: string;
  privacyHref: string;
  homeHref: string;
  /** Online payment is on: the booking is paid at booking */
  payOnline?: boolean;
  /** Minutes of notice from Settings → Booking rules. */
  leadMinutes?: number;
  leadError?: string;
  /** Included waiting at pickup (minutes) from Settings → Booking rules. */
  waitingMinutes?: number;
  /** Free-cancellation window (hours before pickup) from Settings → Booking rules. */
  cancellationHours?: number;
  /** Minimum billed / hourly duration from Settings → Booking rules. */
  minHours?: number;
};

/**
 * /book for website visitors: the trip arrives in the URL from the hero's bar. Each new trip in the URL starts the flow
 * afresh (the page stays mounted between visits, so without the key an old step would come back).
 */
export function PublicBooking(props: Props) {
  const search = useSearchParams().toString();
  // "Plan another ride" starts again even when the URL stays the same (a visit to /book with no trip in it)
  const [round, setRound] = useState(0);
  // Coming back to /book after a booking was sent starts a new one, not the old confirmation (QA round 3, bug 3)
  useResetAfterBooking(() => setRound((r) => r + 1));
  return <Run key={`${search}#${round}`} search={search} onAgain={() => setRound((r) => r + 1)} {...props} />;
}

function Run({ search, onAgain, locale, copy, addOns, dateTimeCopy, messages, fleetDict, vehicleAdvise, vehicles, trailerBookable, addonOffers, rateOverrides, closeProtectionRates, privacyHref, homeHref, payOnline, leadMinutes, leadError, waitingMinutes, cancellationHours, minHours }: Props & { search: string; onAgain: () => void }) {
  const router = useRouter();
  const [state, action, pending] = useActionState<QuoteFormState, FormData>(submitQuote, { status: "idle" });
  const trip = useMemo(() => tripFromParams(new URLSearchParams(search)), [search]);
  const [initialStep] = useState<BookingStep>(() => (startsAtCar(trip) ? "car" : "journey"));

  // Cars the team has switched off and live rate/km overrides are kept fresh (asked here, not in the homepage hero)
  const {
    vehicles: liveVehicles,
    rateOverrides: liveOverrides,
    closeProtectionRates: liveCloseProtectionRates,
    unavailable,
    trailerBookable: liveTrailerBookable,
    addonOffers: liveAddonOffers,
  } = useLiveFleetRates(vehicles, rateOverrides, closeProtectionRates, trailerBookable ?? true, addonOffers ?? []);

  // Counted once per sent booking, so the booking bar on the home page and the next visit to /book start empty. Then the
  // visitor goes to the booking's own page, where they follow the review by hand (the client, 8 Nov 2026)
  const href = state.status === "success" ? state.href : undefined;
  const newsletterPending = state.status === "success" && state.newsletterPendingConfirmation === true;
  const payingNow = state.status === "success" && state.payNow === true;
  const payUrl = state.status === "success" && checkoutUrlOk(state.payUrl) ? state.payUrl : undefined;
  const sentReference = state.status === "success" ? state.reference : "";
  const followed = useRef<string | null>(null);
  const again = useSyncExternalStore(
    () => () => {},
    () => {
      if (!sentReference) return false;
      try {
        return sessionStorage.getItem(OPENED_KEY) === sentReference;
      } catch {
        return false;
      }
    },
    () => false,
  );
  useLayoutEffect(() => {
    if (!sentReference) return;
    clearBookingDraft();
    if (followed.current === sentReference) return;
    let seen = "";
    try {
      seen = sessionStorage.getItem(OPENED_KEY) ?? "";
    } catch {
      seen = "";
    }
    if (seen === sentReference) {
      followed.current = sentReference;
      return;
    }
    followed.current = sentReference;
    try {
      sessionStorage.setItem(OPENED_KEY, sentReference);
    } catch {
      // the confirmation still shows; only a return to this form can repeat it
    }
    markBookingSent();
    claimRideReceipt(sentReference);
    // Mollie opens only after submit returns a real checkout URL (never a blank tab held during the click).
    const destination = (path: string) => (newsletterPending ? `${path}${path.includes("?") ? "&" : "?"}newsletter=1` : path);
    if (payingNow) {
      if (!payUrl) {
        if (href) router.push(destination(`${href}${href.includes("?") ? "&" : "?"}pay=blocked`));
        return;
      }
      const opened = openCheckout(payUrl);
      if (href) router.push(destination(opened === "tab" ? href : `${href}${href.includes("?") ? "&" : "?"}pay=blocked`));
    } else if (href) {
      router.push(destination(href));
    }
  }, [sentReference, href, payUrl, payingNow, router, newsletterPending]);

  if (state.status === "success" && !again && payingNow) {
    return <div className="min-h-[60svh]" aria-busy="true" />;
  }

  if (state.status === "success" && !again && !payingNow) {
    // On its way to the booking's page when there is nothing to pay now
    if (href) return <div className="min-h-[60svh]" aria-busy="true" />;
    return <BookingDone copy={copy} locale={locale} name={state.name} reference={state.reference} map={state.map} price={state.price} onAgain={onAgain} newsletterPendingConfirmation={newsletterPending} />;
  }

  return (
    <BookingFlow
      variant="public"
      persistKey="book"
      locale={locale}
      copy={copy}
      addOns={addOns}
      dateTimeCopy={dateTimeCopy}
      messages={messages}
      fleetDict={fleetDict}
      vehicleAdvise={vehicleAdvise}
      vehicles={liveVehicles.filter((v) => v.soon || v.expected != null || !unavailable.has(normalizeVehicleKey(v.key) ?? v.key))}
      trailerBookable={liveTrailerBookable}
      addonOffers={liveAddonOffers}
      rateOverrides={liveOverrides}
      closeProtectionRates={liveCloseProtectionRates}
      initialTrip={trip}
      initialStep={initialStep}
      sealedHref={sentReference || null}
      payOnline={payOnline}
      result={{
        pending,
        message: state.status === "error" ? state.message : null,
        fieldErrors: state.status === "error" ? state.fieldErrors : NO_ERRORS,
      }}
      submit={action}
      privacyHref={privacyHref}
      cancelHref={homeHref}
      leadMinutes={leadMinutes}
      leadError={leadError}
      waitingMinutes={waitingMinutes}
      cancellationHours={cancellationHours}
      minHours={minHours}
    />
  );
}
