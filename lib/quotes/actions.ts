"use server";

import { and, count, eq, gt } from "drizzle-orm";
import { after } from "next/server";
import { db, schema } from "@/lib/db";
import type { QuoteRequest } from "@/lib/db/schema";
import { linkChatToRequest, SESSION_ID } from "@/lib/concierge/store";
import { confirmToClient, notifyNewQuote } from "@/lib/email";
import { keysOutsideBookable } from "@/lib/fleet/bookable";
import { unavailableExtraKeys } from "@/lib/addons/offers";
import { bookableFleet, bookableVehicleKeys, fleetCanTowTrailer, trailerOffer, unknownFleetKeys } from "@/lib/fleet/catalog";
import { recommendBookableVehicles } from "@/lib/fleet/bookable";
import { hasTrailer } from "@/lib/pricing/extras";
import { allocationFor } from "@/lib/fleet/vehicles";
import { browserMapKey, routeMapLinks, type RouteMapLinks } from "@/lib/fleet/map";
import { visitor } from "@/lib/request-meta";
import { dictionaryFromForm } from "@/lib/i18n/get-dictionary";
import { bookingRules, currentTerms, leadMinutesFrom, leadTooSoonMessage, minHoursFrom } from "@/lib/admin/booking-rules";
import { applySubmittedCloseProtectionMetadata, priceForRequest, resolveSubmittedCloseProtection } from "@/lib/pricing/quote";
import { createQuoteRequest, NoVehicleError } from "./create";
import { confirmIfAutomatic, consentFromForm, markAnnounced, payAtBooking, planForNewBooking } from "@/lib/mollie/booking";
import { guestPath } from "./guest-link";

import { readStops } from "./stops";
import { quoteSchema, type QuoteField } from "./validation";

/** The booking's private page, or nothing when the link cannot be made (no secret configured): the booking is in either way. */
function safeGuestPath(request: { id: string; reference: string; locale: "en" | "nl" }): string | undefined {
  try {
    return guestPath(request, request.locale);
  } catch (err) {
    console.error("[booking] no private link for", request.reference, err);
    return undefined;
  }
}

export type QuoteFormState =
  | { status: "idle" }
  | {
      status: "error";
      message: string;
      fieldErrors: Partial<Record<QuoteField, string>>;
      values: Record<string, string>;
      attempt: number;
    }
  | {
      status: "success";
      reference: string;
      name: string;
      map?: RouteMapLinks | null;
      price?: { total: number; exact: boolean } | null;
      /** The booking's private page, where the visitor follows the review (the client, 8 Nov 2026) */
      href?: string;
      /** Mollie's page for the payment at booking (the client's rules of 15 Nov 2026): opened beside the confirmation */
      payUrl?: string;
      /** Book and pay was chosen: the confirmation stays up even when checkout could not be opened */
      payNow?: boolean;
      /** The details-step newsletter tick: Brevo's confirmation email is on its way, and the booking itself is unaffected */
      newsletterPendingConfirmation?: boolean;
    };

const FIELDS = [
  // No "returnAt": the client takes no return journeys, so one sent anyway is not read
  "collection", "destination", "pickupAt", "service", "durationHours", "passengers", "luggage", "handLuggage", "flightNumber",
  "pickupPlaceId", "destinationPlaceId", "name", "email", "phoneCountry", "phone", "passengerName", "passengerPhoneCountry",
  "passengerPhone", "vehicle", "vehicles", "extras", "notes", "hearAbout", "locale", "entity", "entityKvk",
  // The two tick boxes: without them here, close protection and newsletter consent were dropped (the client, 29 Nov 2026)
  "closeProtection", "closeProtectionSelected", "closeProtectionTier", "closeProtectionLabel", "closeProtectionRateCents",
  "marketingConsent",
] as const;
const RATE_LIMIT = { max: 5, windowMinutes: 15 };

