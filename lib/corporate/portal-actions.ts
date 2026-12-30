"use server";

import { and, count, eq, gt, isNotNull, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { QuoteRequest } from "@/lib/db/schema";
import { confirmToClient, emailPartnerBooking, notifyNewQuote, notifyTeamPartnerActivity } from "@/lib/email";
import { clashingReference, lockFleet } from "@/lib/fleet/availability";
import { keysOutsideBookable } from "@/lib/fleet/bookable";
import { unavailableExtraKeys } from "@/lib/addons/offers";
import { bookableFleet, bookableVehicleKeys, fleetCanTowTrailer, trailerOffer, unknownFleetKeys } from "@/lib/fleet/catalog";
import { hasTrailer } from "@/lib/pricing/extras";
import { allocationFor } from "@/lib/fleet/vehicles";
import { fittingBookableVehicle } from "@/lib/fleet/bookable";
import { routeHold } from "@/lib/fleet/route";
import { dictionaryFromForm } from "@/lib/i18n/get-dictionary";
import { applySubmittedCloseProtectionMetadata, priceForRequest, resolveSubmittedCloseProtection } from "@/lib/pricing/quote";
import { LOCALES, type Locale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { visitor } from "@/lib/request-meta";
import { SERVICES } from "@/lib/quotes/constants";
import { createQuoteRequest, NoVehicleError } from "@/lib/quotes/create";
import { readStops } from "@/lib/quotes/stops";
import { bookingRules, isFreeCancellation, leadMinutesFrom, leadTooSoonMessage, minHoursFrom } from "@/lib/admin/booking-rules";
import { amsterdamWall } from "@/lib/time/amsterdam";
import { interpolate } from "@/lib/i18n/interpolate";
import { quoteSchema, type QuoteField } from "@/lib/quotes/validation";
import { getCorporateContact } from "./access";
import { contactColumns } from "./columns";
import { corporateMonthlyTerms, corporatePortalAccount, corporatePortalSessionRejected, getCorporatePortalUser } from "./portal-session";
import { corporateBookingFieldsSchema, HOSPITALITY_KEYS } from "@/lib/validation/partner-fields";
import { TRAILER_KEY } from "@/lib/pricing/extras";
import { MESSAGEABLE, REF_RE, partnerOwns } from "./bookings";
import type { PortalState } from "./portal-state";
import { syncAfter } from "@/lib/moneybird/after";
import { confirmIfAutomatic, consentFromForm, markAnnounced, payAtBooking, planForNewBooking } from "@/lib/mollie/booking";
import { refreshCorporateInvoiceForRequest } from "@/lib/corporate/mollie-invoice";

const q = schema.quoteRequests;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const formLocale = (formData: FormData): Locale => {
  const value = String(formData.get("locale") ?? "");
  return (LOCALES as readonly string[]).includes(value) ? (value as Locale) : "en";
};

/** Requests and messages a partner can send per hour: far above real use, far below a script. */
const BOOKING_LIMIT = { max: 10, minutes: 60 };
const MESSAGE_LIMIT = { max: 20, minutes: 60 };

const FIELDS = [
  // No "returnAt": the client takes no return journeys, so one sent anyway is not read
  "collection", "destination", "pickupAt", "service", "durationHours", "passengers", "luggage", "handLuggage", "flightNumber",
  "pickupPlaceId", "destinationPlaceId", "phoneCountry", "phone", "passengerName", "passengerPhoneCountry", "passengerPhone",
  "vehicle", "vehicles", "extras", "notes", "locale", "entity", "entityKvk",
  // Same ticks as the public booking form (lib/quotes/actions.ts): close protection + newsletter consent
  "closeProtection", "closeProtectionSelected", "closeProtectionTier", "closeProtectionLabel", "closeProtectionRateCents",
  "marketingConsent", "poCostCentreRef",
] as const;

/** A new booking request from inside the portal: the partner's own details, the usual trip fields. */
export async function createBooking(_prev: PortalState, formData: FormData): Promise<PortalState> {
  const dict = await dictionaryFromForm(formData);
  const { forms: f, corporatePartner: c } = dict;
  const locale = formLocale(formData);
  const values = Object.fromEntries(FIELDS.map((k) => [k, String(formData.get(k) ?? "")]));
  const fail = (message: string, fieldErrors: Partial<Record<QuoteField | "poCostCentreRef", string>> = {}, stops: string[] = []) =>
    ({ status: "error", message, fieldErrors, values: { ...values, stops: stops.join("\n") } }) as const;

  if (await corporatePortalSessionRejected()) return { status: "locked", message: c.sessionExpired };
  const portalUser = await getCorporatePortalUser();
  const account = await corporatePortalAccount();
  let contact = await getCorporateContact();
  if (!contact && account) {
    const [row] = await db.select(contactColumns).from(schema.corporateContacts).where(eq(schema.corporateContacts.id, account.accountId)).limit(1);
    contact = row ?? null;
  }
  if (!contact || !account || account.accountId !== contact.id) return { status: "locked", message: c.sessionExpired };

  const rules = await bookingRules().catch((err) => {
    console.error("[portal] booking rules unavailable", err);
    return null;
  });
  if (!rules) return fail(f.quoteServerError);
  const leadMinutes = leadMinutesFrom(rules);
  const tooSoon = leadTooSoonMessage(rules, f);
  const minHours = minHoursFrom(rules);
  const { destinations: stops, destinationWaits } = readStops(formData, rules.waitingMinutes);
  const failWithStops = (message: string, fieldErrors: Partial<Record<QuoteField, string>> = {}) => fail(message, fieldErrors, stops);

  const parsed = quoteSchema({ ...f, pickupTooSoon: tooSoon }, stops, leadMinutes, minHours).safeParse({
    ...values,
    name: portalUser?.name ?? contact.name,
    email: portalUser?.email ?? contact.email,
    passengers: values.passengers || undefined,
    vehicle: values.vehicle || undefined,
    notes: values.notes || undefined,
  });
  const bookingFields = corporateBookingFieldsSchema.safeParse({
    poCostCentreRef: values.poCostCentreRef ?? "",
    flightNumber: values.flightNumber ?? "",
  });
  if (!bookingFields.success) {
    const issue = bookingFields.error.issues[0];
    const field = issue?.path[0] === "flightNumber" ? "flightNumber" : "poCostCentreRef";
    return failWithStops(f.checkHighlighted, { [field]: issue?.message ?? f.checkHighlighted });
  }
  if (parsed.success) {
    const extras = parsed.data.extras ?? [];
    const allowed = new Set<string>([...HOSPITALITY_KEYS, TRAILER_KEY]);
    if (extras.some((pick) => !allowed.has(pick.key))) return failWithStops(f.checkHighlighted, { extras: dict.booking.addonUnavailable });
    const chosen = [parsed.data.vehicle, ...(parsed.data.vehicles ?? []).map((car) => car.key)].filter((key): key is string => Boolean(key));
    const open = await bookableVehicleKeys();
    if ((await unknownFleetKeys(chosen)).length > 0) return failWithStops(f.checkHighlighted);
    if (keysOutsideBookable(chosen, open).length > 0) return failWithStops(f.checkHighlighted);
    if (open.length === 0) return failWithStops(f.checkHighlighted);
    if ((await unavailableExtraKeys(parsed.data.extras)).length > 0) {
      return failWithStops(f.checkHighlighted, { extras: dict.booking.addonUnavailable });
    }
    if (hasTrailer(parsed.data.extras) && !(await trailerOffer()).available) {
      return failWithStops(f.checkHighlighted, { extras: dict.booking.trailerComingSoon });
    }
    if (hasTrailer(parsed.data.extras)) {
      const keys = parsed.data.vehicles?.length ? parsed.data.vehicles.map((car) => car.key) : [parsed.data.vehicle ?? ""];
      const advise = parsed.data.vehicle === "advise" && !parsed.data.vehicles?.length;
      if (!(await fleetCanTowTrailer(keys, advise))) return failWithStops(f.checkHighlighted, { extras: f.trailerNoTow });
    }
  }
  if (!parsed.success) {
    const fieldErrors: Partial<Record<QuoteField, string>> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path[0] as QuoteField] ??= issue.message;
    return failWithStops(f.checkHighlighted, fieldErrors);
  }
  // A bespoke programme has its own form (it has an itinerary, not one journey)
  if (!(SERVICES as readonly string[]).includes(parsed.data.service) || parsed.data.service === "bespoke") {
    return failWithStops(f.checkHighlighted, { service: f.serviceRequired });
  }

  let created: QuoteRequest | undefined;
  let createdIp: string | null = null;
  try {
    const { ipHash, userAgent } = await visitor();
    const [{ recent }] = await db
      .select({ recent: count() })
      .from(q)
      .where(and(eq(q.corporateContactId, contact.id), eq(q.source, "portal"), gt(q.createdAt, minutesAgo(BOOKING_LIMIT.minutes))));
    if (recent >= BOOKING_LIMIT.max) return failWithStops(f.quoteRateLimited);

    const fleet = allocationFor(parsed.data);
    if (parsed.data.vehicle === "advise" && !parsed.data.vehicles?.length) {
      const offered = await bookableFleet();
      const pick = fittingBookableVehicle(offered, { pax: parsed.data.passengers ?? 0, bags: parsed.data.luggage ?? 0 });
      if (pick) {
        fleet.vehicle = pick.key;
        fleet.vehicleCount = 1;
        fleet.vehicles = [{ key: pick.key, count: 1 }];
      }
    }
    const route = { destinations: stops.length > 0 ? stops : null, destinationWaits: stops.length > 0 ? destinationWaits : null };
    const cp = resolveSubmittedCloseProtection(parsed.data);
    const rawEstimate = await priceForRequest({ ...parsed.data, ...route, closeProtectionTier: cp.tier }, "corporate");
    const priceEstimate = applySubmittedCloseProtectionMetadata(rawEstimate, cp);
    if (priceEstimate) priceEstimate.purpose = String(formData.get("tripPurpose") ?? "") === "private" ? "private" : "business";
    const requestFields = { ...parsed.data };
    delete requestFields.closeProtectionTier;
    delete requestFields.closeProtectionSelected;
    delete requestFields.closeProtectionLabel;
    delete requestFields.closeProtectionRateCents;
    const monthlyTerms = corporateMonthlyTerms(contact.paymentTermsDays);
    const credit = monthlyTerms === 3 || monthlyTerms === 7;
    const request = await createQuoteRequest({
      ...requestFields,
      marketingConsent: Boolean(parsed.data.marketingConsent),
      closeProtection: cp.selected,
      ...(fleet.vehicle ? { vehicle: fleet.vehicle } : {}),
      ...route,
      priceEstimate,
      vehicleCount: fleet.vehicleCount,
      vehicles: fleet.vehicles,
      internalNotes: fleet.internalNotes,
      entity: parsed.data.entity || contact.companyName,
      entityKvk: parsed.data.entityKvk || contact.kvkNumber,
      corporateContactId: contact.id,
      corporateUserId: portalUser?.id ?? null,
      poReference: bookingFields.data.poCostCentreRef,
      invoiceTermsDays: monthlyTerms,
      ...(credit ? { paymentPlan: null } : planForNewBooking(parsed.data.pickupAt, priceEstimate)),
      source: "portal",
      ipHash,
      userAgent,
    });
    created = request;
    createdIp = ipHash;
  } catch (err) {
    if (err instanceof NoVehicleError) return failWithStops(f.quoteNoVehicle);
    console.error("[portal] booking failed", err);
    return failWithStops(f.quoteServerError);
  }
  if (!created) return failWithStops(f.quoteServerError);
  try {
    created = await confirmIfAutomatic(created);
  } catch (err) {
    console.error(`[portal] ${created.reference} automatic confirmation failed`, err);
  }
  const credit = created.invoiceTermsDays === 3 || created.invoiceTermsDays === 7;
  const payUrl = credit
    ? undefined
    : await payAtBooking(created, {
        consent: consentFromForm(formData, created),
        ipHash: createdIp,
        locale,
        who: "partner",
        stay: true,
      });
  // Announced once the payment at booking is in (lib/mollie/schedule.ts), or now when there is none to make or no checkout
  // was opened (the partner pays on the booking's page then), and not again once paid
  if (!created.paymentPlan || !payUrl) {
    const request = created;
    if (request.paymentPlan) await markAnnounced(request.id);
    after(() => {
      const tasks: Promise<unknown>[] = [notifyNewQuote(request), confirmToClient(request)];
      if (request.marketingConsent) {
        tasks.push(
          import("@/lib/marketing/contacts")
            .then(({ recordOptIn }) => recordOptIn({ email: request.email, name: request.name, source: "booking", sourceRef: request.reference }))
            .catch((err) => console.error(`[newsletter] ${request.reference} portal opt-in not recorded`, err)),
          import("@/lib/marketing/brevo").then(({ sendNewsletterConfirmation }) =>
            sendNewsletterConfirmation({ email: request.email, name: request.name, locale: request.locale }),
          ),
        );
      }
      return Promise.all(tasks);
    });
  } else if (created.marketingConsent) {
    const request = created;
    after(() =>
      Promise.all([
        import("@/lib/marketing/contacts")
          .then(({ recordOptIn }) => recordOptIn({ email: request.email, name: request.name, source: "booking", sourceRef: request.reference }))
          .catch((err) => console.error(`[newsletter] ${request.reference} portal opt-in not recorded`, err)),
        import("@/lib/marketing/brevo").then(({ sendNewsletterConfirmation }) =>
          sendNewsletterConfirmation({ email: request.email, name: request.name, locale: request.locale }),
        ),
      ]),
    );
  }
  // A thrown redirect from this action reaches the error screen, while the booking is already saved.
  // The browser opens Mollie's page in a new tab (if paying at booking) and keeps this tab on the booking status page.
  return {
    status: "sent",
    href: `${localizedPath("/corporate-partner/account/booking", locale)}?ref=${encodeURIComponent(created.reference)}&created=1`,
    ...(payUrl ? { payUrl } : {}),
  };
}

/**
 * Accepts or declines the quote on a booking. One UPDATE decides it: it only applies to this partner's booking, still
 * quoted, and quoted at the very amount the partner was looking at. If the team changed the quote in the meantime
 * nothing happens and the partner is asked to look again, so nobody accepts a price they have not seen.
 */
export async function respondToQuote(_prev: PortalState, formData: FormData): Promise<PortalState> {
  const { corporatePartner: c, portal: p } = await dictionaryFromForm(formData);
  const error = (message: string) => ({ status: "error", message, fieldErrors: {}, values: {} }) as const;

  if (await corporatePortalSessionRejected()) return { status: "locked", message: c.sessionExpired };
  const account = await corporatePortalAccount();
  const portalUser = await getCorporatePortalUser();
  const signedIn = portalUser ? null : await getCorporateContact();
  const contact = account
    ? { id: account.accountId, email: portalUser?.email ?? signedIn?.email ?? "", name: portalUser?.name ?? signedIn?.name ?? "" }
    : null;
  if (!contact) return { status: "locked", message: c.sessionExpired };

  const input = z
    .object({
      reference: z.string().regex(REF_RE),
      intent: z.enum(["accept", "decline"]),
      amount: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/),
      reason: z.string().trim().max(500).optional(),
    })
    .safeParse(Object.fromEntries(formData));
  if (!input.success) return error(c.serverError);
  const { reference, intent, amount, reason } = input.data;
  const accept = intent === "accept";

  // Accepting confirms the booking, which fixes how long its car is held: the route's length, asked for before the fleet lock
  // is taken. It is looked up on the booking as it stands now; the one UPDATE below still decides whether the answer applies.
  let routed: number | null = null;
  let back: number | null = null;
  if (accept) {
    const [open] = await db
      .select()
      .from(q)
      .where(and(eq(q.reference, reference), partnerOwns(contact.id), eq(q.status, "quoted"), isNotNull(q.quotedAmount), sql`${q.quotedAmount} = ${amount}::numeric`))
      .limit(1);
    if (open) ({ blockMinutes: routed, driveBackMinutes: back } = await routeHold(open));
  }

  let request: QuoteRequest | null = null;
  try {
    request = await db.transaction(async (tx) => {
      // Accepting confirms the booking, which holds its car. The partner has accepted the team's own offer, so the answer
      // is never refused: a clash with another confirmed booking is written to the history for the team to settle.
      let clashWith: string | null = null;
      if (accept) {
        await lockFleet(tx);
        const [pending] = await tx
          .select()
          .from(q)
          .where(and(eq(q.reference, reference), partnerOwns(contact.id), eq(q.status, "quoted"), isNotNull(q.quotedAmount)))
          .limit(1);
        if (pending) clashWith = await clashingReference(tx, { ...pending, blockMinutes: pending.blockMinutes ?? routed, driveBackMinutes: pending.driveBackMinutes ?? back });
      }
      const [row] = await tx
        .update(q)
        .set({ status: accept ? "confirmed" : "cancelled", updatedAt: sql`now()`, ...(accept && routed ? { blockMinutes: routed } : {}), ...(accept && back ? { driveBackMinutes: back } : {}) })
        .where(
          and(
            eq(q.reference, reference),
            partnerOwns(contact.id),
            eq(q.status, "quoted"),
            isNotNull(q.quotedAmount),
            sql`${q.quotedAmount} = ${amount}::numeric`,
          ),
        )
        .returning();
      if (!row) return null;
      await tx.insert(schema.requestEvents).values({
        requestId: row.id,
        event: accept ? "partner_accepted" : "partner_declined",
        params: accept ? { amount } : reason ? { reason } : {},
      });
      if (clashWith) await tx.insert(schema.requestEvents).values({ requestId: row.id, event: "car_clash", params: { clashWith } });
      return row;
    });

    if (!request) {
      // Say why, so the partner knows whether to look at the new amount or the quote is simply gone
      const [now] = await db
        .select({ status: q.status, quotedAmount: q.quotedAmount })
        .from(q)
        .where(and(eq(q.reference, reference), partnerOwns(contact.id)))
        .limit(1);
      return error(now && now.status === "quoted" && now.quotedAmount !== null ? p.quoteChangedError : p.quoteNotOpenError);
    }
  } catch (err) {
    console.error("[portal] quote response failed", err);
    return error(c.serverError);
  }

  const done = request;
  const { syncAddonStock } = await import("@/app/(admin)/admin/(app)/addons/actions");
  await syncAddonStock("quoted", done.status, done.extras).catch((err) => console.error("[addons] stock", err));
  const locale = formLocale(formData);
  after(() =>
    Promise.all([
      notifyTeamPartnerActivity({ request: done, partner: contact, kind: accept ? "accepted" : "declined", body: reason ?? null }),
      // Accepting confirms the booking, and the partner gets the same confirmation the team's own change would send
      accept ? emailPartnerBooking({ request: done, to: { email: contact.email, name: contact.name, locale }, kind: "confirmed" }) : undefined,
    ]),
  );
  // Accepting confirms the booking: its Moneybird invoice is made and emailed (a quote declined had none)
  if (accept) syncAfter(done.id, { deliver: "Email" });
  await refreshCorporateInvoiceForRequest(done.id).catch((err) => console.error(`[corporate] ${done.reference}: monthly invoice refresh failed`, err));
  refresh();
  return { status: "ok", notice: accept ? p.quoteAccepted : p.quoteDeclined };
}

