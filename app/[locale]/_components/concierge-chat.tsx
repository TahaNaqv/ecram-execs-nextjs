"use client";

import Image from "next/image";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import type { Summary } from "@/lib/concierge/booking";
import { interpolate } from "@/lib/i18n/interpolate";
import { submitQuote } from "@/lib/quotes/actions";
import { markBookingSent } from "./booking/sent";
import { capacityProblem } from "./booking/trip";
import type { FleetDictionary } from "./booking/vehicle-details";
import type { DateTimeCopy } from "@/components/date-time-field";
import { CarCarousel } from "./concierge-cars";
import { ExtrasCarousel, extrasCarouselFromCatalog, type ExtrasCarouselItem } from "./concierge-extras";
import { extrasLine, type ExtraNames, type ExtraPick } from "@/lib/pricing/extras";
import { DatePrompt } from "./concierge-date";
import type { Locale } from "@/lib/i18n/config";

type Message = {
  from: "guest" | "agent";
  text: string;
  handoff?: boolean;
  /** The cars to show under this message, as a carousel to choose from (fleet keys) */
  cars?: string[];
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
};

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
  newChat: string;
  storedNote: string;
  pickerPickup: string;
  pickerUse: string;
  pickerMessagePickup: string;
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
};

/** What the server says is ready to send: the card's contents and the fields the booking form's action takes. */
type ReadyBooking = { summary: Summary; form: [string, string][] };

/**
 * Each chat is its own session: an anonymous random id and the conversation, kept in this browser tab only (sessionStorage
 * is per tab and ends with it), so two visitors, or two tabs, never share a conversation, and a refresh does not lose a
 * booking in progress. Nothing is kept on our servers.
 */
const SESSION_KEY = "ee-concierge-session";
const CHAT_KEY = "ee-concierge-chat";
const KEEP_MS = 3 * 60 * 60_000;
const KEEP_MESSAGES = 60;
const SESSION_ID = /^[a-f0-9]{32}$/;
let memorySession: string | null = null; // when storage is blocked: one id for this page load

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

const WHATSAPP_NUMBER = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || "31627133700";

function WhatsAppIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
    </svg>
  );
}

