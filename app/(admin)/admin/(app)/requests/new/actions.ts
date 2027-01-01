"use server";

import { confirmIfAutomatic, markAnnounced, planForNewBooking } from "@/lib/mollie/booking";
import { corporateMonthlyTerms } from "@/lib/corporate/portal-session";
import { refreshCorporateInvoiceForRequest } from "@/lib/corporate/mollie-invoice";
import { and, eq, isNotNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { emailBookingRecorded, emailPartnerBooking } from "@/lib/email";
import { VEHICLE_CHOICES } from "@/lib/fleet/vehicles";
import { capacityProblem, MAX_GROUP, MAX_GROUP_BAGS, MAX_SMALL_BAGS, samePlace } from "@/app/[locale]/_components/booking/trip";
import { LOCALES } from "@/lib/i18n/config";
import { phoneLengthOk } from "@/lib/phone";
import type { QuoteRequest } from "@/lib/db/schema";
import { CarClashError, createQuoteRequest, NoVehicleError } from "@/lib/quotes/create";
import { priceForRequest } from "@/lib/pricing/quote";
import { asWait, MAX_STOPS } from "@/lib/quotes/stops";
import { REQUEST_STATUSES } from "@/lib/quotes/constants";
import { syncAfter } from "@/lib/moneybird/after";
import { bookingRules, DEFAULT_BOOKING_RULES, leadMinutesFrom, leadTooSoonMessage } from "@/lib/admin/booking-rules";
import { amsterdamWall, isBeforeLead } from "@/lib/time/amsterdam";

export type NewBookingState = { error?: string; values?: Record<string, string>; createdId?: string };

const FIELDS = ["contactId", "service", "collection", "destination", "stops", "pickupAt", "passengers", "luggage", "handLuggage", "vehicle", "name", "email", "phoneCountry", "phone", "status", "quotedAmount", "notes", "internalNotes", "locale", "notifyClient", "entity", "entityKvk"] as const;

const PHONE_MESSAGE = "Enter the contact's phone number, e.g. 6 1234 5678.";

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const schemaFor = z.object({
  contactId: z.preprocess(blank, z.uuid().optional()),
  entity: z.preprocess(blank, z.string().trim().max(200).optional()),
  entityKvk: z.preprocess(blank, z.string().trim().max(30).optional()),
  // Bespoke programmes have an itinerary rather than one journey, and were once submitted through their own form on the website
  service: z.enum(["airport_transfer", "business_travel", "hourly", "private_occasion"]),
  collection: z.string().trim().min(1, "Enter the collection point.").max(200),
  destination: z.string().trim().min(1, "Enter the destination.").max(200),
  stops: z.string().max(1200),
  pickupAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter the pick-up date and time."),
  passengers: z.preprocess(blank, z.coerce.number().int().min(1).max(MAX_GROUP, "Enter a valid number of passengers.").optional()),
  luggage: z.preprocess(blank, z.coerce.number().int().min(0).max(MAX_GROUP_BAGS, "Enter a valid amount of luggage.").optional()),
  handLuggage: z.preprocess(blank, z.coerce.number().int().min(0).max(MAX_SMALL_BAGS, "Enter a valid amount of hand luggage.").optional()),
  vehicle: z.preprocess(blank, z.enum(VEHICLE_CHOICES).optional()),
  name: z.string().trim().max(120),
  email: z.string().trim().toLowerCase().max(200),
  phoneCountry: z.string().trim().transform((v) => v.replace(/^\+/, "")),
  // The country code is chosen beside the number; a number typed with its own "+44 …" is taken as it is
  phone: z.string().trim().regex(/^\+\d{1,4} ?[0-9 ()\-.]{5,20}$/, PHONE_MESSAGE),
  // Paid is never chosen by hand: payment shows through the payment status, from what was actually received
  status: z
    .enum(REQUEST_STATUSES)
    .refine((v) => v !== "paid" && v !== "quoted" && v !== "cancelled", "Choose New, In discussion, Confirmed, or Completed."),
  // The language of the booking's emails; a partner's own language wins
  locale: z.enum(LOCALES).catch("en"),
  quotedAmount: z
    .string()
    .trim()
    .transform((v) => v.replace(",", "."))
    .refine((v) => v === "" || /^\d{1,8}(\.\d{1,2})?$/.test(v), "Enter an amount like 185 or 185.50")
    .transform((v) => (v === "" ? null : v)),
  notes: z.string().trim().max(2000).transform((v) => v || null),
  internalNotes: z.string().trim().max(5000).transform((v) => v || null),
}).superRefine((v, ctx) => {
  if (samePlace(v.collection, v.destination)) {
    ctx.addIssue({ code: "custom", path: ["destination"], message: "Pickup and drop-off locations cannot be the same." });
  }
  const fit = capacityProblem(v.vehicle, v.passengers ?? 1, v.luggage ?? null);
  if (fit.passengers) {
    ctx.addIssue({ code: "custom", path: ["passengers"], message: "This car cannot accommodate this count of passengers." });
  }
  if (fit.luggage) {
    ctx.addIssue({ code: "custom", path: ["luggage"], message: "This car cannot accommodate this luggage." });
  }
});

/** A booking entered by the team (it came by phone or email), optionally for a partner so it shows in their portal. */
export async function createBookingForPartner(_prev: NewBookingState, formData: FormData): Promise<NewBookingState> {
  const admin = await requireAdmin();

  // Extract all destination input values from the dynamic form fields
  const allDestinations = formData.getAll("destinations").map((v) => String(v).trim()).filter(Boolean);

  const values = Object.fromEntries(FIELDS.map((k) => [k, String(formData.get(k) ?? "")]));

  // Map the destinations array to main destination and stops
  if (allDestinations.length > 0) {
    values.destination = allDestinations[0];
    if (allDestinations.length > 1 && !values.stops) {
      values.stops = allDestinations.slice(1).join("\n");
    }
  }

  const fail = (error: string) => ({ error, values });

  const typed = values.phone.trim();
  // A number typed without its own "+" is checked against the chosen country's lengths, like the website's forms
  if (!typed.startsWith("+") && !phoneLengthOk(values.phoneCountry, typed)) return fail(PHONE_MESSAGE);
  const phone = typed.startsWith("+") ? typed : `+${values.phoneCountry.replace(/^\+/, "")} ${typed}`;
  const parsed = schemaFor.safeParse({ ...values, phone });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid input.");
  const input = parsed.data;

  const rules = (await bookingRules().catch(() => null)) ?? DEFAULT_BOOKING_RULES;
  if (isBeforeLead(input.pickupAt, amsterdamWall(), leadMinutesFrom(rules))) {
    return fail(
      leadTooSoonMessage(rules, {
        quoteTooSoon: "We need at least {hours} hours' notice for a pick-up (Netherlands time).",
        quoteTooSoonOne: "We need at least an hour's notice for a pick-up (Netherlands time).",
      }),
    );
  }

  const [partner] = input.contactId
    ? await db
        .select({ id: schema.corporateContacts.id, name: schema.corporateContacts.name, email: schema.corporateContacts.email, locale: schema.corporateContacts.locale, companyName: schema.corporateContacts.companyName, kvkNumber: schema.corporateContacts.kvkNumber, paymentTermsDays: schema.corporateContacts.paymentTermsDays })
        .from(schema.corporateContacts)
        .where(and(eq(schema.corporateContacts.id, input.contactId), isNotNull(schema.corporateContacts.passwordSetAt)))
        .limit(1)
    : [];
  if (input.contactId && !partner) return fail("That partner has no account.");

  const name = input.name || partner?.name;
  const email = input.email || partner?.email;
  if (!name) return fail("Enter the contact's name.");
  if (!email || !z.email().safeParse(email).success) return fail("Enter a valid contact email.");

  // One stop per line, optionally "Place | minutes of waiting"
  const stops = input.stops
    .split("\n")
    .map((line) => {
      const [place, wait] = line.split("|");
      return { place: place.trim().slice(0, 200), wait: asWait(wait?.trim(), rules.waitingMinutes) };
    })
    .filter((s) => s.place)
    .slice(0, MAX_STOPS);

  const trip = {
    service: input.service,
    collection: input.collection,
    destination: input.destination,
    destinations: stops.length > 0 ? stops.map((s) => s.place) : null,
    destinationWaits: stops.length > 0 ? stops.map((s) => s.wait) : null,
    pickupAt: input.pickupAt,
    passengers: input.passengers,
    luggage: input.luggage,
    handLuggage: input.handLuggage,
    vehicle: input.vehicle,
  };
  // A booking for a partner is at the corporate rates
  const priceEstimate = await priceForRequest(trip, partner ? "corporate" : "public");
  if (priceEstimate) {
    priceEstimate.purpose = input.service === "private_occasion" || (input.service !== "business_travel" && !input.entity && !partner) ? "private" : "business";
  }

  let request: QuoteRequest;
  try {
    request = await createQuoteRequest(
      {
        ...trip,
        priceEstimate,
        name,
        email,
        phone: input.phone,
        notes: input.notes,
        internalNotes: input.internalNotes,
        status: input.status,
        quotedAmount: input.quotedAmount,
        entity: input.entity ?? partner?.companyName ?? null,
        entityKvk: input.entityKvk ?? partner?.kvkNumber ?? null,
        corporateContactId: partner?.id ?? null,
        invoiceTermsDays: partner ? corporateMonthlyTerms(partner.paymentTermsDays) : null,
        locale: partner?.locale ?? input.locale,
        source: "admin",
        // Paid at booking too (the client, 15 Nov 2026): the customer consents and pays on the booking's page, which the
        // email links to; the team has already seen it, so the payment announces nothing
        // A company on a payment window is invoiced instead; one whose terms were withdrawn pays at booking like anyone else
        ...(partner && corporateMonthlyTerms(partner.paymentTermsDays) != null ? { paymentPlan: null } : planForNewBooking(input.pickupAt, priceEstimate)),
      },
      [
        { adminId: admin.id, event: "received", params: { by: "team" } },
        ...(partner ? [{ adminId: admin.id, event: "attached", params: { partner: partner.name, by: "team" as const } }] : []),
      ],
    );
  } catch (err) {
    if (err instanceof NoVehicleError) return fail("No vehicles available for this time slot.");
    if (err instanceof CarClashError) return fail(`That car is already booked at that time (${err.reference}). Choose another car, or save the booking as quoted until one is free.`);
    console.error("[admin] booking create failed", err);
    return fail("Could not create the booking. Please try again.");
  }

  if (request.status === "new") request = await confirmIfAutomatic(request, false);
  if (request.paymentPlan) await markAnnounced(request.id);

  // The person the booking is for is told it exists. A partner whose booking is already quoted or confirmed gets that
  // email, which says more; every other booking gets the plain "we have recorded this" one, unless the team unticked it
  // (a phone booking may carry no real email address).
  const kind = request.status === "confirmed" ? "confirmed" : request.status === "quoted" && request.quotedAmount ? "quoted" : null;
  if (partner && kind) after(() => emailPartnerBooking({ request, to: partner, kind }));
  else if (values.notifyClient === "on") after(() => emailBookingRecorded(request));
  // Saved straight as confirmed (or completed): its Moneybird invoice, emailed only when the customer is told of the booking
  if (request.status === "confirmed" || request.status === "completed") {
    syncAfter(request.id, { deliver: (partner && kind) || values.notifyClient === "on" ? "Email" : "Manual" });
  }
  revalidatePath("/admin/corporate");
  revalidatePath("/admin/introducers");
  revalidatePath("/admin");
  if (request.corporateContactId) {
    revalidatePath(`/admin/corporate/${request.corporateContactId}`);
    await refreshCorporateInvoiceForRequest(request.id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  }
  // The form opens this page once. redirect() here is replayed when New booking is opened again.
  return { createdId: request.id };
}