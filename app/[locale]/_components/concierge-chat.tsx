"use client";

import Image from "next/image";
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import type { Summary } from "@/lib/concierge/booking";
import { bookableVehicles, clearVehicleSelection, conciergeCarStep } from "@/lib/fleet/bookable";
import { normalizeVehicleKey, type OfferedVehicle } from "@/lib/fleet/vehicles";
import { interpolate } from "@/lib/i18n/interpolate";
import { submitQuote } from "@/lib/quotes/actions";
import { markBookingSent } from "./booking/sent";
import type { FleetDictionary } from "./booking/vehicle-details";
import type { DateTimeCopy } from "@/components/date-time-field";
import { CarCarousel, type CarOffer } from "./concierge-cars";
import { ExtrasCarousel, extrasCarouselFromCatalog, type ExtrasCarouselItem } from "./concierge-extras";
import { extrasLine, type ExtraNames, type ExtraPick } from "@/lib/pricing/extras";
import { CloseProtectionPicker, formatCloseProtectionOptionText } from "./booking/close-protection-picker";
import type { AddOnsCopy } from "./booking/copy";
import type { CloseProtectionRateOverrides, CloseProtectionTierKey } from "@/lib/pricing/close-protection";
import { DatePrompt } from "./concierge-date";
import {
  ConciergeLocationPicker,
  type ConciergeLocationPickerState,
  type LocationSuggestion,
} from "./location-picker";
import { ConciergeGuestsCard, type GuestsPickerValue } from "./concierge-guests";
import { sameConciergePlace } from "@/lib/concierge/places";
import type { BookingCopy } from "./booking/copy";
import type { Locale } from "@/lib/i18n/config";

type Message = {
  from: "guest" | "agent";
  text: string;
  handoff?: boolean;
  /** The cars to show under this message, as a carousel to choose from (fleet keys) */
  cars?: string[];
  /** Names and photos for those keys, including cars added in Admin Fleet. */
  fleet?: CarOffer[];
  /** The add-ons to show under this message, as the same kind of carousel */
  extras?: boolean;
  /** Structured extras carousel cards from the API (extras.ts prices/images). */
  addons?: ExtrasCarouselItem[];
  /** Add / Skip controls — only during an active booking extras step. */
  extrasInteractive?: boolean;
  /** The sent booking's own page, where its review is followed (the private link) */
  link?: string;
  /** A date and time picker for the pick-up under this message */
  picker?: "at";
  /** Location picker for from / to / stop under this message */
  locationPicker?: ConciergeLocationPickerState;
  /** Ask whether the visitor wants to change pick-up or drop-off. */
  locationChoices?: boolean;
  /** Fleet key highlighted as the fit for this party and luggage. */
  recommendedKey?: string;
  /** Fleet keys highlighted as the fit for this party and luggage. */
  recommendedKeys?: string[];
  /** Close-protection package selector, the same options as the booking form. */
  closeProtection?: boolean;
  closeProtectionRates?: CloseProtectionRateOverrides;
  /** Inline guests and luggage steppers. Locked after Done. */
  guestsPicker?: GuestsPickerValue;
  guestsLocked?: boolean;
};

function isGuestsPickerState(value: unknown): value is GuestsPickerValue {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return [v.passengers, v.bags, v.small].every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 99);
}

function guestsSummary(copy: BookingCopy, value: GuestsPickerValue): string {
  const passengers = value.passengers === 1 ? copy.passengerOne : interpolate(copy.passengerMany, { count: value.passengers });
  const bags = value.bags === 1 ? copy.largeOne : interpolate(copy.largeMany, { count: value.bags });
  const small = value.small === 1 ? copy.smallOne : interpolate(copy.smallMany, { count: value.small });
  return `${passengers} · ${bags} · ${small}`;
}

function isLocationPickerState(value: unknown): value is ConciergeLocationPickerState {
  if (!value || typeof value !== "object") return false;
  const v = value as { field?: unknown };
  return v.field === "from" || v.field === "to" || v.field === "stop";
}

/** Skip / none replies must not re-open the add-ons carousel (even when the text contains "add-ons"). */
function isExtrasSkipReply(message: string): boolean {
  const text = message.trim();
  if (!text) return false;
  if (/^skip\b/i.test(text)) return true;
  if (/\b(no|without|geen)\s+add[\s-]?ons?\b/i.test(text)) return true;
  if (/\b(no|without|geen)\s+extras?\b/i.test(text)) return true;
  if (/^(none|nope|nothing|geen|niets|niks)[.!]?\s*$/i.test(text)) return true;
  if (/^(no|nee)[.!]?\s*$/i.test(text)) return true;
  return false;
}

function parseExtrasCarousel(data: Record<string, unknown>): ExtrasCarouselItem[] | undefined {
  const fromCarousel =
    data.carousel &&
    typeof data.carousel === "object" &&
    (data.carousel as { type?: string }).type === "extras" &&
    Array.isArray((data.carousel as { items?: unknown }).items)
      ? (data.carousel as { items: ExtrasCarouselItem[] }).items
      : null;
  const fromAddons = Array.isArray(data.addons) ? (data.addons as ExtrasCarouselItem[]) : null;
  const list = fromCarousel ?? fromAddons;
  if (!list || list.length === 0) return undefined;
  return list.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      typeof item.key === "string" &&
      typeof item.image === "string" &&
      typeof item.priceCents === "number",
  );
}

type Copy = {
  welcome?: string;
  whatsappCta?: string;
  whatsappHandoff?: string;
  chipAirport?: string;
  chipFleet?: string;
  chipCorporate?: string;
  chipBook?: string;
  chipBookQuery?: string;
  bookTitle: string;
  bookSend: string;
  bookSending: string;
  bookChange: string;
  /** The concierge's own line after "Change something", so the visitor knows to type the change. */
  bookChangePrompt: string;
  /** Placeholder in the message box while that change is being written. */
  bookChangeHint: string;
  bookSent: string;
  bookFollow: string;
  bookFailed: string;
  carChoose: string;
  carChosen: string;
  carPrev: string;
  carNext: string;
  carSlide: string;
  carMessage: string;
  carAnyMessage: string;
  carContinue?: string;
  carFewer?: string;
  carMore?: string;
  comingSoonFleet?: string;
  newChat: string;
  storedNote: string;
  pickerPickup: string;
  pickerUse: string;
  pickerMessagePickup: string;
  sameDropoff?: string;
  changePickup?: string;
  changeDropoff?: string;
  pickLocationFromList?: string;
  faqLabel: string;
  inputLabel: string;
  inputPlaceholder: string;
  send: string;
  noAnswer: string;
  isTyping: string;
  /** Shown when the visitor picks a car the suitcases do not fit in. */
  unfitCar?: string;
};

