"use server";

import { and, count, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { after } from "next/server";
import { db, schema } from "@/lib/db";
import { convoyAllocation } from "@/lib/fleet/vehicles";
import { confirmToClient, notifyNewQuote } from "@/lib/email";
import { dictionaryFromForm } from "@/lib/i18n/get-dictionary";
import { withinLimit } from "@/lib/rate-limit";
import { isUniqueViolation, makeReference, visitor } from "@/lib/request-meta";
import { bookingRules } from "@/lib/admin/booking-rules";
import { priceForRequest } from "@/lib/pricing/quote";
import { invoiceTerms } from "@/lib/payments/schedule";
import { readStops } from "@/lib/quotes/stops";
import { getCorporateContact } from "./access";
import { contactColumns } from "./columns";
import { issueCode, issueSignupCode, ipLimited, minutesAgo } from "./codes";
import { CHALLENGE_COOKIE, RESET_IP_LIMIT } from "./otp";
import type { CorporateState } from "./state";
import {
  CORPORATE_VEHICLES,
  onboardingSchema,
  requestSchema,
  resetRequestSchema,
  type OnboardingField,
  type RequestField,
} from "./validation";

/** Step one of sign-up: the person's details. Nothing about an existing contact changes until the code is entered. */
export async function requestCode(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { forms: f, corporatePartner: c } = await dictionaryFromForm(formData);
  const values = Object.fromEntries(
    ["email", "name", "position", "companyName", "kvkNumber", "signatory", "pointOfCall", "billingStreet", "billingPostcode", "billingCity", "billingCountry", "billingVat", "billingEmail", "phoneCountryCode", "phone", "marketingConsent", "locale", "preferredVehicle", "preferredContact", "requestedPaymentTermsDays"].map((k) => [
      k,
      String(formData.get(k) ?? ""),
    ])
  );
  const fail = (message: string, fieldErrors: Partial<Record<RequestField, string>> = {}) =>
    ({ status: "error", message, fieldErrors, values }) as const;

  // Honeypot: real visitors never see or fill this field
  if (String(formData.get("company_website") ?? "") !== "") return { status: "sent", email: values.email };

  const parsed = requestSchema(f, c).safeParse(values);
  if (!parsed.success) {
    const fieldErrors: Partial<Record<RequestField, string>> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path[0] as RequestField] ??= issue.message;
    return fail(f.checkHighlighted, fieldErrors);
  }
  const { email, name, position, companyName, kvkNumber, signatory, pointOfCall, billingStreet, billingPostcode, billingCity, billingCountry, billingVat, billingEmail, phoneCountryCode, phone, marketingConsent, locale, preferredVehicle, preferredContact, requestedPaymentTermsDays } = parsed.data;
  const storedPhone = `+${phoneCountryCode.replace(/^\+/, "")} ${phone.replace(/\D/g, "")}`;

  try {
    // Check if a corporate contact with this email already has a completed account registration
    const [existingContact] = await db
      .select({ id: schema.corporateContacts.id })
      .from(schema.corporateContacts)
      .where(and(sql`lower(${schema.corporateContacts.email}) = ${email}`, isNotNull(schema.corporateContacts.passwordHash), isNull(schema.corporateContacts.archivedAt)))
      .limit(1);

    if (existingContact) {
      return fail("This email is already registered.", { email: "This email is already registered." });
    }

    const { ipHash, userAgent } = await visitor();
    const isDev = process.env.NODE_ENV !== "production";
    if (!isDev && (await ipLimited(ipHash))) return fail(c.rateLimited);

    // Nothing is written to the partner table until the email code is confirmed and a password is chosen.
    const result = await issueSignupCode({
      email,
      name,
      position,
      companyName,
      kvkNumber: kvkNumber || null,
      signatory,
      pointOfCall,
      phone: storedPhone,
      billingStreet,
      billingPostcode: billingPostcode.toUpperCase(),
      billingCity,
      billingCountry,
      vatNumber: billingVat || null,
      invoiceEmail: billingEmail || null,
      locale: locale === "nl" ? "nl" : "en",
      marketingConsent,
      ipHash,
      userAgent: userAgent ?? null,
      preferredVehicle,
      preferredContact,
      requestedPaymentTermsDays,
    });
    if (result === "rate") return fail(c.rateLimited);
    if (result === "wait") return fail(c.resendWait);
    if (result === "fail") return fail(c.sendFailed);
    return { status: "sent", email };
  } catch (err) {
    console.error("[corporate] request failed", err);
    return fail(c.serverError);
  }
}