export function ConciergeChat({ copy, locale, card: cardCopy, fleetDict, addOns, dateTimeCopy, privacyHref, keepDays, panelTitle, panelSubtitle }: { copy: Copy; locale: string; card: CardCopy; fleetDict: FleetDictionary; addOns: ExtraNames; dateTimeCopy: DateTimeCopy; privacyHref: string; keepDays: number; panelTitle: string; panelSubtitle: string }) {
  const [messages, setMessages] = useState<Message[]>([
    {
      from: "agent",
      text: copy.welcome || "Good day. I am the Ecram Execs Concierge. How may I assist with your journey or travel arrangements today?",
    },
  ]);
  const [waiting, setWaiting] = useState(false);
  // The booking being taken in the chat: the model fills it in, the server checks it, and the visitor sends it from the card
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [ready, setReady] = useState<ReadyBooking | null>(null);
  const [quote, setQuote] = useState<ChatQuote | null>(null);
  const [sending, setSending] = useState(false);
  // "Change something" leaves the card up and asks, in the thread, what to change
  const [revising, setRevising] = useState(false);
  // Whether this tab's saved conversation has been looked at yet, and whether saving is paused (after a booking was sent,
  // the details it held are not kept)
  const [loaded, setLoaded] = useState(false);
  const paused = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // Suggestions for quick interaction
  const starterChips = [
    { label: copy.chipBook || "Book A Ride", query: copy.chipBookQuery || "I would like to book a ride." },
    { label: copy.chipAirport || "Airport Transfers", query: "Can you explain your airport transfer services and meet & greet?" },
    { label: copy.chipFleet || "Executive Fleet", query: "Which luxury vehicles are in your electric fleet?" },
    { label: copy.chipCorporate || "Corporate Accounts", query: "How do corporate partner accounts work?" },
  ];

  // Pick up this tab's conversation after a refresh (read here, not while rendering, so the page and the browser agree on the first draw)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(CHAT_KEY);
      if (!raw) {
        setLoaded(true);
        return;
      }
      let saved: { messages?: unknown; at?: unknown; draft?: unknown; ready?: { summary?: unknown; form?: unknown }; quote?: unknown } | null;
      try {
        saved = JSON.parse(raw);
      } catch {
        sessionStorage.removeItem(CHAT_KEY);
        setLoaded(true);
        return;
      }
      if (saved && Array.isArray(saved.messages) && saved.messages.length > 0 && Date.now() - Number(saved.at) < KEEP_MS) {
        const restored = (saved.messages as unknown[])
          .filter((m): m is Message => !!m && typeof m === "object" && ((m as Message).from === "guest" || (m as Message).from === "agent") && typeof (m as Message).text === "string")
          .slice(-KEEP_MESSAGES);
        if (restored.length > 0) {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's storage is an outside system, read once after the first draw
          setMessages(restored);
          if (saved.draft && typeof saved.draft === "object") setDraft(saved.draft as never);
          if (saved.ready?.summary && Array.isArray(saved.ready.form)) setReady(saved.ready as never);
          if (saved.ready?.summary && Array.isArray(saved.ready.form) && isQuote(saved.quote)) setQuote(saved.quote);
        }
      }
    } catch {
      try {
        sessionStorage.removeItem(CHAT_KEY);
      } catch {
        /* ignore */
      }
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded || paused.current) return;
    try {
      sessionStorage.setItem(CHAT_KEY, JSON.stringify({ messages: messages.slice(-KEEP_MESSAGES), draft, ready, quote, at: Date.now() }));
    } catch {
      // storage is blocked or full: the chat works, it just does not survive a refresh
    }
  }, [loaded, messages, draft, ready, quote]);

  // Auto-scroll when messages or typing state changes
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, waiting, ready, quote]);

  function getWhatsAppUrl(allMessages: Message[]) {
    const formatted = allMessages
      .map((m) => `${m.from === "guest" ? "Guest" : "Ecram Concierge"}: ${m.text}`)
      .join("\n\n");
    const intro = "Hello Ecram Execs Reservations,\nI would like to continue my journey inquiry:\n\n";
    return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(intro + formatted + "\n\n(Transferred from website concierge)")}`;
  }

  async function sendMessage(text: string, nextDraft?: Record<string, unknown>) {
    const trimmed = text.trim();
    if (!trimmed || waiting) return;

    paused.current = false;
    setRevising(false);
    const guestMessage: Message = { from: "guest", text: trimmed };
    const nextMessages = [...messages, guestMessage];
    setMessages(nextMessages);
    setWaiting(true);

    try {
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
          draft: nextDraft ?? draft,
          session: sessionId(),
        }),
      });

      if (!res.ok) {
        throw new Error("Concierge request failed");
      }

      const data = await res.json();
      // The server answers with the booking as it now stands, and whether it is complete
      if (data.draft && typeof data.draft === "object") setDraft(data.draft);
      // A reply that never says whether the booking is ready (a network failure) leaves the card where it was.
      if (typeof data.ready === "boolean") {
        const finished = data.ready && data.summary && Array.isArray(data.form);
        setReady(finished ? { summary: data.summary, form: data.form } : null);
        // The receipt arrives with the finished card, and only then
        setQuote(finished && isQuote(data.quote) ? data.quote : null);
      }
      // Show the extras carousel only when the API says so — never force it back after Skip / "no add-ons".
      const replyText = typeof data.reply === "string" ? data.reply : "";
      const skippedExtras = isExtrasSkipReply(trimmed);
      const askedExtrasDirect =
        !skippedExtras &&
        /\b(add[\s-]?ons?|extras?|champagne|chocolates?|flowers?|newspapers?|(images?|photos?|pictures?).{0,40}(add|extra|pric)|(add|extra).{0,40}(images?|photos?|pictures?|pric))\b/i.test(
          trimmed,
        );
      const replyAboutExtras =
        !skippedExtras &&
        /\b(add[\s-]?ons?|extras?|mo[eë]t|bijboekingen|photos?\s+and\s+pric|pictures?\s+and\s+pric|(photos?|pictures?).{0,24}pric|with prices?\s*\(before|carousel\s+below|choose from the list below|list below)\b/i.test(
          replyText,
        );
      const recentAddonTopic = nextMessages.some((m) =>
        /\b(add[\s-]?ons?|extras?|champagne|mo[eë]t|chocolates?|flowers?|newspapers?|bijboekingen|carousel\s+below)\b/i.test(
          m.text,
        ),
      );
      const priceFollowUp =
        !skippedExtras &&
        recentAddonTopic &&
        /\b(pric(?:e|es|ing)?|proces|prises?|prize|cost|how\s+much|prijs|show|list|all|them|with|photos?|pictures?)\b/i.test(
          trimmed,
        );
      const parsedAddons = parseExtrasCarousel(data as Record<string, unknown>);
      const apiWantsExtras =
        data.extras === true || data.extras === "true" || data.extras === 1 || Boolean(parsedAddons?.length);
      // Never re-open the carousel after a skip, a typed pick ("1 × …"), or when extras are already on the draft.
      const extrasAlreadyAnswered = Array.isArray((data.draft as { extras?: unknown } | undefined)?.extras) || Array.isArray(nextDraft?.extras);
      const showExtras =
        !skippedExtras &&
        !extrasAlreadyAnswered &&
        (apiWantsExtras || askedExtrasDirect || replyAboutExtras || priceFollowUp);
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
      setMessages((prev) => [
        ...prev,
        {
          from: "agent",
          text: data.reply || copy.noAnswer,
          handoff: data.handoff ?? false,
          cars: Array.isArray(data.cars) && data.cars.length > 0 ? data.cars : undefined,
          extras: showExtras,
          addons: addonItems,
          extrasInteractive: showExtras ? Boolean(carouselInteractive) : false,
          picker: data.picker === "at" ? "at" : undefined,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          from: "agent",
          text: copy.noAnswer,
          handoff: true,
        },
      ]);
    } finally {
      setWaiting(false);
      field.current?.focus();
    }
  }

  /** A fresh conversation: its own new session, and nothing of the old one kept. */
  function newConversation() {
    forgetSession();
    paused.current = false;
    setMessages([{ from: "agent", text: copy.welcome || "Good day. I am the Ecram Execs Concierge. How may I assist with your journey or travel arrangements today?" }]);
    setDraft({});
    setReady(null);
    setQuote(null);
    setRevising(false);
    field.current?.focus();
  }

  /**
   * The card stays, with the request as it is, and the visitor says what to change in the message box. The next message
   * goes to the concierge with the draft, which is how a detail is updated. Focusing alone is easy to miss: the box is
   * usually already focused from the reply that showed the card.
   */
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

  /** The visitor confirms the add-on carousel: the picks go on the draft, and are said in the chat as their own words. */
  function confirmExtras(picks: ExtraPick[]) {
    const next = { ...draft, extras: picks };
    setDraft(next);
    const line = extrasLine(addOns, picks);
    sendMessage(line ?? cardCopy.extrasSkip, next);
  }

  /** The visitor chooses a date and time in the calendar: it goes into the draft and is said in the chat as their own words. */
  function chooseDate(value: string) {
    const when = new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC", // the date and time are read as they are written: Netherlands time, whatever zone this browser is in
    }).format(new Date(`${value}:00Z`));
    const next = { ...draft, at: value };
    setDraft(next);
    sendMessage(interpolate(copy.pickerMessagePickup, { when }), next);
  }

  /** The visitor picks a car in the carousel: it goes into the draft and is said in the chat as their own words. */
  function chooseCar(choice: string, name: string | null) {
    const pax = typeof draft.passengers === "number" ? draft.passengers : 1;
    const bags = typeof draft.bags === "number" ? draft.bags : null;
    const fit = capacityProblem(choice, pax, bags);
    if (choice !== "advise" && (fit.luggage || fit.passengers)) {
      setMessages((prev) => [...prev, { from: "agent", text: copy.unfitCar || "This car cannot take that luggage. Please choose another." }]);
      return;
    }
    const next = { ...draft, vehicle: choice };
    setDraft(next);
    sendMessage(name ? interpolate(copy.carMessage, { car: name }) : copy.carAnyMessage, next);
  }

  /** The visitor's own press of the button: the same action the booking form uses, with the same checks. */
  async function sendBooking() {
    if (!ready || sending) return;
    setSending(true);
    try {
      const data = new FormData();
      for (const [key, value] of ready.form) data.append(key, value);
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
      {/* Active Conversation Messages Area */}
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

                {/* The sent booking's own page: the review is followed there, and the booking manager's messages arrive there */}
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

                {/* WhatsApp transfer button when query requires personal touch */}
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
              {/* The cars, to look at and choose from: only under the latest message that asks for them */}
              {m.cars && i === lastCars && (
                <div className="self-stretch">
                  <CarCarousel
                    keys={m.cars}
                    selected={typeof draft.vehicle === "string" ? draft.vehicle : undefined}
                    onChoose={chooseCar}
                    fleetDict={fleetDict}
                    locale={locale as Locale}
                    at={typeof draft.at === "string" ? draft.at : undefined}
                    hours={typeof draft.hours === "number" ? draft.hours : undefined}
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
              {/* Inline add-ons carousel under the latest extras message (same full-width strip as cars). */}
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
              {/* A date and time to choose: only under the last message of the chat, so it is gone once the visitor has answered */}
              {m.picker && i === messages.length - 1 && !waiting && (
                <div className="self-stretch">
                  <DatePrompt
                    locale={locale}
                    onChoose={chooseDate}
                    copy={{ label: copy.pickerPickup, use: copy.pickerUse, picker: dateTimeCopy }}
                  />
                </div>
              )}
            </Fragment>
          );
        })}

        {/* Starter suggestion chips when only the welcome message is present */}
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

        {/* The receipt is part of the finished booking card, after every detail, including add-ons, is in. */}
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

        {/* Typing indicator */}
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

      {/* What happens to the conversation, before anything is typed into it */}
      <p className="m-0 border-t border-t-ink-700 px-5 py-2 text-[11px] leading-snug text-ink-300">
        {interpolate(copy.storedNote, { days: keepDays })}{" "}
        <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-white">
          {cardCopy.privacyLink}
        </a>
      </p>

      {/* Input bar */}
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