export async function submitQuote(prev: QuoteFormState, formData: FormData): Promise<QuoteFormState> {
  // The visitor's language came in with the form; every message below is theirs to read.
  const dict = await dictionaryFromForm(formData);
  const t = dict.forms;
  const values = Object.fromEntries(FIELDS.map((f) => [f, String(formData.get(f) ?? "")]));
  if (values.hearAbout === "other") {
    const detail = String(formData.get("hearAboutOther") ?? "").trim();
    values.hearAbout = detail ? `other: ${detail.slice(0, 100)}` : "other";
  } else if (values.hearAbout && !["google", "recommendation", "social", "corporate"].includes(values.hearAbout)) {
    values.hearAbout = "";
  }
  
  const attempt = prev.status === "error" ? prev.attempt + 1 : 1;
  const fail = (message: string, fieldErrors: Partial<Record<QuoteField, string>> = {}) =>
    ({ status: "error", message, fieldErrors, values, attempt }) as const;

  // Honeypot: real visitors never see or fill this field
  if (String(formData.get("company_website") ?? "") !== "") {
    return { status: "success", reference: "EE-RECEIVED", name: values.name };
  }

  // Settings → Booking rules: lead time, included waiting (stop options), cancellation window.
  const rules = await bookingRules().catch((err) => {
    console.error("[quote] booking rules unavailable", err);
    return null;
  });
  if (!rules) return fail(t.quoteServerError);
  const leadMinutes = leadMinutesFrom(rules);
  const tooSoon = leadTooSoonMessage(rules, t);
  const minHours = minHoursFrom(rules);
  // The stops on the way, each with the minutes to wait there (at most five; see lib/quotes/stops.ts)
  const { destinations, destinationWaits } = readStops(formData, rules.waitingMinutes);

  const tripPurpose = String(formData.get("tripPurpose") ?? "");
  const parsed = quoteSchema({ ...t, pickupTooSoon: tooSoon }, destinations, leadMinutes, minHours).safeParse({
    ...values,
    passengers: values.passengers || undefined,
    vehicle: values.vehicle || undefined,
    notes: values.notes || undefined,
    // A private occasion is not a company booking, even if a company name was left in the draft
    entity: tripPurpose === "private" ? undefined : values.entity || undefined,
    entityKvk: tripPurpose === "private" ? undefined : values.entityKvk || undefined,
    service: tripPurpose === "private" && values.service === "business_travel" ? "private_occasion" : values.service,
  });
  if (parsed.success) {
    const chosen = [parsed.data.vehicle, ...(parsed.data.vehicles ?? []).map((car) => car.key)].filter((key): key is string => Boolean(key));
    const open = await bookableVehicleKeys();
    if ((await unknownFleetKeys(chosen)).length > 0) return fail(t.checkHighlighted);
    if (keysOutsideBookable(chosen, open).length > 0) return fail(t.checkHighlighted);
    if (open.length === 0) return fail(t.checkHighlighted);
    if ((await unavailableExtraKeys(parsed.data.extras)).length > 0) {
      return fail(t.checkHighlighted, { extras: dict.booking.addonUnavailable });
    }
    if (hasTrailer(parsed.data.extras) && !(await trailerOffer()).available) {
      return fail(t.checkHighlighted, { extras: dict.booking.trailerComingSoon });
    }
    if (hasTrailer(parsed.data.extras)) {
      const keys = parsed.data.vehicles?.length ? parsed.data.vehicles.map((car) => car.key) : [parsed.data.vehicle ?? ""];
      const advise = parsed.data.vehicle === "advise" && !parsed.data.vehicles?.length;
      if (!(await fleetCanTowTrailer(keys, advise))) return fail(t.checkHighlighted, { extras: t.trailerNoTow });
    }
  }

  if (!parsed.success) {
    const fieldErrors: Partial<Record<QuoteField, string>> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as QuoteField;
      fieldErrors[key] ??= issue.message;
    }
    return fail(t.checkHighlighted, fieldErrors);
  }

  try {
    const { ipHash, userAgent } = await visitor();

    const since = new Date(Date.now() - RATE_LIMIT.windowMinutes * 60_000);
    const [{ recent }] = await db
      .select({ recent: count() })
      .from(schema.quoteRequests)
      .where(and(eq(schema.quoteRequests.ipHash, ipHash), gt(schema.quoteRequests.createdAt, since)));
    if (recent >= RATE_LIMIT.max) {
      return fail(t.quoteRateLimited);
    }

    let request: QuoteRequest;
    try {
      const fleet = allocationFor(parsed.data);
      if (parsed.data.vehicle === "advise" && !parsed.data.vehicles?.length) {
        const offered = await bookableFleet();
        const pick = recommendBookableVehicles(offered, { pax: parsed.data.passengers ?? 0, bags: parsed.data.luggage ?? 0 });
        if (pick) {
          fleet.vehicle = pick.key;
          fleet.vehicleCount = 1;
          fleet.vehicles = [{ key: pick.key, count: 1 }];
        }
      }
      const stops = { destinations: destinations.length > 0 ? destinations : null, destinationWaits: destinations.length > 0 ? destinationWaits : null };
      const cp = resolveSubmittedCloseProtection(parsed.data);
      // The website's rates: a corporate partner books (at the corporate rates) from the portal
      const rawEstimate = await priceForRequest({ ...parsed.data, ...stops, closeProtectionTier: cp.tier }, "public");
      const priceEstimate = applySubmittedCloseProtectionMetadata(rawEstimate, cp);
      if (priceEstimate) priceEstimate.purpose = tripPurpose === "private" ? "private" : "business";
      const terms = await currentTerms();
      const requestFields = { ...parsed.data };
      delete requestFields.closeProtectionTier;
      delete requestFields.closeProtectionSelected;
      delete requestFields.closeProtectionLabel;
      delete requestFields.closeProtectionRateCents;
      request = await createQuoteRequest({
        ...requestFields,
        marketingConsent: Boolean(parsed.data.marketingConsent),
        closeProtection: cp.selected,
        termsVersion: terms.version,
        ...(fleet.vehicle ? { vehicle: fleet.vehicle } : {}),
        ...stops,
        priceEstimate,
        // When it is paid: the fee now and the rest 30 days before, or everything now (lib/payments/schedule.ts)
        ...planForNewBooking(parsed.data.pickupAt, priceEstimate),
        vehicleCount: fleet.vehicleCount,
        vehicles: fleet.vehicles,
        internalNotes: fleet.internalNotes,
        ipHash,
        userAgent,
      });
    } catch (err) {
      if (err instanceof NoVehicleError) return fail(t.quoteNoVehicle);
      console.error("[quote] insert failed", err);
      return fail(t.quoteServerError);
    }

    // A request sent from the concierge chat carries that chat's session id, so the team can read what led to it
    const chat = String(formData.get("chatSession") ?? "");
    console.info("[booking] request submitted", {
      reference: request.reference,
      id: request.id,
      collection: request.collection,
      stops: request.destinations ?? [],
      waits: request.destinationWaits ?? [],
      destination: request.destination,
      pickupAt: request.pickupAt,
      email: request.email,
    });
    // The terms tick came with the form (the website's review step; a chat booking has none and pays on its page)
    try {
      request = await confirmIfAutomatic(request);
    } catch (err) {
      console.error(`[booking] ${request.reference} automatic confirmation failed`, err);
    }
    // Mollie return stays on a status page in the payment tab; the booking tab updates when the visitor switches back.
    const payUrl = await payAtBooking(request, {
      consent: consentFromForm(formData, request),
      ipHash,
      locale: request.locale,
      who: "guest",
      stay: true,
    });

    // A booking paid at booking is announced once its payment is in (lib/mollie/schedule.ts): an abandoned checkout does
    // not page the team. Without a plan (online payment off, no price yet), or when no checkout was opened (a chat booking,
    // which pays on its page; Mollie down), it is announced now, as before, and not again once paid.
    // Concierge submissions always announce immediately: they never open Mollie at send time.
    const fromChat = SESSION_ID.test(chat);
    const announceNow = fromChat || !request.paymentPlan || !payUrl;
    if (announceNow && request.paymentPlan) {
      try {
        await markAnnounced(request.id);
      } catch (err) {
        console.error(`[booking] ${request.reference} markAnnounced failed`, err);
      }
    }
    console.info(`[booking] ${request.reference} ${announceNow ? "dispatching team alert and client confirmation" : "waiting for the payment at booking"}${fromChat ? " (concierge)" : ""}`);

    const dispatchSideEffects = async () => {
      const tasks: Promise<unknown>[] = [];
      if (announceNow) {
        tasks.push(
          notifyNewQuote(request).then(
            () => console.info(`[booking] ${request.reference} team alert dispatch finished`),
            (err) => console.error(`[booking] ${request.reference} team alert dispatch failed`, err),
          ),
          confirmToClient(request).then(
            () => console.info(`[booking] ${request.reference} client confirmation dispatch finished`),
            (err) => console.error(`[booking] ${request.reference} client confirmation dispatch failed`, err),
          ),
        );
      }
      if (fromChat) tasks.push(linkChatToRequest(chat, request.id));
      if (request.marketingConsent) {
        tasks.push(
          import("@/lib/marketing/contacts")
            .then(({ recordOptIn }) => recordOptIn({ email: request.email, name: request.name, source: "booking", sourceRef: request.reference }))
            .catch((err) => console.error(`[newsletter] ${request.reference} opt-in not recorded`, err)),
          import("@/lib/marketing/brevo").then(({ sendNewsletterConfirmation }) =>
            sendNewsletterConfirmation({ email: request.email, name: request.name, locale: request.locale }),
          ),
        );
      }
      await Promise.all(tasks);
    };

    // Concierge calls this action from a click handler: await emails so they are not lost if after() is deferred.
    if (fromChat) await dispatchSideEffects();
    else after(() => dispatchSideEffects());

    // The route is only drawn now that the booking is in: the confirmation shows it, the steps before it never load a map
    return {
      status: "success",
      reference: request.reference,
      name: request.name.split(" ")[0],
      map: routeMapLinks(request, browserMapKey()),
      href: safeGuestPath(request),
      payUrl,
      payNow: Boolean(payUrl),
      price: request.priceEstimate ? { total: request.priceEstimate.total, exact: request.priceEstimate.exact } : null,
      newsletterPendingConfirmation: Boolean(request.marketingConsent),
    };
  } catch (err) {
    console.error("[quote] submit failed", err);
    return fail(t.quoteServerError);
  }
}