/** The rate-card fare, already formatted by the server. */
type ChatQuote = {
  heading: string;
  exact: boolean;
  lines: { label: string; amount: string; divider?: boolean }[];
  totalLabel: string;
  total: string;
  notice?: string;
};

const isQuote = (value: unknown): value is ChatQuote => {
  if (!value || typeof value !== "object") return false;
  const quote = value as ChatQuote;
  return typeof quote.total === "string" && typeof quote.totalLabel === "string" && Array.isArray(quote.lines);
};

/** The booking form's own words, so the card reads like the form (the section hands them over from the `booking` dictionary). */
export type CardCopy = {
  summaryRoute: string;
  summaryWhen: string;
  summaryReturn: string;
  summaryParty: string;
  summaryFlight: string;
  stepCar: string;
  stepDetails: string;
  noPreference: string;
  passengerName: string;
  notes: string;
  reviewExtras: string;
  stopLabel: string;
  /** First place on the card's route. */
  reviewPickup: string;
  /** Last place on the card's route. */
  reviewDropoff: string;
  /** "Stop {number}" for a place between collection and destination. */
  reviewStop: string;
  waitMinutes: string;
  asDirected: string;
  guestOne: string;
  guestMany: string;
  bagNone: string;
  bagOne: string;
  bagMany: string;
  bagSplit: string;
  privacyNote: string;
  privacyLink: string;
  seatsUpTo: string;
  carDetails: string;
  /** "{price} / hour" */
  carRate: string;
  /** "{price} / hour · {day}" when a booking crosses into another rate-card day */
  carRateDay: string;
  poweredByGoogle?: string;
  rateWeekday: string;
  rateSaturday: string;
  rateSunday: string;
  extrasPrice: string;
  extrasAdd: string;
  extrasAdded: string;
  extrasFewer: string;
  extrasMore: string;
  extrasSelection: string;
  extrasContinue: string;
  extrasSkip: string;
  closeProtection?: string;
  closeProtectionManual?: string;
  company?: string;
  kvk?: string;
};

/** What the server says is ready to send: the card's contents and the fields the booking form's action takes. */
type ReadyBooking = { summary: Summary; form: [string, string][] };

const SESSION_KEY = "ee-concierge-session";
const CHAT_KEY = "ee-concierge-chat";
const KEEP_MS = 3 * 60 * 60_000;
const KEEP_MESSAGES = 60;
const SESSION_ID = /^[a-f0-9]{32}$/;
let memorySession: string | null = null;

function sessionId(): string {
  try {
    let id = sessionStorage.getItem(SESSION_KEY);
    if (!id || !SESSION_ID.test(id)) {
      id = crypto.randomUUID().replaceAll("-", "");
      sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return (memorySession ??= crypto.randomUUID().replaceAll("-", ""));
  }
}

function forgetSession() {
  memorySession = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(CHAT_KEY);
  } catch {
    // nothing was kept
  }
}

const forgetChat = () => {
  try {
    sessionStorage.removeItem(CHAT_KEY);
  } catch {
    // nothing was kept
  }
};

type SavedChat = {
  messages: Message[];
  draft?: Record<string, unknown>;
  ready?: ReadyBooking;
  quote?: ChatQuote;
};

let savedChatCache: { raw: string | null; value: SavedChat | null } | undefined;

function subscribeChat() {
  return () => {};
}

function readSavedChat(): SavedChat | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(CHAT_KEY);
  } catch {
    raw = null;
  }
  if (savedChatCache && savedChatCache.raw === raw) return savedChatCache.value;
  let value: SavedChat | null = null;
  if (raw) {
    try {
      const saved = JSON.parse(raw) as { messages?: unknown; at?: unknown; draft?: unknown; ready?: { summary?: unknown; form?: unknown }; quote?: unknown };
      if (saved && Array.isArray(saved.messages) && saved.messages.length > 0 && Date.now() - Number(saved.at) < KEEP_MS) {
        const restored = saved.messages
          .filter((m): m is Message => !!m && typeof m === "object" && ((m as Message).from === "guest" || (m as Message).from === "agent") && typeof (m as Message).text === "string")
          .slice(-KEEP_MESSAGES);
        if (restored.length > 0) {
          value = {
            messages: restored,
            draft: saved.draft && typeof saved.draft === "object" ? (saved.draft as Record<string, unknown>) : undefined,
            ready: saved.ready?.summary && Array.isArray(saved.ready.form) ? (saved.ready as ReadyBooking) : undefined,
            quote: saved.ready?.summary && Array.isArray(saved.ready.form) && isQuote(saved.quote) ? saved.quote : undefined,
          };
        }
      }
    } catch {
      try {
        sessionStorage.removeItem(CHAT_KEY);
      } catch {
        /* ignore */
      }
      raw = null;
    }
  }
  savedChatCache = { raw, value };
  return value;
}

function serverSavedChat(): SavedChat | null {
  return null;
}

function clientReady() {
  return true;
}

function serverReady() {
  return false;
}

const WHATSAPP_NUMBER = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || "31627133700";

function WhatsAppIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
    </svg>
  );
}