/**
 * Step one of a password reset. The answer is the same whether or not the address has an account, so the form can't
 * be used to find out who is a partner; a code is only sent when it does.
 */
export async function requestReset(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { forms: f, corporatePartner: c } = await dictionaryFromForm(formData);
  const values = Object.fromEntries(["email", "locale"].map((k) => [k, String(formData.get(k) ?? "")]));
  const fail = (message: string, fieldErrors: Partial<Record<RequestField, string>> = {}) =>
    ({ status: "error", message, fieldErrors, values }) as const;

  if (String(formData.get("company_website") ?? "") !== "") return { status: "sent", email: values.email };

  const parsed = resetRequestSchema(f).safeParse(values);
  if (!parsed.success) return fail(f.checkHighlighted, { email: parsed.error.issues[0].message });
  const { email } = parsed.data;

  try {
    const { ipHash } = await visitor();
    const isDev = process.env.NODE_ENV !== "production";
    // An unknown address writes nothing, so the database counts below never see it: this limit covers that path
    if (!isDev) {
      if (!withinLimit(`cp-reset:${ipHash}`, RESET_IP_LIMIT.max, RESET_IP_LIMIT.windowMs)) return fail(c.rateLimited);
      if (await ipLimited(ipHash)) return fail(c.rateLimited);
    }

    const [contact] = await db.select(contactColumns).from(schema.corporateContacts).where(eq(schema.corporateContacts.email, email)).limit(1);
    if (!contact) return { status: "sent", email };

    // A reset changes nothing about the person: no details, no consent. Whatever issueCode answers (too soon, too many,
    // not sent) is NOT shown: an unknown address always gets "sent", so a known one must too, or the difference would
    // tell anyone which addresses have an account. A failed send is logged by the mailer; "send a new code" is there.
    await issueCode(contact, ipHash, { name: contact.name, position: contact.position, consent: false }, "reset");
    return { status: "sent", email };
  } catch (err) {
    console.error("[corporate] reset request failed", err);
    return fail(c.serverError);
  }
}

/** Sends a fresh code to whoever the current (possibly expired) challenge belongs to, for the same purpose. */
export async function resendCode(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { corporatePartner: c } = await dictionaryFromForm(formData);
  const fail = (message: string) => ({ status: "error", message, fieldErrors: {}, values: {} }) as const;
  const id = (await cookies()).get(CHALLENGE_COOKIE)?.value;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return { status: "locked", message: c.codeExpired };

  try {
    const [row] = await db
      .select({ contact: contactColumns, previous: schema.corporateChallenges })
      .from(schema.corporateChallenges)
      .leftJoin(schema.corporateContacts, eq(schema.corporateChallenges.contactId, schema.corporateContacts.id))
      .where(eq(schema.corporateChallenges.id, id))
      .limit(1);
    if (!row) return { status: "locked", message: c.codeExpired };
    const contact = row.contact?.id ? row.contact : null;

    const { ipHash } = await visitor();
    const pendingSignup = row.previous.pendingSignup as { email?: string; name?: string; position?: string; locale?: "en" | "nl" } | null;
    if (!contact && row.previous.purpose === "signup" && pendingSignup?.email) {
      const result = await issueSignupCode({
        ...(pendingSignup as Parameters<typeof issueSignupCode>[0]),
        email: pendingSignup.email,
        name: pendingSignup.name ?? row.previous.pendingName ?? "",
        position: pendingSignup.position ?? row.previous.pendingPosition ?? "",
        locale: pendingSignup.locale === "nl" ? "nl" : "en",
        marketingConsent: row.previous.pendingConsent,
        ipHash,
      });
      if (result === "rate") return fail(c.rateLimited);
      if (result === "wait") return fail(c.resendWait);
      if (result === "fail") return fail(c.sendFailed);
      return { status: "sent", email: pendingSignup.email, notice: c.codeSentAgain };
    }
    if (!contact) return { status: "locked", message: c.codeExpired };
    const result = await issueCode(
      contact,
      ipHash,
      {
        name: row.previous.pendingName ?? contact.name,
        position: row.previous.pendingPosition ?? contact.position,
        consent: row.previous.pendingConsent,
      },
      row.previous.purpose,
    );
    if (result === "rate") return fail(c.rateLimited);
    if (result === "wait") return fail(c.resendWait);
    if (result === "fail") return fail(c.sendFailed);
    return { status: "sent", email: contact.email, notice: c.codeSentAgain };
  } catch (err) {
    console.error("[corporate] resend failed", err);
    return fail(c.serverError);
  }
}