const messageSchema = z.object({
  reference: z.string().regex(REF_RE),
  kind: z.enum(["message", "change", "cancel"]),
  body: z.string().trim().min(1).max(2000),
});

/**
 * A message to the team about a booking, or a request to change or cancel it. A request is only a request: it never
 * alters the booking, the team does that. The booking must be the partner's and still open; one INSERT … SELECT checks
 * both, so a booking that closes between the page and the click cannot receive one.
 */
export async function sendBookingMessage(_prev: PortalState, formData: FormData): Promise<PortalState> {
  const { corporatePartner: c, portal: p } = await dictionaryFromForm(formData);
  const error = (message: string, field?: "message") =>
    ({ status: "error", message, fieldErrors: field ? { [field]: message } : {}, values: { kind: String(formData.get("kind") ?? "message") } }) as const;

  if (await corporatePortalSessionRejected()) return { status: "locked", message: c.sessionExpired };
  const account = await corporatePortalAccount();
  const portalUser = await getCorporatePortalUser();
  const signedIn = portalUser ? null : await getCorporateContact();
  const contact = account
    ? { id: account.accountId, email: portalUser?.email ?? signedIn?.email ?? "", name: portalUser?.name ?? signedIn?.name ?? "" }
    : null;
  if (!contact) return { status: "locked", message: c.sessionExpired };

  const parsed = messageSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const tooLong = parsed.error.issues.some((i) => i.path[0] === "body" && i.code === "too_big");
    return error(tooLong ? p.messageTooLong : p.messageRequired, "message");
  }
  const { reference, kind, body } = parsed.data;

  try {
    const [{ recent }] = await db
      .select({ recent: count() })
      .from(schema.bookingMessages)
      .where(and(eq(schema.bookingMessages.contactId, contact.id), gt(schema.bookingMessages.createdAt, minutesAgo(MESSAGE_LIMIT.minutes))));
    if (recent >= MESSAGE_LIMIT.max) return error(c.rateLimited);

    const open = sql.join(MESSAGEABLE.map((s) => sql`${s}`), sql`, `);
    const inserted = await db.execute<{ request_id: string }>(sql`
      insert into booking_messages (request_id, author_kind, contact_id, kind, body)
      select ${q.id}, 'partner', ${contact.id}::uuid, ${kind}::text, ${body}::text
      from ${q}
      where ${q.reference} = ${reference} and ${partnerOwns(contact.id)} and ${q.status}::text in (${open})
      returning request_id`);
    const row = Array.from(inserted)[0];
    if (!row) return error(p.messagesClosed);

    const [request] = await db.select().from(q).where(eq(q.id, row.request_id)).limit(1);
    after(() => notifyTeamPartnerActivity({ request, partner: contact, kind: kind === "message" ? "message" : kind, body }));

    if (kind === "cancel" && request?.pickupAt) {
      const rules = await bookingRules().catch(() => null);
      const hours = rules?.cancellationHours ?? 24;
      const pickupWall = String(request.pickupAt).slice(0, 16).replace(" ", "T");
      const free = isFreeCancellation(pickupWall, amsterdamWall(), hours);
      const cancelNote = free ? interpolate(p.cancelFreeNote, { hours }) : interpolate(p.cancelFeeNote, { hours });
      refresh();
      return { status: "ok", notice: `${p.messageSent} ${cancelNote}` };
    }
  } catch (err) {
    console.error("[portal] message failed", err);
    return error(c.serverError);
  }
  refresh();
  return { status: "ok", notice: p.messageSent };
}