export function ConciergeChat({
  copy,
  locale,
  card: cardCopy,
  fleetDict,
  addOns,
  dateTimeCopy,
  guestsCopy,
  leadMinutes,
  leadNotice,
  privacyHref,
  keepDays,
  panelTitle,
  panelSubtitle,
}: {
  copy: Copy;
  locale: string;
  card: CardCopy;
  fleetDict: FleetDictionary;
  addOns: ExtraNames;
  dateTimeCopy: DateTimeCopy;
  guestsCopy: BookingCopy;
  /** Minutes of notice from booking rules, and the calendar footer that states them. */
  leadMinutes?: number;
  leadNotice?: string;
  privacyHref: string;
  keepDays: number;
  panelTitle: string;
  panelSubtitle: string;
}) {
  const [messages, setMessages] = useState<Message[]>([
    {
      from: "agent",
      text: copy.welcome || "Good day. I am the Ecram Execs Concierge. How may I assist with your journey or travel arrangements today?",
    },
  ]);
  const [waiting, setWaiting] = useState(false);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [ready, setReady] = useState<ReadyBooking | null>(null);
  const [quote, setQuote] = useState<ChatQuote | null>(null);
  const [sending, setSending] = useState(false);
  const [revising, setRevising] = useState(false);
  const client = useSyncExternalStore(subscribeChat, clientReady, serverReady);
  const savedChat = useSyncExternalStore(subscribeChat, readSavedChat, serverSavedChat);
  const [loaded, setLoaded] = useState(false);
  if (client && !loaded) {
    setLoaded(true);
    if (savedChat) {
      setMessages(savedChat.messages);
      if (savedChat.draft) setDraft(savedChat.draft);
      if (savedChat.ready) setReady(savedChat.ready);
      if (savedChat.quote) setQuote(savedChat.quote);
    }
  }
  /** Null until the live fleet has been read. The car picker stays hidden until then. */
  const [bookableKeys, setBookableKeys] = useState<string[] | null>(null);
  const [locationError, setLocationError] = useState("");
  const paused = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const guestsLock = useRef<number | null>(null);

  const starterChips = [
    { label: copy.chipBook || "Book A Ride", query: copy.chipBookQuery || "I would like to book a ride." },
    { label: copy.chipAirport || "Airport Transfers", query: "Can you explain your airport transfer services and meet & greet?" },
    { label: copy.chipFleet || "Executive Fleet", query: "Which luxury vehicles are in your electric fleet?" },
    { label: copy.chipCorporate || "Corporate Accounts", query: "How do corporate partner accounts work?" },
  ];

  useEffect(() => {
    let active = true;
    fetch("/api/vehicles/rates", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { vehicles?: OfferedVehicle[]; unavailable?: string[] } | null) => {
        if (!active || !data) return;
        const unavailable = new Set(Array.isArray(data.unavailable) ? data.unavailable : []);
        const open = bookableVehicles(Array.isArray(data.vehicles) ? data.vehicles : [], unavailable);
        const keys = open.map((offer) => offer.key);
        setBookableKeys(keys);
        if (keys.length > 0) return;
        setDraft((current) => clearVehicleSelection(current));
        setReady(null);
        setQuote(null);
        setMessages((current) => current.map((message) => (
          message.cars ? { ...message, cars: undefined, fleet: undefined, recommendedKey: undefined, recommendedKeys: undefined } : message
        )));
        try {
          const url = new URL(window.location.href);
          for (const key of ["vehicle", "vehicles", "vehicleId", "vehicleIds", "carId"]) url.searchParams.delete(key);
          window.history.replaceState(window.history.state, "", url);
          const raw = sessionStorage.getItem(CHAT_KEY);
          if (raw) {
            const saved = JSON.parse(raw) as { draft?: Record<string, unknown>; messages?: Message[] };
            if (saved.draft) saved.draft = clearVehicleSelection(saved.draft);
            if (Array.isArray(saved.messages)) {
              saved.messages = saved.messages.map((message) => (
                message.cars ? { ...message, cars: undefined, fleet: undefined, recommendedKey: undefined, recommendedKeys: undefined } : message
              ));
            }
            sessionStorage.setItem(CHAT_KEY, JSON.stringify(saved));
          }
        } catch {
          // the in-memory draft is already cleared
        }
      })
      .catch(() => {
        // The next concierge reply still carries the live car list.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!loaded || paused.current) return;
    try {
      sessionStorage.setItem(CHAT_KEY, JSON.stringify({ messages: messages.slice(-KEEP_MESSAGES), draft, ready, quote, at: Date.now() }));
    } catch {
      // storage is blocked or full: the chat works, it just does not survive a refresh
    }
  }, [loaded, messages, draft, ready, quote]);

  const scrollChatToEnd = useCallback(() => {
    const scroll = () => {
      const el = log.current;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    };
    scroll();
    window.requestAnimationFrame(() => window.requestAnimationFrame(scroll));
  }, []);

  useEffect(() => {
    scrollChatToEnd();
  }, [messages, waiting, ready, quote, scrollChatToEnd]);

  function getWhatsAppUrl(allMessages: Message[]) {
    const formatted = allMessages
      .map((m) => `${m.from === "guest" ? "Guest" : "Ecram Concierge"}: ${m.text}`)
      .join("\n\n");
    const intro = "Hello Ecram Execs Reservations,\nI would like to continue my journey inquiry:\n\n";
    return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(intro + formatted + "\n\n(Transferred from website concierge)")}`;
  }

  async function sendMessage(text: string, nextDraft?: Record<string, unknown>, patch?: (current: Message[]) => Message[]) {
    const trimmed = text.trim();
    if (!trimmed || waiting) return;

    paused.current = false;
    setRevising(false);
    const guestMessage: Message = { from: "guest", text: trimmed };
    const nextMessages = [...(patch ? patch(messages) : messages), guestMessage];
    setMessages(nextMessages);
    setWaiting(true);

    try {
      const activeDraft = nextDraft ?? draft;
      const res = await fetch("/api/concierge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: trimmed,
          conversationHistory: nextMessages.map((m) => ({
            role: m.from === "guest" ? "user" : "assistant",
            content: m.text,
          })),
          locale,
          draft: activeDraft,
          session: sessionId(),
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok && res.status !== 422) {
        throw new Error("Concierge request failed");
      }
      if (!data || typeof data !== "object") {
        throw new Error("Concierge request failed");
      }
      const updatedDraft =
        data.draft && typeof data.draft === "object"
          ? (data.draft as Record<string, unknown>)
          : activeDraft;
      if (data.draft && typeof data.draft === "object") setDraft(updatedDraft);
      if (Array.isArray(data.cars) && data.cars.length > 0) {
        setBookableKeys(data.cars.filter((key: unknown): key is string => typeof key === "string"));
      }
      if (res.status === 422) {
        setDraft((current) => clearVehicleSelection(current));
        setReady(null);
        setQuote(null);
      }
      if (data.fleetClosed === true || (res.status === 422 && !(Array.isArray(data.cars) && data.cars.length > 0))) {
        setBookableKeys([]);
        setDraft((current) => clearVehicleSelection(current));
        setReady(null);
        setQuote(null);
        setMessages((current) => current.map((message) => (
          message.cars ? { ...message, cars: undefined, fleet: undefined, recommendedKey: undefined, recommendedKeys: undefined } : message
        )));
        try {
          const url = new URL(window.location.href);
          for (const key of ["vehicle", "vehicles", "vehicleId", "vehicleIds", "carId"]) url.searchParams.delete(key);
          window.history.replaceState(window.history.state, "", url);
          const raw = sessionStorage.getItem(CHAT_KEY);
          if (raw) {
            const saved = JSON.parse(raw) as { draft?: Record<string, unknown> };
            if (saved.draft) {
              delete saved.draft.vehicle;
              delete saved.draft.vehicles;
              delete saved.draft.vehicleId;
              delete saved.draft.vehicleIds;
              delete saved.draft.carId;
              sessionStorage.setItem(CHAT_KEY, JSON.stringify(saved));
            }
          }
        } catch {
          // the in-memory draft is already cleared
        }
      }

      if (typeof data.ready === "boolean") {
        const finished = data.ready && data.summary && Array.isArray(data.form);
        setReady(finished ? { summary: data.summary, form: data.form } : null);
        setQuote(finished && isQuote(data.quote) ? data.quote : null);
      }

      const skippedExtras = isExtrasSkipReply(trimmed);
      const parsedAddons = parseExtrasCarousel(data as Record<string, unknown>);
      const apiWantsExtras =
        data.extras === true || data.extras === "true" || data.extras === 1 || Boolean(parsedAddons?.length);
      const extrasAlreadyAnswered =
        Array.isArray((data.draft as { extras?: unknown } | undefined)?.extras) ||
        Array.isArray(nextDraft?.extras);
      const showExtras = !skippedExtras && !extrasAlreadyAnswered && apiWantsExtras;
      const addonItems =
        parsedAddons && parsedAddons.length > 0
          ? parsedAddons
          : showExtras
            ? extrasCarouselFromCatalog(addOns, locale as Locale)
            : undefined;
      const carouselInteractive =
        data.extrasInteractive === true ||
        (data.carousel &&
          typeof data.carousel === "object" &&
          (data.carousel as { interactive?: unknown }).interactive === true);

      const guestsState = isGuestsPickerState(data.guestsPicker) ? data.guestsPicker : undefined;

      let pickerState = isLocationPickerState(data.locationPicker) ? data.locationPicker : undefined;
      if (!pickerState) {
        const replyText = typeof data.reply === "string" ? data.reply : "";
        const asksDestination = /\b(driven to|destination|drop ?off|where to|waarheen|afzetten)\b/i.test(replyText);
        const asksPickup = /\b(pick ?up|picked up|collection|where from|ophalen)\b/i.test(replyText);

        if (
          !updatedDraft.from &&
          (asksPickup || /^(one-way|oneway|by the hour|hourly)$/i.test(trimmed))
        ) {
          pickerState = { field: "from" };
        } else if (
          updatedDraft.from &&
          !updatedDraft.to &&
          updatedDraft.mode !== "hourly" &&
          asksDestination
        ) {
          pickerState = { field: "to" };
        }
      }

      if (typeof data.reply === "string" && copy.sameDropoff && data.reply.includes(copy.sameDropoff)) {
        setLocationError(copy.sameDropoff);
        if (!pickerState) pickerState = { field: "to" };
      } else if (!pickerState || pickerState.field !== "to") {
        setLocationError("");
      }

      setMessages((prev) => [
        ...prev,
        {
          from: "agent",
          text: data.reply || copy.noAnswer,
          handoff: data.handoff ?? false,
          cars: guestsState ? undefined : Array.isArray(data.cars) && data.cars.length > 0 ? data.cars : undefined,
          fleet: Array.isArray(data.fleet)
            ? data.fleet.flatMap((item: unknown) => {
                if (!item || typeof item !== "object") return [];
                const card = item as { key?: unknown; name?: unknown; image?: unknown; seats?: unknown; fare?: unknown };
                if (typeof card.key !== "string" || typeof card.name !== "string") return [];
                return [{
                  key: card.key,
                  name: card.name,
                  image: typeof card.image === "string" ? card.image : undefined,
                  seats: typeof card.seats === "number" ? card.seats : null,
                  fare: typeof card.fare === "string" ? card.fare : undefined,
                }];
              })
            : undefined,
          guestsPicker: guestsState,
          extras: showExtras,
          addons: addonItems,
          extrasInteractive: showExtras ? Boolean(carouselInteractive) : false,
          picker: data.picker === "at" && !updatedDraft.at ? "at" : undefined,
          locationPicker: pickerState,
          locationChoices: data.locationChoices === true,
          recommendedKeys: (() => {
            const fromCar =
              data.recommendedCar && typeof data.recommendedCar === "object" && Array.isArray((data.recommendedCar as { recommendedVehicleIds?: unknown }).recommendedVehicleIds)
                ? (data.recommendedCar as { recommendedVehicleIds: unknown[] }).recommendedVehicleIds.filter((id): id is string => typeof id === "string" && id.length > 0)
                : [];
            if (fromCar.length > 0) return fromCar;
            const fromBody = Array.isArray(data.recommendedVehicleIds)
              ? data.recommendedVehicleIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
              : [];
            if (fromBody.length > 0) return fromBody;
            return data.recommendedCar && typeof data.recommendedCar === "object" && typeof (data.recommendedCar as { key?: unknown }).key === "string"
              ? [(data.recommendedCar as { key: string }).key]
              : undefined;
          })(),
          recommendedKey:
            data.recommendedCar && typeof data.recommendedCar === "object" && typeof (data.recommendedCar as { key?: unknown }).key === "string"
              ? (data.recommendedCar as { key: string }).key
              : undefined,
          closeProtection: data.closeProtectionPicker === true && updatedDraft.closeProtection === undefined,
          closeProtectionRates:
            data.closeProtectionRates && typeof data.closeProtectionRates === "object"
              ? (data.closeProtectionRates as CloseProtectionRateOverrides)
              : undefined,
        },
      ]);
    } catch {
      if (guestsLock.current != null) {
        const index = guestsLock.current;
        guestsLock.current = null;
        setMessages((prev) => [
          ...prev.map((m, i) => (i === index ? { ...m, guestsLocked: false } : m)),
          { from: "agent", text: copy.noAnswer, handoff: true },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            from: "agent",
            text: copy.noAnswer,
            handoff: true,
          },
        ]);
      }
    } finally {
      setWaiting(false);
      field.current?.focus();
    }
  }

  function newConversation() {
    forgetSession();
    guestsLock.current = null;
    paused.current = false;
    setMessages([{ from: "agent", text: copy.welcome || "Good day. I am the Ecram Execs Concierge. How may I assist with your journey or travel arrangements today?" }]);
    setDraft({});
    setReady(null);
    setQuote(null);
    setRevising(false);
    setLocationError("");
    field.current?.focus();
  }

  function changeBooking() {
    setRevising(true);
    setMessages((prev) => {
      const last = prev.at(-1);
      if (last?.from === "agent" && last.text === copy.bookChangePrompt) return prev;
      return [...prev, { from: "agent", text: copy.bookChangePrompt }];
    });
    const input = field.current;
    if (!input) return;
    input.focus();
    input.scrollIntoView({ block: "nearest" });
  }

  function confirmExtras(picks: ExtraPick[]) {
    const next = { ...draft, extras: picks };
    setDraft(next);
    const line = extrasLine(addOns, picks);
    sendMessage(line ?? cardCopy.extrasSkip, next);
  }

  function confirmGuests(index: number, value: GuestsPickerValue) {
    if (waiting || guestsLock.current === index) return;
    guestsLock.current = index;
    const next = { ...draft, passengers: value.passengers, bags: value.bags, small: value.small };
    setDraft(next);
    sendMessage(guestsSummary(guestsCopy, value), next, (current) =>
      current.map((m, i) => (i === index ? { ...m, guestsPicker: value, guestsLocked: true } : m)),
    );
  }

  function chooseDate(value: string) {
    const when = new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    }).format(new Date(`${value}:00Z`));
    const next = { ...draft, at: value };
    setDraft(next);
    sendMessage(interpolate(copy.pickerMessagePickup, { when }), next);
  }

  function chooseLocation(
    pickerState: ConciergeLocationPickerState,
    selectedLabel: string,
    suggestion?: LocationSuggestion,
  ) {
    const cleanLabel = selectedLabel.trim();
    if (!cleanLabel) return;

    if (!suggestion?.id) return;

    const kind =
      suggestion.placeKind === "airport" ||
      suggestion.placeKind === "aviation" ||
      suggestion.placeKind === "station" ||
      suggestion.placeKind === "hotel" ||
      suggestion.placeKind === "place"
        ? suggestion.placeKind
        : suggestion.kind === "airport" || suggestion.kind === "station" || suggestion.kind === "hotel"
          ? suggestion.kind
          : "place";

    if (
      pickerState.field === "to" &&
      draft.mode !== "hourly" &&
      sameConciergePlace(
        { text: typeof draft.from === "string" ? draft.from : "", id: typeof draft.fromId === "string" ? draft.fromId : null, lat: typeof draft.fromLat === "number" ? draft.fromLat : null, lng: typeof draft.fromLng === "number" ? draft.fromLng : null },
        { text: cleanLabel, id: suggestion.id, lat: suggestion.lat ?? null, lng: suggestion.lng ?? null },
      )
    ) {
      setLocationError(copy.sameDropoff || "Your drop-off location cannot be the same as your pick-up location. Please select a different destination from the selector.");
      return;
    }
    setLocationError("");

    const next: Record<string, unknown> = { ...draft };
    if (pickerState.field === "to") {
      next.to = cleanLabel;
      next.toKind = kind;
      next.toId = suggestion.id;
      if (typeof suggestion.lat === "number") next.toLat = suggestion.lat;
      if (typeof suggestion.lng === "number") next.toLng = suggestion.lng;
    } else if (pickerState.field === "stop") {
      const prevStops = Array.isArray(draft.stops) ? draft.stops : [];
      next.stops = [...prevStops, { place: cleanLabel, wait: 0 }];
    } else {
      next.from = cleanLabel;
      next.fromKind = kind;
      next.fromId = suggestion.id;
      if (typeof suggestion.lat === "number") next.fromLat = suggestion.lat;
      if (typeof suggestion.lng === "number") next.fromLng = suggestion.lng;
    }

    setDraft(next);
    const spoken =
      pickerState.field === "to"
        ? locale === "nl"
          ? `Afzetten bij ${cleanLabel}`
          : `Drop-off at ${cleanLabel}`
        : pickerState.field === "stop"
          ? locale === "nl"
            ? `Tussenstop bij ${cleanLabel}`
            : `Stop at ${cleanLabel}`
          : locale === "nl"
            ? `Ophalen vanaf ${cleanLabel}`
            : `Pick up from ${cleanLabel}`;
    sendMessage(spoken, next);
  }

  function chooseCloseProtection(tier: CloseProtectionTierKey | null, rates?: CloseProtectionRateOverrides) {
    const names = addOns as AddOnsCopy;
    const next = { ...draft, closeProtection: tier ?? "none" };
    setDraft(next);
    if (!tier) {
      sendMessage(locale === "nl" ? "Close protection: geen" : "Close protection: None", next);
      return;
    }
    sendMessage(`Close protection: ${formatCloseProtectionOptionText(tier, names, rates)}`, next);
  }

  function carCountsOf(source: Record<string, unknown>): Record<string, number> {
    const counts: Record<string, number> = {};
    if (Array.isArray(source.vehicles)) {
      for (const item of source.vehicles) {
        if (!item || typeof item !== "object") continue;
        const key = typeof (item as { key?: unknown }).key === "string" ? (item as { key: string }).key : "";
        const count = Number((item as { count?: unknown }).count);
        if (key && Number.isInteger(count) && count > 0) counts[key] = count;
      }
    } else if (typeof source.vehicle === "string" && source.vehicle !== "advise") {
      counts[source.vehicle] = 1;
    }
    return counts;
  }

  function chooseCar(choice: string) {
    if (!conciergeCarStep((bookableKeys ?? []).map((item) => ({ key: item })), draft).chooseCar) return;
    if (choice === "advise") {
      const next: Record<string, unknown> = { ...draft, vehicle: "advise" };
      delete next.vehicles;
      setDraft(next);
      sendMessage(copy.carAnyMessage, next);
      return;
    }
    setCarCount(choice, 1);
  }

  function setCarCount(key: string, count: number) {
    const step = conciergeCarStep((bookableKeys ?? []).map((item) => ({ key: item })), draft);
    if (!step.chooseCar) return;
    const allowed = new Set((bookableKeys ?? []).flatMap((item) => [item, normalizeVehicleKey(item) ?? item]));
    if (!allowed.has(key) && !allowed.has(normalizeVehicleKey(key) ?? key)) return;
    const counts = carCountsOf(draft);
    if (count <= 0) delete counts[key];
    else counts[key] = Math.min(5, count);
    const vehicles = Object.entries(counts).map(([car, n]) => ({ key: car, count: n }));
    const next: Record<string, unknown> = { ...draft, vehicles, vehicle: vehicles[0]?.key };
    if (vehicles.length === 0) {
      delete next.vehicle;
      delete next.vehicles;
    }
    setDraft(next);
  }

  function confirmCars() {
    const step = conciergeCarStep((bookableKeys ?? []).map((item) => ({ key: item })), draft);
    if (!step.chooseCar) return;
    const counts = carCountsOf(draft);
    const vehicles = Object.entries(counts).map(([key, count]) => ({ key, count }));
    if (vehicles.length === 0) return;
    const allowed = new Set((bookableKeys ?? []).flatMap((item) => [item, normalizeVehicleKey(item) ?? item]));
    if (vehicles.some((pick) => !allowed.has(pick.key) && !allowed.has(normalizeVehicleKey(pick.key) ?? pick.key))) return;
    const next = { ...draft, vehicles, vehicle: vehicles[0].key };
    setDraft(next);
    const names = messages.flatMap((message) => message.fleet ?? []);
    const line = vehicles
      .map((pick) => `${pick.count} × ${names.find((car) => car.key === pick.key)?.name ?? pick.key}`)
      .join(", ");
    sendMessage(locale === "nl" ? `Ik wil graag ${line}.` : `I would like ${line}.`, next);
  }

  async function sendBooking() {
    if (!ready || sending) return;
    setSending(true);
    try {
      const data = new FormData();
      for (const [key, value] of ready.form) data.append(key, value);
      if (!data.get("chatSession")) data.set("chatSession", sessionId());
      const result = await submitQuote({ status: "idle" }, data);
      if (result.status === "success") {
        markBookingSent();
        paused.current = true;
        forgetChat();
        setDraft({});
        setReady(null);
        setQuote(null);
        setMessages((prev) => [...prev, { from: "agent", text: interpolate(copy.bookSent, { name: result.name, reference: result.reference }), link: result.href }]);
      } else {
        const reason = result.status === "error" ? Object.values(result.fieldErrors).filter(Boolean).join(" ") || result.message : "";
        setMessages((prev) => [...prev, { from: "agent", text: interpolate(copy.bookFailed, { reason }).replace("  ", " "), handoff: true }]);
      }
    } catch {
      setMessages((prev) => [...prev, { from: "agent", text: interpolate(copy.bookFailed, { reason: "" }).replace("  ", " "), handoff: true }]);
    } finally {
      setSending(false);
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = e.currentTarget.elements.namedItem("message") as HTMLInputElement;
    const value = input.value;
    input.value = "";
    sendMessage(value);
  }

  const guestsOpen = messages.some((m, i) => Boolean(m.guestsPicker) && !m.guestsLocked && i === messages.length - 1);
  const lastCars = messages.map((m) => Boolean(m.cars)).lastIndexOf(true);
  const lastExtras = messages
    .map((m) => Boolean(m.extras) || Boolean(m.addons && m.addons.length > 0))
    .lastIndexOf(true);

  return (
    <div className="flex flex-col flex-1 min-h-[460px] max-h-[560px]">
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-b-ink-600 bg-[linear-gradient(180deg,var(--color-ink-800),var(--color-ink-900))] px-[22px] py-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="relative grid size-12 shrink-0 place-items-center rounded-full border border-solid border-ink-400 bg-ink-950">
            <Image src="/assets/logo-mark.png" alt="" width={48} height={48} className="size-9" />
            <span className="live absolute bottom-0 left-0 size-3 rounded-full border-2 border-solid border-ink-800 bg-[#25D366]" aria-hidden="true"></span>
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="font-display text-[13px] tracking-[0.3em] text-white">{panelTitle}</span>
            <span className="text-[12px] text-ink-300">{panelSubtitle}</span>
          </div>
        </div>
        {messages.length > 1 && (
          <button
            type="button"
            onClick={newConversation}
            disabled={waiting || sending}
            className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-right text-[12px] text-ink-450 underline underline-offset-4 transition-colors hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            {copy.newChat}
          </button>
        )}
      </div>
      <div
        ref={log}
        role="log"
        aria-live="polite"
        className="flex-1 py-5 px-4 gap-4 flex flex-col overflow-y-auto text-[14px] md:px-6"
      >
        {messages.map((m, i) => {
          const isGuest = m.from === "guest";
          return (
            <Fragment key={i}>
              <div
                className={`flex flex-col max-w-[88%] ${isGuest ? "self-end items-end" : "self-start items-start"}`}
              >
                <div
                  className={`py-3 px-4.5 rounded-2xl leading-relaxed text-[14px] ${
                    isGuest
                      ? "bg-white text-ink-950 rounded-tr-xs font-medium shadow-sm"
                      : "border border-ink-500 bg-ink-800 text-ink-50 rounded-tl-xs shadow-sm"
                  }`}
                >
                  {m.text}
                </div>

                {m.link && (
                  <div className="mt-2.5">
                    <a
                      href={m.link}
                      className="inline-flex items-center gap-2 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-ink-950 no-underline shadow-2xs transition-colors hover:bg-ink-150"
                    >
                      <span>{copy.bookFollow}</span>
                      <span aria-hidden="true">→</span>
                    </a>
                  </div>
                )}

                {m.handoff && (
                  <div className="mt-2.5">
                    <a
                      href={getWhatsAppUrl(messages.slice(0, i + 1))}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-xs font-medium hover:bg-emerald-600/30 transition-colors shadow-2xs"
                    >
                      <WhatsAppIcon className="size-3.5 text-emerald-400" />
                      <span>{copy.whatsappCta || "Continue on WhatsApp"}</span>
                      <span aria-hidden="true">→</span>
                    </a>
                  </div>
                )}
              </div>

              {m.cars && i === lastCars && !guestsOpen && bookableKeys !== null && bookableKeys.length > 0 && (
                <div className="w-full min-w-0 max-w-full self-stretch">
                  <CarCarousel
                    keys={m.cars.filter((key) => bookableKeys.includes(key) || bookableKeys.includes(normalizeVehicleKey(key) ?? key))}
                    offers={m.fleet}
                    selected={typeof draft.vehicle === "string" ? draft.vehicle : undefined}
                    counts={carCountsOf(draft)}
                    onChoose={chooseCar}
                    onCount={setCarCount}
                    onConfirm={confirmCars}
                    confirmLabel={copy.carContinue}
                    fewerLabel={copy.carFewer}
                    moreLabel={copy.carMore}
                    fleetDict={fleetDict}
                    locale={locale as Locale}
                    at={typeof draft.at === "string" ? draft.at : undefined}
                    hours={typeof draft.hours === "number" ? draft.hours : undefined}
                    kindOfRide={draft.mode === "hourly" ? "hourly" : "oneway"}
                    recommendedKey={m.recommendedKey}
                    recommendedKeys={m.recommendedKeys}
                    recommendedLabel={locale === "nl" ? "Aanbevolen" : "Recommended"}
                    copy={{
                      label: cardCopy.stepCar,
                      choose: copy.carChoose,
                      chosen: copy.carChosen,
                      prev: copy.carPrev,
                      next: copy.carNext,
                      slide: copy.carSlide,
                      noPreference: cardCopy.noPreference,
                      seatsUpTo: cardCopy.seatsUpTo,
                      rate: cardCopy.carRate,
                      rateDay: cardCopy.carRateDay,
                      weekday: cardCopy.rateWeekday,
                      saturday: cardCopy.rateSaturday,
                      sunday: cardCopy.rateSunday,
                      details: cardCopy.carDetails,
                      close: fleetDict.galleryClose,
                    }}
                  />
                </div>
              )}

              {(m.extras || (m.addons && m.addons.length > 0)) && i === lastExtras && (
                <div className="w-full min-w-0 self-stretch">
                  <ExtrasCarousel
                    names={addOns}
                    locale={locale as Locale}
                    items={m.addons?.length ? m.addons : extrasCarouselFromCatalog(addOns, locale as Locale)}
                    disabled={waiting || sending}
                    interactive={m.extrasInteractive === true}
                    onConfirm={confirmExtras}
                    copy={{
                      label: cardCopy.reviewExtras || "Add-ons",
                      price: cardCopy.extrasPrice || "{price} excl. {rate}% BTW / VAT",
                      priceFrom: "from {price} excl. {rate}% BTW / VAT",
                      add: cardCopy.extrasAdd || "Add",
                      added: cardCopy.extrasAdded || "Added",
                      fewer: cardCopy.extrasFewer || "Fewer {item}",
                      more: cardCopy.extrasMore || "More {item}",
                      selection: cardCopy.extrasSelection || "Selection",
                      continue: cardCopy.extrasContinue || "Continue",
                      skip: cardCopy.extrasSkip || "Skip, no add-ons",
                      prev: copy.carPrev,
                      next: copy.carNext,
                      slide: copy.carSlide,
                    }}
                  />
                </div>
              )}

              {m.guestsPicker && !m.guestsLocked && i === messages.length - 1 && (
                <div className="w-full min-w-0 max-w-full self-stretch">
                  <ConciergeGuestsCard
                    value={m.guestsPicker}
                    copy={guestsCopy}
                    locked={Boolean(m.guestsLocked)}
                    disabled={waiting || sending}
                    onDone={(value) => confirmGuests(i, value)}
                  />
                </div>
              )}

              {m.locationPicker && i === messages.length - 1 && !waiting && (
                <div className="self-stretch">
                  <ConciergeLocationPicker
                    picker={m.locationPicker}
                    locale={locale}
                    error={locationError}
                    chooseFromList={copy.pickLocationFromList}
                    poweredByGoogle={cardCopy.poweredByGoogle}
                    onSelect={(selectedLabel, suggestion) =>
                      chooseLocation(m.locationPicker!, selectedLabel, suggestion)
                    }
                    onExpand={scrollChatToEnd}
                  />
                </div>
              )}

              {m.closeProtection && i === messages.length - 1 && !waiting && draft.closeProtection === undefined && (
                <div className="self-stretch">
                  <CloseProtectionPicker
                    value={null}
                    names={addOns as AddOnsCopy}
                    manualNote={cardCopy.closeProtectionManual || ""}
                    closeProtectionRates={m.closeProtectionRates}
                    onChange={(tier) => chooseCloseProtection(tier, m.closeProtectionRates)}
                  />
                </div>
              )}

              {m.locationChoices && i === messages.length - 1 && !waiting && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => sendMessage(copy.changePickup || "Pick-up (FROM)")}
                    className="px-3.5 py-1.5 rounded-full border border-ink-400 bg-ink-800 text-ink-100 hover:text-ink-950 hover:border-white hover:bg-white text-xs font-medium transition-colors cursor-pointer"
                  >
                    {copy.changePickup || "Pick-up (FROM)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => sendMessage(copy.changeDropoff || "Drop-off (TO)")}
                    className="px-3.5 py-1.5 rounded-full border border-ink-400 bg-ink-800 text-ink-100 hover:text-ink-950 hover:border-white hover:bg-white text-xs font-medium transition-colors cursor-pointer"
                  >
                    {copy.changeDropoff || "Drop-off (TO)"}
                  </button>
                </div>
              )}

              {m.picker && i === messages.length - 1 && !waiting && (
                <div className="self-stretch">
                  <DatePrompt
                    locale={locale}
                    onChoose={chooseDate}
                    leadMinutes={leadMinutes}
                    leadNotice={leadNotice}
                    copy={{ label: copy.pickerPickup, use: copy.pickerUse, picker: dateTimeCopy }}
                    onOpen={scrollChatToEnd}
                  />
                </div>
              )}
            </Fragment>
          );
        })}

        {messages.length === 1 && !waiting && (
          <div className="pt-2 flex flex-wrap gap-2">
            {starterChips.map((chip, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => sendMessage(chip.query)}
                className="px-3.5 py-1.5 rounded-full border border-ink-400 bg-ink-800 text-ink-100 hover:text-ink-950 hover:border-white hover:bg-white text-xs font-medium transition-colors cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}

        {ready && (
          <section role="group" aria-labelledby="concierge-card-title" className="self-start w-full max-w-[94%] rounded-2xl border border-ink-600 bg-ink-850 p-4 text-[13px] text-ink-150">
            <h3 id="concierge-card-title" className="m-0 font-display text-[12px] uppercase tracking-[0.24em] text-ink-300">
              {copy.bookTitle}
            </h3>
            <BookingRows summary={ready.summary} c={cardCopy} />
            {quote && <FareBreakdown quote={quote} titled />}
            <p className="mt-3 mb-0 text-[12px] leading-relaxed text-ink-400">
              {cardCopy.privacyNote}{" "}
              <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-white">
                {cardCopy.privacyLink}
              </a>
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={sendBooking}
                disabled={sending || waiting}
                className="cursor-pointer rounded-xl bg-white px-4 py-2 text-[13px] font-semibold text-ink-950 transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {sending ? copy.bookSending : copy.bookSend}
              </button>
              <button
                type="button"
                onClick={changeBooking}
                disabled={sending || waiting}
                className="cursor-pointer rounded-xl border border-ink-600 bg-transparent px-4 py-2 text-[13px] font-medium text-ink-200 transition-colors hover:border-ink-400 hover:text-white disabled:opacity-50"
              >
                {copy.bookChange}
              </button>
            </div>
          </section>
        )}

        {waiting && (
          <div className="py-3 px-4 border border-ink-750 bg-ink-850/60 rounded-2xl rounded-tl-xs self-start text-ink-450 flex items-center gap-2.5 text-[12px]">
            <span className="typing gap-1 inline-flex" aria-label={copy.isTyping}>
              <span />
              <span />
              <span />
            </span>
          </div>
        )}
      </div>

      <p className="m-0 border-t border-t-ink-700 px-5 py-2 text-[11px] leading-snug text-ink-300">
        {interpolate(copy.storedNote, { days: keepDays })}{" "}
        <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-white">
          {cardCopy.privacyLink}
        </a>
      </p>

      <form className="flex items-center gap-2.5 border-t border-t-ink-600 bg-ink-850 p-3" onSubmit={onSubmit}>
        <label className="flex-1 flex">
          <span className="overflow-hidden [clip:rect(0px,0px,0px,0px)] h-px absolute w-px">{copy.inputLabel}</span>
          <input
            ref={field}
            className="min-h-[48px] min-w-0 flex-1 rounded-full border border-solid border-ink-500 bg-ink-950 px-5 py-0 text-[15px] text-white outline-none transition-colors placeholder:text-ink-400 focus:border-white md:text-[14px]"
            name="message"
            type="text"
            placeholder={revising ? copy.bookChangeHint : copy.inputPlaceholder}
            maxLength={500}
            autoComplete="off"
          />
        </label>
        <button
          className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-white text-ink-950 shadow-md transition-transform hover:scale-105 disabled:opacity-40 disabled:hover:scale-100"
          type="submit"
          aria-label={copy.send}
          disabled={waiting}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      </form>
    </div>
  );
}

function FareBreakdown({ quote, titled }: { quote: ChatQuote; titled: boolean }) {
  return (
    <div className={titled ? "mt-3 border-t border-ink-700 pt-3" : "mt-3"}>
      {titled && <p className="m-0 text-[11px] font-semibold tracking-[0.18em] text-ink-300 uppercase">{quote.heading}</p>}
      <dl className="m-0 mt-2">
        {quote.lines.map((line, index) => (
          <div key={`${index}-${line.label}`} className={`flex items-baseline justify-between gap-3 py-1 ${line.divider ? "mt-1 border-t border-ink-700 pt-2" : ""}`}>
            <dt className="min-w-0 break-words text-ink-300">{line.label}</dt>
            <dd className="m-0 shrink-0 font-mono text-white tabular-nums">{line.amount}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-ink-600 pt-2 font-semibold text-white">
        <span>{quote.totalLabel}</span>
        <span className="font-mono tabular-nums">{quote.total}</span>
      </div>
      {quote.notice ? <p className="m-0 mt-2 text-xs leading-5 text-ink-300">{quote.notice}</p> : null}
    </div>
  );
}

function BookingRows({ summary: b, c }: { summary: Summary; c: CardCopy }) {
  const small = b.small ?? 0;
  const total = b.bags + small;
  const guests = b.passengers === 1 ? c.guestOne : interpolate(c.guestMany, { count: b.passengers });
  const all = total === 1 ? c.bagOne : interpolate(c.bagMany, { count: total });
  const party = `${guests} · ${all} ${interpolate(c.bagSplit, { large: b.bags, small })}`;
  const places =
    b.mode === "hourly"
      ? []
      : [b.from, ...b.stops.map((s) => `${s.place}${s.wait ? ` (${interpolate(c.waitMinutes, { minutes: s.wait })})` : ""}`), b.to]
          .map((place) => place.trim())
          .filter(Boolean);
  const stopLine = (place: string, index: number) =>
    `${index === 0 ? c.reviewPickup : index === places.length - 1 ? c.reviewDropoff : interpolate(c.reviewStop, { number: index })}: ${place}`;
  const route =
    b.mode === "hourly"
      ? [b.from.trim() ? `${c.reviewPickup}: ${b.from.trim()}` : "", b.hours ? interpolate(c.asDirected, { hours: b.hours }) : ""].filter(Boolean).join("\n")
      : places.map(stopLine).join("\n");
  const rows: [string, string][] = [
    [c.summaryRoute, route],
    [c.summaryWhen, b.when],
  ];
  if (b.returning) rows.push([c.summaryReturn, b.returning]);
  rows.push([c.summaryParty, party], [c.stepCar, b.car ?? c.noPreference]);
  if (b.flight) rows.push([c.summaryFlight, b.flight]);
  rows.push([c.stepDetails, `${b.name}\n${b.email}\n${b.phone}`]);
  if (b.passengerName) rows.push([c.passengerName, [b.passengerName, b.passengerPhone].filter(Boolean).join("\n")]);
  if (b.extras) rows.push([c.reviewExtras, b.extras]);
  if (b.closeProtection) rows.push([c.closeProtection || "Close protection", b.closeProtection]);
  if (b.company) rows.push([c.company || "Company", b.company]);
  if (b.kvk) rows.push([c.kvk || "KVK", b.kvk]);
  if (b.notes) rows.push([c.notes, b.notes]);
  return (
    <dl className="m-0 mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ink-400">{label}</dt>
          <dd className="m-0 min-w-0 whitespace-pre-line break-words text-white">{value}</dd>
        </div>
      ))}
    </dl>
  );
}