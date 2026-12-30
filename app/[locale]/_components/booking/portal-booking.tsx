"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DateTimeCopy } from "@/components/date-time-field";
import type { Locale } from "@/lib/i18n/config";
import type { CloseProtectionRateOverrides } from "@/lib/pricing/close-protection";
import type { RateOverrides } from "@/lib/pricing/rates";
import { createBooking } from "@/lib/corporate/portal-actions";
import type { PortalState } from "@/lib/corporate/portal-state";
import { BookingFlow, clearBookingDraft, type DetailDefaults, type OfferedVehicle } from "./booking-flow";
import { bindCorporateBookingSession } from "./clear-corporate-draft";
import { normalizeVehicleKey } from "@/lib/fleet/vehicles";
import { useLiveFleetRates } from "./use-live-rates";
import type { BookingCopy, TripMessages } from "./copy";
import { bookingsSent, markBookingSent, unmarkBookingSent, useResetAfterBooking } from "./sent";
import type { Trip } from "./trip";
import type { FleetDictionary } from "./vehicle-details";
import type { AddOnsCopy } from "./copy";

// One object for "no errors": the flow treats a new errors object as a new answer from the server
const NO_ERRORS = {};
/** The booking page this tab already opened. Coming back to New Booking must not open it again. */
const OPENED_KEY = "ee-portal-booking-opened";

const onNewBooking = () => /(?:new-booking|nieuwe-boeking)$/.test(window.location.pathname);

const openedBooking = () => {
  try {
    return sessionStorage.getItem(OPENED_KEY) ?? "";
  } catch {
    return "";
  }
};

/**
 * The portal's new-booking panel: the same flow as the website, with the signed-in partner as the booker. A successful
 * booking returns its page address and the browser opens it; an expired session offers the sign-in instead
 * of the send button.
 */
export function PortalBooking({
  locale,
  copy,
  addOns,
  dateTimeCopy,
  messages,
  fleetDict,
  vehicleAdvise,
  vehicles,
  trailerBookable,
  addonOffers,
  rateOverrides,
  closeProtectionRates,
  booker,
  partnerKey,
  sessionKey,
  defaultPhone,
  initialTrip,
  defaults,
  notice,
  loginHref,
  loginLabel,
  payOnline = false,
  leadMinutes,
  leadError,
  waitingMinutes,
  cancellationHours,
  minHours,
}: {
  /** Online payment is on: the booking is paid at booking */
  payOnline?: boolean;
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
  booker: { name: string; email: string; companyName?: string | null };
  /** Scopes the unfinished booking draft to this signed-in portal user. */
  partnerKey: string;
  /** Scopes the unfinished booking draft to this sign-in, so a later login starts empty. */
  sessionKey: string;
  defaultPhone?: { country: string; number: string };
  initialTrip: Trip;
  defaults?: DetailDefaults;
  notice?: string;
  loginHref: string;
  loginLabel: string;
  leadMinutes?: number;
  leadError?: string;
  waitingMinutes?: number;
  cancellationHours?: number;
  minHours?: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const {
    vehicles: liveVehicles,
    rateOverrides: liveOverrides,
    closeProtectionRates: liveCloseProtectionRates,
    unavailable,
    trailerBookable: liveTrailerBookable,
    addonOffers: liveAddonOffers,
  } = useLiveFleetRates(vehicles, rateOverrides, closeProtectionRates, trailerBookable ?? true, addonOffers ?? []);
  const [state, action, pending] = useActionState<PortalState, FormData>(createBooking, { status: "idle" });
  const locked = state.status === "locked";
  // A sent booking opens its page once. The tab keeps that result, so a later visit must not follow it again.
  const [stale, setStale] = useState(false);
  const handled = useRef<string | null>(null);
  const cleared = useRef<string | null>(null);
  const [round, setRound] = useState(0);
  const openedAt = useRef<number | null>(null);
  useResetAfterBooking(() => setRound((r) => r + 1));
  useLayoutEffect(() => {
    bindCorporateBookingSession(sessionKey);
  }, [sessionKey]);
  // Next keeps this page mounted. Coming back to New Booking after a send starts an empty Journey, not the review that was just sent.
  useLayoutEffect(() => {
    if (!onNewBooking()) return;
    const now = bookingsSent();
    if (openedAt.current === null) {
      openedAt.current = now;
      return;
    }
    if (now > openedAt.current) {
      openedAt.current = now;
      clearBookingDraft();
      setStale(true);
      setRound((n) => n + 1);
    }
  }, [pathname]);
  useLayoutEffect(() => {
    if (state.status !== "sent") return;
    const href = state.href;
    clearBookingDraft();
    const here = onNewBooking();
    const already = handled.current === href || (here && openedBooking() === href);
    if (already) {
      handled.current = href;
      setStale(true);
      if (cleared.current !== href) {
        cleared.current = href;
        setRound((n) => n + 1);
      }
      return;
    }
    handled.current = href;
    setStale(false);
    try {
      sessionStorage.setItem(OPENED_KEY, href);
    } catch {
      // the redirect still happens; only a later return to this tab can repeat it
    }
    // Open Mollie in a new tab only and keep the current tab on the live booking confirmation view.
    let target = href;
    if (state.payUrl) {
      let opened: Window | null = null;
      try {
        opened = window.open(state.payUrl, "_blank");
      } catch {
        opened = null;
      }
      if (!opened) target = `${href}${href.includes("?") ? "&" : "?"}pay=blocked`;
    }
    router.push(target);
  }, [state, router]);
  const sent = state.status === "sent" && !stale;
  const send = (data: FormData) => {
    markBookingSent();
    action(data);
  };
  useEffect(() => {
    if (state.status === "error" || state.status === "locked") unmarkBookingSent();
  }, [state]);

  return (
    <div className="relative w-full max-w-full overflow-visible">
      <BookingFlow
        key={round}
        variant="portal"
        persistKey={`portal:${partnerKey}:${sessionKey}`}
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
        initialTrip={initialTrip}
        initialStep="journey"
        result={{
          pending: pending || sent,
          message: state.status === "error" || locked ? state.message : null,
          fieldErrors: state.status === "error" ? state.fieldErrors : NO_ERRORS,
        }}
        submit={send}
        booker={booker}
        defaultPhone={defaultPhone}
        defaults={defaults}
        notice={notice}
        sealedHref={state.status === "sent" ? state.href : null}
        payOnline={payOnline}
        leadMinutes={leadMinutes}
        leadError={leadError}
        waitingMinutes={waitingMinutes}
        cancellationHours={cancellationHours}
        minHours={minHours}
        lockedNotice={
          locked ? (
            <Link href={loginHref} className="flex h-[52px] flex-1 items-center justify-center rounded-xl bg-ink-950 px-7 text-[14px] font-semibold text-white no-underline hover:bg-ink-800 sm:flex-none">
              {loginLabel}
            </Link>
          ) : undefined
        }
      />
    </div>
  );
}