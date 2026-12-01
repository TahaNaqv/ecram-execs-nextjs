"use client";

import { ScrollIntoViewOnMount } from "./scroll-into-view-on-mount";
import Link from "next/link";
import { startTransition, useActionState, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { DateTimeField, type DateTimeCopy } from "@/components/date-time-field";
import { submitOnboarding } from "@/lib/corporate/actions";
import type { CorporateState } from "@/lib/corporate/state";
import { CONTACT_METHODS, CORPORATE_VEHICLES, DURATIONS, TRIP_TIMES } from "@/lib/corporate/validation";
import type { Locale } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import { MAX_STOPS, stopWaitOptions } from "@/lib/quotes/stops";
import { capacityProblem, MAX_BAGS, MAX_PASSENGERS, MAX_SMALL_BAGS, samePlace } from "./booking/trip";
import { CompanyCombobox, type CompanySearchCopy } from "./company-combobox";
import { Honeypot, Status, submitClass } from "./corporate-ui";
import { ActionCard, cardSubmit, CardField, CardGrid, ChoiceGroup, cardControl, CountedTextarea, FormCard, LockedInput, PhoneField, SendIcon } from "./form-cards";

export type OnboardingCopy = Record<
  | "formHeading" | "formIntro" | "cardCompany" | "cardCompanyHint" | "cardPeople" | "cardPeopleHint" | "cardBooker" | "cardBookerHint"
  | "cardTravel" | "cardTravelHint" | "cardJourney" | "cardJourneyHint" | "cardNotes" | "cardNotesHint" | "lockedHint" | "charCount" | "submitHint"
  | "labelCompany" | "phCompany" | "labelCompanyNumber" | "phCompanyNumber" | "labelBookerName" | "labelBookerEmail" | "labelBookerPhone"
  | "labelPhoneCountry" | "phBookerPhone" | "labelContactMethod" | "contact_email" | "contact_phone" | "contact_whatsapp"
  | "labelSignatory" | "phSignatory" | "labelPointOfCall" | "phPointOfCall" | "labelVehicle" | "vehicleSelect" | "labelTripTime"
  | "trip_morning" | "trip_afternoon" | "trip_evening" | "labelDuration" | "duration_2_4"
  | "duration_2_8" | "duration_2_12" | "duration_2_24"
  | "labelCollection" | "phCollection" | "labelDestination" | "phDestination"
  | "labelLuggage" | "luggageHint" | "labelReturnStatus" | "return_one_way" | "return_hourly"
  | "labelStops" | "addStop" | "stopLabel" | "stopWaitLabel" | "waitNone" | "waitMinutes" | "removeStop"
  | "labelNotes" | "phNotes" | "submit" | "submitting"
  | "successLabel" | "successHeading" | "successNote" | "loginLink",
  string
>;

type StopDraft = { place: string; wait: string };

type IntroValues = {
  company: string;
  companyNumber: string;
  signatory: string;
  pointOfCall: string;
  bookerName: string;
  bookerEmail: string;
  phoneCountry: string;
  phone: string;
  contactMethod: string;
  vehicle: string;
  tripTime: string;
  duration: string;
  collection: string;
  destination: string;
  pickupAt: string;
  passengers: string;
  luggage: string;
  handLuggage: string;
  returnStatus: string;
  notes: string;
  stops: StopDraft[];
};
const shell = "flex w-full max-w-full box-border min-w-0 flex-col gap-6 rounded-3xl border border-[rgba(99,145,255,0.3)] bg-[#0b1f4d] p-5 text-[#f4f6fb] shadow-[0_20px_50px_rgba(6,16,43,0.5)] md:p-8";

const POPULAR_LOCATIONS = [
  { name: "Amsterdam Airport Schiphol (AMS)", type: "Airport", city: "Schiphol" },
  { name: "Rotterdam The Hague Airport (RTM)", type: "Airport", city: "Rotterdam" },
  { name: "Eindhoven Airport (EIN)", type: "Airport", city: "Eindhoven" },
  { name: "Amsterdam Central Station", type: "Station", city: "Amsterdam" },
  { name: "Rotterdam Central Station", type: "Station", city: "Rotterdam" },
  { name: "The Hague Central Station", type: "Station", city: "The Hague" },
  { name: "Hotel Des Indes", type: "Hotel", city: "The Hague" },
  { name: "Conservatorium Hotel", type: "Hotel", city: "Amsterdam" },
  { name: "Hotel Okura Amsterdam", type: "Hotel", city: "Amsterdam" },
  { name: "Hilton Amsterdam", type: "Hotel", city: "Amsterdam" },
  { name: "Marriott Hotel Rotterdam", type: "Hotel", city: "Rotterdam" },
];

function LocationInput({
  id,
  name,
  value,
  onChange,
  placeholder,
  required,
  invalid,
  describedBy,
}: {
  id: string;
  name: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const filteredLocations = POPULAR_LOCATIONS.filter(
    (loc) =>
      loc.name.toLowerCase().includes(value.toLowerCase()) ||
      loc.city.toLowerCase().includes(value.toLowerCase())
  );

  return (
    <div className="relative w-full" ref={containerRef}>
      <input
        id={id}
        name={name}
        type="text"
        required={required}
        maxLength={200}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        onBlur={() => setIsOpen(false)}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        aria-expanded={isOpen && filteredLocations.length > 0}
        aria-controls={`${id}-suggestions`}
        className={cardControl}
      />
      {isOpen && value.trim().length > 0 && filteredLocations.length > 0 && (
        <div
          id={`${id}-suggestions`}
          role="listbox"
          className="absolute top-full left-0 z-50 mt-1.5 box-border flex max-h-60 w-full flex-col gap-1 overflow-y-auto rounded-xl border border-solid border-[#3d5a9a] bg-[#071433] p-1.5 shadow-2xl"
        >
          {filteredLocations.map((loc, idx) => (
            <button
              key={idx}
              type="button"
              role="option"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onChange(loc.name);
                setIsOpen(false);
              }}
              className="m-0 flex w-full cursor-pointer appearance-none flex-col rounded-lg border-0 bg-[#102a63] px-3.5 py-2.5 text-left font-sans text-[#ffffff] shadow-none transition-colors hover:bg-[#1d4ed8]"
            >
              <span className="text-sm font-semibold text-[#ffffff]">{loc.name}</span>
              <span className="text-xs text-[#c5d4f5]">{loc.city} · {loc.type}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const PARTY = {
  en: {
    guestOne: "1 guest", guestMany: "{count} guests",
    bagOne: "1 bag", bagMany: "{count} bags",
    largeShort: "large", smallShort: "small",
    passengerOne: "1 passenger", passengerMany: "{count} passengers",
    largeOne: "1 large bag", largeMany: "{count} large bags",
    smallOne: "1 small bag", smallMany: "{count} small bags",
    large: "Large bags", largeHint: "Suitcases", small: "Small bags", smallHint: "Hand luggage and backpacks",
    fewerLarge: "One fewer large bag", moreLarge: "One more large bag", fewerSmall: "One fewer small bag", moreSmall: "One more small bag",
    largeCount: "Large bag count", smallCount: "Small bag count",
    hint: "Large suitcases follow the car. Small bags ride in the cabin.",
  },
  nl: {
    guestOne: "1 gast", guestMany: "{count} gasten",
    bagOne: "1 koffer", bagMany: "{count} koffers",
    largeShort: "grote", smallShort: "kleine",
    passengerOne: "1 passagier", passengerMany: "{count} passagiers",
    largeOne: "1 grote koffer", largeMany: "{count} grote koffers",
    smallOne: "1 kleine tas", smallMany: "{count} kleine tassen",
    large: "Grote tassen", largeHint: "Koffers", small: "Kleine tassen", smallHint: "Handbagage en rugzakken",
    fewerLarge: "Eén grote koffer minder", moreLarge: "Eén grote koffer meer", fewerSmall: "Eén kleine tas minder", moreSmall: "Eén kleine tas meer",
    largeCount: "Aantal grote koffers", smallCount: "Aantal kleine tassen",
    hint: "Grote koffers volgen de auto. Kleine tassen gaan mee in het interieur.",
  },
} as const;

const partyPiece = (n: number, one: string, many: string) => (n === 1 ? one : many.replaceAll("{count}", String(n)));

function PassengersSuitcasesSelector({
  locale,
  passengers,
  suitcases,
  smallBags,
  maxPassengers,
  maxSuitcases,
  maxSmallBags,
  onChange,
}: {
  locale: Locale;
  passengers: string;
  suitcases: string;
  smallBags: string;
  maxPassengers: number;
  maxSuitcases: number;
  maxSmallBags: number;
  onChange: (passengers: string, suitcases: string, smallBags: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const words = PARTY[locale];
  const pCount = Math.min(maxPassengers, Math.max(1, parseInt(passengers || "1", 10) || 1));
  const sCount = Math.min(maxSuitcases, Math.max(0, parseInt(suitcases || "0", 10) || 0));
  const hCount = Math.min(maxSmallBags, Math.max(0, parseInt(smallBags || "0", 10) || 0));
  const setCount = (nextPassengers: number, nextSuitcases: number, nextSmall: number) =>
    onChange(
      String(Math.min(maxPassengers, Math.max(1, nextPassengers))),
      String(Math.min(maxSuitcases, Math.max(0, nextSuitcases))),
      String(Math.min(maxSmallBags, Math.max(0, nextSmall))),
    );
  const totalBags = sCount + hCount;
  const summary = `${partyPiece(pCount, words.guestOne, words.guestMany)} · ${partyPiece(totalBags, words.bagOne, words.bagMany)} (${sCount} ${words.largeShort}, ${hCount} ${words.smallShort})`;

  return (
    <div className="relative w-full max-w-full">
      <button
        id="c-luggage"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className={`${cardControl} flex w-full cursor-pointer items-center justify-between gap-2 text-left text-[#ffffff]`}
      >
        <span className="min-w-0 flex-1 whitespace-normal font-medium leading-normal text-[#ffffff]">
          {summary}
        </span>
        <span className="text-xs text-zinc-400">▼</span>
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Passengers and suitcases"
          onClick={(event) => event.stopPropagation()}
          className="absolute inset-x-0 top-full z-50 mt-2 box-border flex w-auto max-w-full flex-col gap-4 rounded-2xl border border-solid border-[#d5dbe8] bg-[#ffffff] p-4 text-[#10224f] shadow-2xl [color-scheme:light] sm:left-1/2 sm:right-auto sm:w-[360px] sm:-translate-x-1/2 sm:p-5"
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="m-0 text-sm font-bold text-[#10224f]">Passengers</p>
              <p className="m-0 text-xs text-[#5c6b8a]">Including you</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="One fewer passenger"
                disabled={pCount <= 1}
                onClick={() => setCount(pCount - 1, sCount, hCount)}
                className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-solid border-[#c5d0e6] bg-[#ffffff] text-[18px] leading-none font-bold text-[#10224f] transition-colors hover:bg-[#e8eeff] disabled:cursor-default disabled:opacity-40"
              >
                −
              </button>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={maxPassengers}
                aria-label="Passenger count"
                value={pCount}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (e.target.value !== "" && Number.isInteger(n)) setCount(n, sCount, hCount);
                }}
                className="box-border h-9 w-14 rounded-xl border border-solid border-[#c5d0e6] bg-[#ffffff] text-center text-sm font-semibold text-[#10224f] tabular-nums outline-none focus:border-[#10224f]"
              />
              <button
                type="button"
                aria-label="One more passenger"
                disabled={pCount >= maxPassengers}
                onClick={() => setCount(pCount + 1, sCount, hCount)}
                className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-solid border-[#c5d0e6] bg-[#ffffff] text-[18px] leading-none font-bold text-[#10224f] transition-colors hover:bg-[#e8eeff] disabled:cursor-default disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-solid border-[#e2e8f0] pt-4">
            <div>
              <p className="m-0 text-sm font-bold text-[#10224f]">{words.large}</p>
              <p className="m-0 text-xs text-[#5c6b8a]">{words.largeHint}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={words.fewerLarge}
                disabled={sCount <= 0}
                onClick={() => setCount(pCount, sCount - 1, hCount)}
                className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-solid border-[#c5d0e6] bg-[#ffffff] text-[18px] leading-none font-bold text-[#10224f] transition-colors hover:bg-[#e8eeff] disabled:cursor-default disabled:opacity-40"
              >
                −
              </button>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={maxSuitcases}
                aria-label={words.largeCount}
                value={sCount}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (e.target.value !== "" && Number.isInteger(n)) setCount(pCount, n, hCount);
                }}
                className="box-border h-9 w-14 rounded-xl border border-solid border-[#c5d0e6] bg-[#ffffff] text-center text-sm font-semibold text-[#10224f] tabular-nums outline-none focus:border-[#10224f]"
              />
              <button
                type="button"
                aria-label={words.moreLarge}
                disabled={sCount >= maxSuitcases}
                onClick={() => setCount(pCount, sCount + 1, hCount)}
                className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-solid border-[#c5d0e6] bg-[#ffffff] text-[18px] leading-none font-bold text-[#10224f] transition-colors hover:bg-[#e8eeff] disabled:cursor-default disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-solid border-[#e2e8f0] pt-4">
            <div>
              <p className="m-0 text-sm font-bold text-[#10224f]">{words.small}</p>
              <p className="m-0 text-xs text-[#5c6b8a]">{words.smallHint}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={words.fewerSmall}
                disabled={hCount <= 0}
                onClick={() => setCount(pCount, sCount, hCount - 1)}
                className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-solid border-[#c5d0e6] bg-[#ffffff] text-[18px] leading-none font-bold text-[#10224f] transition-colors hover:bg-[#e8eeff] disabled:cursor-default disabled:opacity-40"
              >
                −
              </button>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={maxSmallBags}
                aria-label={words.smallCount}
                value={hCount}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (e.target.value !== "" && Number.isInteger(n)) setCount(pCount, sCount, n);
                }}
                className="box-border h-9 w-14 rounded-xl border border-solid border-[#c5d0e6] bg-[#ffffff] text-center text-sm font-semibold text-[#10224f] tabular-nums outline-none focus:border-[#10224f]"
              />
              <button
                type="button"
                aria-label={words.moreSmall}
                disabled={hCount >= maxSmallBags}
                onClick={() => setCount(pCount, sCount, hCount + 1)}
                className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-solid border-[#c5d0e6] bg-[#ffffff] text-[18px] leading-none font-bold text-[#10224f] transition-colors hover:bg-[#e8eeff] disabled:cursor-default disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          <p className="m-0 text-center text-[12px] leading-normal text-[#5c6b8a]">{words.hint}</p>

          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="w-full cursor-pointer rounded-xl border-0 bg-[#071433] py-3 text-xs font-bold tracking-wider text-[#ffffff] uppercase transition-colors hover:bg-[#10224f]"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}

export function OnboardingForm({
  locale,
  copy: t,
  booker,
  lookup,
  loginHref,
  dateTimeCopy,
  waitingMinutes = 15,
}: {
  locale: Locale;
  copy: OnboardingCopy;
  booker: { name: string; email: string };
  lookup: { enabled: boolean; copy: CompanySearchCopy };
  loginHref: string;
  dateTimeCopy: DateTimeCopy;
  /** Included waiting at pickup from Settings → Booking rules; drives stop wait options. */
  waitingMinutes?: number;
}) {
  const waitChoices = stopWaitOptions(waitingMinutes);
  const [values, setValues] = useState<IntroValues>({
    company: "",
    companyNumber: "",
    signatory: "",
    pointOfCall: "",
    bookerName: booker.name,
    bookerEmail: booker.email,
    phoneCountry: "31",
    phone: "",
    contactMethod: "",
    vehicle: "",
    tripTime: "",
    duration: "",
    collection: "",
    destination: "",
    pickupAt: "",
    passengers: "1",
    luggage: "0",
    handLuggage: "0",
    returnStatus: "",
    notes: "",
    stops: [],
  });
  const patch = (partial: Partial<IntroValues>) => setValues((current) => ({ ...current, ...partial }));
  const autoNumber = useRef("");
  const [ended, setEnded] = useState<string | undefined>();
  const [state, action, pending] = useActionState<CorporateState, FormData>(async (prev, formData) => {
    const next = await submitOnboarding(prev, formData);
    if (next.status === "locked") setEnded(next.message);
    return next;
  }, { status: "idle" });

  if (state.status === "success") {
    return (
      <div role="status" tabIndex={-1} className={`${shell} gap-3 px-8 py-10 outline-none`}>
        <ScrollIntoViewOnMount />
        <span className="text-[10px] tracking-[0.22em] text-[#d6e6ff] uppercase">
          {t.successLabel} · {state.reference}
        </span>
        <p className="m-0 font-serif text-[30px] leading-[1.15] text-[#ffffff]">{interpolate(t.successHeading, { name: state.name })}</p>
        <p className="m-0 text-[14px] text-[#d7e4ff]">{t.successNote}</p>
      </div>
    );
  }

  if (ended) {
    return (
      <div className="flex flex-col items-start gap-4">
        <Status error>{ended}</Status>
        <Link href={loginHref} className={submitClass + " box-border inline-flex items-center justify-center no-underline"}>
          {t.loginLink}
        </Link>
      </div>
    );
  }

  const placesMatch = samePlace(values.collection, values.destination);
  const fleetKey = CORPORATE_VEHICLES.find((car) => car.key === values.vehicle)?.fleetKey;
  const fit = capacityProblem(fleetKey, parseInt(values.passengers, 10) || 1, parseInt(values.luggage, 10) || 0);
  const rules = locale === "nl"
    ? {
        samePlace: "Ophaal- en afleverlocatie mogen niet hetzelfde zijn.",
        vehiclePassengers: "Deze auto kan dit aantal passagiers niet vervoeren.",
        vehicleLuggage: "Deze auto kan dit aantal koffers niet meenemen.",
        vehicleBoth: "Deze auto kan dit aantal passagiers en koffers niet vervoeren.",
      }
    : {
        samePlace: "Pickup and drop-off locations cannot be the same.",
        vehiclePassengers: "This car cannot accommodate this count of passengers.",
        vehicleLuggage: "This car cannot accommodate this count of luggage bags.",
        vehicleBoth: "This car cannot accommodate this count of passengers and luggage bags.",
      };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (placesMatch || fit.passengers || fit.luggage) return;
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };
  const err = state.status === "error" ? state.fieldErrors : {};
  const d = (f: string) => (err[f as keyof typeof err] ? `c-${f}-error` : undefined);
  const text = (name: "signatory" | "pointOfCall") => ({
    value: values[name],
    onChange: (e: ChangeEvent<HTMLInputElement>) => patch({ [name]: e.target.value }),
  });

  return (
    <form onSubmit={submit} noValidate className={shell}>
      <div className="flex flex-col gap-2">
        <h2 className="m-0 font-serif text-[28px] font-normal leading-[1.1] text-[#ffffff] md:text-[32px]">
          {t.formHeading}
        </h2>
        <p className="m-0 max-w-[640px] text-[15px] leading-relaxed text-[#d7e4ff]">{t.formIntro}</p>
      </div>

      <div className="box-border w-full min-w-0 max-w-full">
        <CardGrid>
          <FormCard icon="building" step={1} title={t.cardCompany} hint={t.cardCompanyHint}>
            <CardField idPrefix="c" name="company" label={t.labelCompany} error={err.company}>
              {lookup.enabled ? (
                <CompanyCombobox
                  variant="card"
                  id="c-company"
                  name="company"
                  copy={lookup.copy}
                  placeholder={t.phCompany}
                  value={values.company}
                  onValueChange={(company) => patch({ company })}
                  required
                  invalid={!!err.company}
                  describedBy={d("company")}
                  onSelect={(hit) => {
                    if (hit) {
                      autoNumber.current = hit.kvk;
                      patch({ companyNumber: hit.kvk });
                    } else {
                      setValues((current) => ({
                        ...current,
                        companyNumber: current.companyNumber === autoNumber.current ? "" : current.companyNumber,
                      }));
                      autoNumber.current = "";
                    }
                  }}
                />
              ) : (
                <input id="c-company" name="company" type="text" required maxLength={200} autoComplete="organization" placeholder={t.phCompany}
                  value={values.company} onChange={(e) => patch({ company: e.target.value })}
                  aria-invalid={!!err.company} aria-describedby={d("company")} className={cardControl} />
              )}
            </CardField>
            {/* Company Number / CoC Number field supporting alphanumeric text up to 25 characters */}
            <CardField idPrefix="c" name="companyNumber" label={t.labelCompanyNumber} error={err.companyNumber}>
              <input 
                id="c-companyNumber" 
                name="companyNumber" 
                type="text" 
                inputMode="numeric"
                pattern="[0-9]*"
                required 
                maxLength={8} 
                placeholder={t.phCompanyNumber}
                value={values.companyNumber} 
                onChange={(e) => {
                  // Strip out non-numeric characters and slice to a maximum of 8 digits
                  const numericValue = e.target.value.replace(/\D/g, "").slice(0, 8);
                  patch({ companyNumber: numericValue });
                }}
                aria-invalid={!!err.companyNumber} 
                aria-describedby={d("companyNumber")} 
                className={cardControl} 
              />
            </CardField>
          </FormCard>

          <FormCard icon="users" step={2} title={t.cardPeople} hint={t.cardPeopleHint}>
            <CardField idPrefix="c" name="signatory" label={t.labelSignatory} error={err.signatory}>
              <input id="c-signatory" name="signatory" type="text" required maxLength={120} placeholder={t.phSignatory}
                {...text("signatory")} aria-invalid={!!err.signatory} aria-describedby={d("signatory")} className={cardControl} />
            </CardField>
            <CardField idPrefix="c" name="pointOfCall" label={t.labelPointOfCall} error={err.pointOfCall}>
              <input id="c-pointOfCall" name="pointOfCall" type="text" required maxLength={120} placeholder={t.phPointOfCall}
                {...text("pointOfCall")} aria-invalid={!!err.pointOfCall} aria-describedby={d("pointOfCall")} className={cardControl} />
            </CardField>
          </FormCard>

          <FormCard icon="user" step={3} title={t.cardBooker} hint={t.cardBookerHint}>
            <CardField idPrefix="c" name="bookerName" label={t.labelBookerName}>
              <LockedInput id="c-bookerName" value={values.bookerName} hint={t.lockedHint} />
            </CardField>
            <CardField idPrefix="c" name="bookerEmail" label={t.labelBookerEmail}>
              <LockedInput id="c-bookerEmail" type="email" value={values.bookerEmail} hint={t.lockedHint} />
            </CardField>
            <PhoneField idPrefix="c" label={t.labelBookerPhone} countryLabel={t.labelPhoneCountry} placeholder={t.phBookerPhone}
              country={values.phoneCountry} number={values.phone}
              onCountryChange={(phoneCountry) => patch({ phoneCountry })}
              onNumberChange={(phone) => patch({ phone })}
              error={err.phone ?? err.phoneCountry} />
            <ChoiceGroup idPrefix="c" name="contactMethod" legend={t.labelContactMethod} value={values.contactMethod}
              onValueChange={(contactMethod) => patch({ contactMethod })} error={err.contactMethod} required
              options={CONTACT_METHODS.map((m) => ({ value: m, label: t[`contact_${m}`] }))} />
          </FormCard>

          <FormCard icon="clock" step={4} title={t.cardTravel} hint={t.cardTravelHint}>
            <CardField idPrefix="c" name="vehicle" label={t.labelVehicle} error={err.vehicle ?? (fit.passengers && fit.luggage ? rules.vehicleBoth : fit.passengers ? rules.vehiclePassengers : fit.luggage ? rules.vehicleLuggage : undefined)}>
              <input type="hidden" name="vehicle" value={values.vehicle} />
              <div role="radiogroup" aria-label={t.labelVehicle} aria-invalid={!!err.vehicle || fit.passengers || fit.luggage} aria-describedby={err.vehicle || fit.passengers || fit.luggage ? "c-vehicle-error" : undefined} className="flex flex-col gap-2">
                {CORPORATE_VEHICLES.map((car) => {
                  const selected = values.vehicle === car.key;
                  const problem = capacityProblem(car.fleetKey, parseInt(values.passengers, 10) || 1, parseInt(values.luggage, 10) || 0);
                  const cardFit = problem.passengers && problem.luggage ? rules.vehicleBoth : problem.passengers ? rules.vehiclePassengers : problem.luggage ? rules.vehicleLuggage : "";
                  return (
                    <button
                      key={car.key}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => patch({ vehicle: car.key })}
                      className={`cursor-pointer rounded-xl border border-solid px-3.5 py-2.5 text-left ${selected ? "border-[#ffffff] bg-[#071433]" : "border-[rgba(116,161,255,0.35)] bg-[#102a63]"}`}
                    >
                      <span className="block text-[15px] font-semibold text-[#ffffff]">{car.name}</span>
                      {cardFit && <span className="mt-1 block text-xs leading-snug text-[#e4c9a0]">{cardFit}</span>}
                    </button>
                  );
                })}
              </div>
            </CardField>
            <ChoiceGroup idPrefix="c" name="tripTime" legend={t.labelTripTime} value={values.tripTime}
              onValueChange={(tripTime) => patch({ tripTime })} error={err.tripTime} required columns={3}
              options={TRIP_TIMES.map((m) => ({ value: m, label: t[`trip_${m}`] }))} />
            <ChoiceGroup idPrefix="c" name="duration" legend={t.labelDuration} value={values.duration}
              onValueChange={(duration) => patch({ duration })} error={err.duration} required
              options={DURATIONS.map((m) => ({ value: m, label: t[`duration_${m}`] }))} />
          </FormCard>

          <FormCard icon="pin" step={5} title={t.cardJourney} hint={t.cardJourneyHint} wide>
            <div className="box-border grid w-full min-w-0 max-w-full grid-cols-1 gap-4 md:grid-cols-2">
              <CardField idPrefix="c" name="collection" label={t.labelCollection} error={err.collection}>
                <LocationInput
                  id="c-collection"
                  name="collection"
                  placeholder={t.phCollection}
                  value={values.collection}
                  onChange={(collection) => patch({ collection })}
                  required
                  invalid={!!err.collection}
                  describedBy={d("collection")}
                />
              </CardField>
              <CardField idPrefix="c" name="destination" label={t.labelDestination} error={err.destination ?? (placesMatch ? rules.samePlace : undefined)}>
                <LocationInput
                  id="c-destination"
                  name="destination"
                  placeholder={t.phDestination}
                  value={values.destination}
                  onChange={(destination) => patch({ destination })}
                  required
                  invalid={!!err.destination || placesMatch}
                  describedBy={err.destination || placesMatch ? "c-destination-error" : undefined}
                />
              </CardField>
              <CardField idPrefix="c" name="pickupAt" label="Date & Time" error={err.pickupAt}>
                <DateTimeField
                  id="c-pickupAt"
                  name="pickupAt"
                  locale={locale}
                  copy={dateTimeCopy}
                  defaultValue={values.pickupAt}
                  onValueChange={(pickupAt) => patch({ pickupAt })}
                  invalid={!!err.pickupAt}
                  describedBy={d("pickupAt")}
                  tone="dark"
                  boxClassName="box-border w-full min-w-0 cursor-pointer rounded-xl border border-solid border-[rgba(116,161,255,0.35)] bg-[#102a63] px-3.5 py-2 text-[#ffffff]"
                  className="border-0 bg-transparent p-0 text-[16px] text-[#ffffff] placeholder:text-[#8eaee8]"
                />
              </CardField>
              <CardField idPrefix="c" name="luggage" label={t.labelLuggage} error={err.luggage ?? err.handLuggage ?? err.passengers ?? (fit.luggage ? rules.vehicleLuggage : undefined)}>
                <input type="hidden" name="passengers" value={values.passengers} />
                <input type="hidden" name="luggage" value={values.luggage} />
                <input type="hidden" name="handLuggage" value={values.handLuggage} />
                <PassengersSuitcasesSelector
                  locale={locale}
                  passengers={values.passengers}
                  suitcases={values.luggage}
                  smallBags={values.handLuggage}
                  maxPassengers={MAX_PASSENGERS}
                  maxSuitcases={MAX_BAGS}
                  maxSmallBags={MAX_SMALL_BAGS}
                  onChange={(passengers, luggage, handLuggage) => patch({ passengers, luggage, handLuggage })}
                />
                <p id="c-luggage-hint" className="m-0 mt-1 text-[12px] text-[#ffffff]">{t.luggageHint}</p>
              </CardField>
              <div className="md:col-span-2">
                <ChoiceGroup idPrefix="c" name="returnStatus" legend={t.labelReturnStatus} value={values.returnStatus}
                  onValueChange={(returnStatus) => patch({ returnStatus })} error={err.returnStatus} required
                  options={[
                    { value: "one_way", label: t.return_one_way ?? "One-Way" },
                    { value: "hourly", label: t.return_hourly ?? "Hourly" }
                  ]} />
              </div>
              <div className="flex min-w-0 flex-col gap-3 md:col-span-2 mt-6">
                <p className="m-0 text-[13px] font-semibold tracking-wide text-[#f4f7ff]">{t.labelStops}</p>
                {values.stops.map((stop, i) => (
                  <div key={i} className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                    <label className="sr-only" htmlFor={`c-stop-${i}`}>{interpolate(t.stopLabel, { number: i + 1 })}</label>
                    <input
                      id={`c-stop-${i}`}
                      name="destinations"
                      type="text"
                      maxLength={200}
                      autoComplete="off"
                      placeholder={t.phCollection}
                      value={stop.place}
                      onChange={(e) => patch({ stops: values.stops.map((s, j) => (j === i ? { ...s, place: e.target.value } : s)) })}
                      className={`${cardControl} min-w-0 sm:flex-1`}
                    />
                    <select
                      name="destinationWaits"
                      aria-label={interpolate(t.stopWaitLabel, { number: i + 1 })}
                      value={stop.wait}
                      onChange={(e) => patch({ stops: values.stops.map((s, j) => (j === i ? { ...s, wait: e.target.value } : s)) })}
                      className={`${cardControl} cursor-pointer sm:w-[168px] sm:shrink-0`}
                    >
                      {waitChoices.map((w) => (
                        <option key={w} value={w}>
                          {w === 0 ? t.waitNone : interpolate(t.waitMinutes, { minutes: w })}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label={interpolate(t.removeStop, { number: i + 1 })}
                      onClick={() => patch({ stops: values.stops.filter((_, j) => j !== i) })}
                      className="grid size-11 shrink-0 cursor-pointer place-items-center self-start rounded-xl border border-[rgba(255,255,255,0.4)] bg-transparent text-[18px] leading-none text-[#ffffff] transition-colors hover:bg-white/10 sm:self-center"
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </div>
                ))}
                {values.stops.length < MAX_STOPS && (
                  <button
                    type="button"
                    onClick={() => patch({ stops: [...values.stops, { place: "", wait: "0" }] })}
                    className="inline-flex h-11 w-fit max-w-full cursor-pointer items-center rounded-xl border border-[rgba(255,255,255,0.4)] bg-transparent px-4 text-[13px] font-semibold text-[#ffffff] transition-colors hover:bg-white/10"
                  >
                    {t.addStop}
                  </button>
                )}
              </div>
            </div>
          </FormCard>

          <FormCard icon="doc" step={6} title={t.cardNotes} hint={t.cardNotesHint} wide>
            <CardField idPrefix="c" name="notes" label={t.labelNotes} error={err.notes} hideLabel>
              <CountedTextarea id="c-notes" name="notes" rows={4} max={2000} counter={t.charCount} placeholder={t.phNotes}
                value={values.notes} onChange={(notes) => patch({ notes })}
                invalid={!!err.notes} describedBy={d("notes")} />
            </CardField>
          </FormCard>

          <input type="hidden" name="locale" value={locale} />
          <Honeypot />
          <ActionCard>
            <button type="submit" disabled={pending || fit.passengers || fit.luggage} className={cardSubmit}>
              <SendIcon />
              {pending ? t.submitting : t.submit}
            </button>
            <p className="m-0 max-w-[520px] text-[13px] leading-relaxed text-[#3f5687]">{t.submitHint}</p>
            <p aria-live="polite" className="m-0 min-h-[1.5em] text-[13px] text-[#c42318]">
              {state.status === "error" ? state.message : ""}
            </p>
          </ActionCard>
        </CardGrid>
      </div>
    </form>
  );
}