const RATE_LIMIT = { max: 5, windowMinutes: 15 };

export async function submitOnboarding(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { forms: f, corporatePartner: c } = await dictionaryFromForm(formData);
  const fields = [
    "company", "companyNumber", "phoneCountry", "phone", "contactMethod", "signatory", "pointOfCall",
    "vehicle", "tripTime", "duration", "collection", "destination", "pickupAt", "passengers", "luggage", "handLuggage", "returnStatus",
    "notes", "locale",
  ] as const;
  const values: Record<string, string> = Object.fromEntries(fields.map((k) => [k, String(formData.get(k) ?? "")]));
  const fail = (message: string, fieldErrors: Partial<Record<OnboardingField, string>> = {}) =>
    ({ status: "error", message, fieldErrors, values }) as const;

  // Re-checked against the database, not just the cookie, on every submission
  const contact = await getCorporateContact();
  if (!contact) return { status: "locked", message: c.sessionExpired };

  if (String(formData.get("company_website") ?? "") !== "") return { status: "success", reference: "EE-RECEIVED", name: contact.name };

  const rules = await bookingRules().catch(() => null);
  const stops = readStops(formData, rules?.waitingMinutes ?? 15);

  const parsed = onboardingSchema(f, c).safeParse({
    ...values,
    notes: values.notes || undefined,
    // No return journey: the client does not take them, so one sent anyway is not read
    stops: stops.destinations.map((place, i) => ({ place, wait: stops.destinationWaits[i] ?? 0 })),
  });
  if (!parsed.success) {
    const fieldErrors: Partial<Record<OnboardingField, string>> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path[0] as OnboardingField] ??= issue.message;
    return fail(f.checkHighlighted, fieldErrors);
  }
  const input = parsed.data;

  try {
    const { ipHash, userAgent } = await visitor();
    const since = minutesAgo(RATE_LIMIT.windowMinutes);
    const [{ recent }] = await db
      .select({ recent: count() })
      .from(schema.quoteRequests)
      .where(and(eq(schema.quoteRequests.ipHash, ipHash), gt(schema.quoteRequests.createdAt, since)));
    if (recent >= RATE_LIMIT.max) return fail(f.quoteRateLimited);

    // The booker's name and email are the verified contact's, never taken from the form
    const chosen = CORPORATE_VEHICLES.find((v) => v.key === input.vehicle)!;
    const convoy = convoyAllocation({ passengers: input.passengers, vehicle: chosen.fleetKey });
    const label = (word: string) => word.replace(/_/g, " ");
    const stopLines = input.stops.length
      ? input.stops.map((stop) => (stop.wait ? `${stop.place} (wait ${stop.wait} min)` : stop.place)).join("; ")
      : "none";
    // Internal text, read by the dispatch team in the admin: always English, like the team alerts
    const itinerary = [
      "Corporate Partner introduction (KYB)",
      `Company number: ${input.companyNumber}`,
      `Signatory: ${input.signatory}`,
      `Point of call: ${input.pointOfCall}`,
      `Preferred contact method: ${label(input.contactMethod)}`,
      `Preferred vehicle: ${chosen.name}`,
      `Majority of trips: ${input.tripTime}`,
      `Average duration needed: ${input.duration.replace("_", "–")} hours`,
      `Collection: ${input.collection}`,
      `Drop-off: ${input.destination}`,
      `Pick-up (Netherlands): ${input.pickupAt.replace("T", " ")}`,
      `Passengers: ${input.passengers}`,
      ...(convoy.internalNotes ? [convoy.internalNotes] : []),
      `Stopovers: ${stopLines}`,
      `Large bags: ${input.luggage}`,
      `Small bags: ${input.handLuggage}`,
      `Journey: ${input.returnStatus === "hourly" ? "hourly" : "one way"}`,
      ...(input.returnAt ? [`Return (Netherlands): ${input.returnAt.replace("T", " ")}`] : []),
      `Booker position: ${contact.position}`,
    ].join("\n");

    const priceEstimate = await priceForRequest(
      {
        service: "business_travel",
        collection: input.collection,
        destination: input.destination,
        destinations: input.stops.length ? input.stops.map((stop) => stop.place) : null,
        destinationWaits: input.stops.length ? input.stops.map((stop) => stop.wait) : null,
        pickupAt: input.pickupAt,
        returnAt: input.returnAt ?? null,
        passengers: input.passengers,
        luggage: input.luggage,
        vehicle: chosen.fleetKey,
        vehicles: convoy.vehicles,
      },
      "corporate",
    );

    let saved: typeof schema.quoteRequests.$inferSelect | undefined;
    for (let i = 0; i < 3 && !saved; i++) {
      try {
        [saved] = await db
          .insert(schema.quoteRequests)
          .values({
            service: "bespoke",
            source: "website-corporate",
            corporateContactId: contact.id,
            invoiceTermsDays: invoiceTerms(contact.paymentTermsDays),
            entity: input.company,
            entityKvk: input.companyNumber,
            collection: input.collection,
            destination: input.destination,
            destinations: input.stops.length ? input.stops.map((stop) => stop.place) : null,
            destinationWaits: input.stops.length ? input.stops.map((stop) => stop.wait) : null,
            pickupAt: input.pickupAt,
            returnAt: input.returnAt ?? null,
            passengers: input.passengers,
            luggage: input.luggage,
            handLuggage: input.handLuggage,
            vehicle: chosen.fleetKey,
            vehicleCount: convoy.vehicleCount,
            vehicles: convoy.vehicles,
            internalNotes: convoy.internalNotes,
            itinerary,
            // Where the dispatch manager follows up: the team alert and the admin page both show it
            contactPreference: input.contactMethod,
            name: contact.name,
            email: contact.email,
            phone: input.phone,
            notes: input.notes ?? null,
            priceEstimate,
            locale: input.locale,
            reference: makeReference("EE"),
            ipHash,
            userAgent,
          })
          .returning();
      } catch (err) {
        if (!isUniqueViolation(err) || i === 2) throw err;
      }
    }
    const request = saved!;
    await db.insert(schema.requestEvents).values({ requestId: request.id, event: "received" });
    await db
      .update(schema.corporateContacts)
      .set({ companyName: input.company, kvkNumber: input.companyNumber, phone: input.phone })
      .where(eq(schema.corporateContacts.id, contact.id));

    after(() => Promise.all([notifyNewQuote(request), confirmToClient(request)]));
    return { status: "success", reference: request.reference, name: contact.name.split(" ")[0] };
  } catch (err) {
    console.error("[corporate] onboarding failed", err);
    return fail(c.serverError);
  }
}