import { z } from "zod";
import { LOCALES } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import type { Dictionary } from "@/lib/i18n/types";
import { phoneLengthOk } from "@/lib/phone";
import { capacityProblem, MAX_BAGS, MAX_PASSENGERS, MAX_SMALL_BAGS, samePlace } from "@/app/[locale]/_components/booking/trip";
import { billingCityName, isBillingCity } from "@/lib/places/cities";
import { VEHICLE_KEYS } from "@/lib/fleet/vehicles";
import { amsterdamWall, isBeforeLead } from "@/lib/time/amsterdam";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
export const normalizePassword = (value: string) => value.normalize("NFKC");

export const CONTACT_METHODS = ["email", "phone", "whatsapp"] as const;
/** The payment windows a partner can ask for at sign-up, in days (the admin's choices; corporate_contacts check). */
export const PAYMENT_WINDOWS = [7, 14, 30] as const;
/** The fleet keys a partner can name as their preferred vehicle: the same keys the admin stores (lib/fleet/vehicles.ts). */
export const SIGNUP_VEHICLE_KEYS = VEHICLE_KEYS;
export const TRIP_TIMES = ["morning", "afternoon", "evening"] as const;
export const DURATIONS = ["2_4", "2_8", "2_12", "2_24"] as const;
/** One-way or hourly, matching the two journey kinds in Plan Your Journey. */
export const RETURN_STATUSES = ["one_way", "hourly"] as const;

export const CORPORATE_VEHICLES = [
  { key: "audi_etron_gt", name: "Audi A6 Sportback e-tron S edition", fleetKey: "audi" },
  { key: "mercedes_vle_300", name: "Mercedes-Benz VLE 300", fleetKey: "mercedes_vle_300" },
  { key: "cadillac_escalade_iq", name: "Cadillac Escalade IQ", fleetKey: "cadillac_escalade" },
  { key: "range_rover_ev", name: "Range Rover EV450 HSE", fleetKey: "range_rover" },
  { key: "hongqi_e_hs9", name: "Hongqi E-HS9 President", fleetKey: "hongqi_e_hs9" },
  { key: "mercedes_esprinter", name: "Mercedes-Benz eSprinter 420 RWD PRO", fleetKey: "mercedes_esprinter" },
] as const;
export const CORPORATE_VEHICLE_KEYS = CORPORATE_VEHICLES.map((v) => v.key) as [
  (typeof CORPORATE_VEHICLES)[number]["key"],
  ...(typeof CORPORATE_VEHICLES)[number]["key"][],
];

type FormMessages = Pick<
  Dictionary["forms"],
  | "emailInvalid"
  | "nameRequired"
  | "nameTooLong"
  | "phoneInvalid"
  | "phoneCountryInvalid"
  | "phoneNumberInvalid"
  | "kvkInvalid"
  | "notesTooLong"
  | "pickupInvalid"
  | "pickupTooSoon"
  | "returnInvalid"
  | "returnBeforePickup"
  | "samePlace"
  | "vehiclePassengers"
  | "vehicleLuggage"
>;
type CorporateMessages = Pick<
  Dictionary["corporatePartner"],
  | "positionRequired"
  | "positionTooLong"
  | "codeInvalidFormat"
  | "chooseOption"
  | "companyRequired"
  | "companyTooLong"
  | "companyNumberInvalid"
  | "signatoryRequired"
  | "pointOfCallRequired"
  | "billingStreetRequired"
  | "billingPostcodeRequired"
  | "billingCityRequired"
  | "billingCityInvalid"
  | "billingCountryInvalid"
  | "billingVatInvalid"
  | "billingEmailInvalid"
  | "collectionRequired"
  | "destinationRequired"
  | "luggageInvalid"
  | "fieldTooLong"
  | "passwordTooShort"
  | "passwordTooLong"
  | "passwordMismatch"
  | "passwordWeak"
>;

/** Upper, lower, digit, and a non-alphanumeric character. */
export function passwordStrong(value: string): boolean {
  return /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value) && /[^A-Za-z0-9]/.test(value);
}

const email = (message: string) => z.string().trim().toLowerCase().max(200, message).pipe(z.email(message));

export const requestSchema = (f: FormMessages, c: CorporateMessages) =>
  z.object({
    email: email(f.emailInvalid),
    name: z.string().trim().min(1, f.nameRequired).max(120, f.nameTooLong),
    position: z.string().trim().min(1, c.positionRequired).max(120, c.positionTooLong),
    companyName: z.string().trim().min(1, c.companyRequired).max(200, c.companyTooLong),
    kvkNumber: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 .\-/]{2,24}$/, c.companyNumberInvalid),
    signatory: z.string().trim().min(1, c.signatoryRequired).max(120, c.fieldTooLong),
    pointOfCall: z.string().trim().min(1, c.pointOfCallRequired).max(120, c.fieldTooLong),
    billingStreet: z.string().trim().min(2, c.billingStreetRequired).max(200, c.fieldTooLong),
    billingPostcode: z.string().trim().min(2, c.billingPostcodeRequired).max(20, c.fieldTooLong),
    billingCity: z
      .string()
      .trim()
      .min(1, c.billingCityRequired)
      .max(100, c.fieldTooLong)
      .refine(isBillingCity, c.billingCityInvalid)
      .transform((city) => billingCityName(city) ?? city),
    billingCountry: z
      .string()
      .trim()
      .transform((v) => (v || "NL").toUpperCase())
      .pipe(z.string().regex(/^[A-Z]{2}$/, c.billingCountryInvalid)),
    billingVat: z
      .string()
      .trim()
      .max(30, c.fieldTooLong)
      .regex(/^[A-Za-z0-9 .-]*$/, c.billingVatInvalid)
      .transform((v) => (v ? v.replace(/[\s.-]/g, "").toUpperCase() : null)),
    billingEmail: z
      .string()
      .trim()
      .max(254, c.fieldTooLong)
      .refine((v) => v === "" || z.email().safeParse(v).success, { error: c.billingEmailInvalid })
      .transform((v) => (v ? v.toLowerCase() : null)),
    phoneCountryCode: z.string().trim().min(1).default("+31"),
    phone: z.string().trim(),
    marketingConsent: z.preprocess((v) => v === "on", z.boolean()),
    locale: z.enum(LOCALES).catch("en"),
    // The same choices as the admin's partner panel (the client, 28 Nov 2026). All optional; the payment window is only a
    // request: the team sets the actual one
    preferredVehicle: z
      .string()
      .trim()
      .transform((v) => SIGNUP_VEHICLE_KEYS.find((key) => key === v) ?? null),
    preferredContact: z
      .string()
      .trim()
      .transform((v) => (CONTACT_METHODS as readonly string[]).includes(v) ? (v as (typeof CONTACT_METHODS)[number]) : null),
    requestedPaymentTermsDays: z
      .string()
      .trim()
      .transform((v) => (PAYMENT_WINDOWS as readonly number[]).includes(Number(v)) ? Number(v) : null),
  }).superRefine((v, ctx) => {
    const digits = v.phone.replace(/\D/g, "");
    if (!/^\d{8,15}$/.test(digits) || !phoneLengthOk(v.phoneCountryCode, digits)) {
      ctx.addIssue({ code: "custom", path: ["phone"], message: f.phoneNumberInvalid });
    }
  });

export const resetRequestSchema = (f: FormMessages) => z.object({ email: email(f.emailInvalid), locale: z.enum(LOCALES).catch("en") });

export const codeSchema = (c: CorporateMessages) =>
  z.object({
    code: z.string().trim().regex(/^[0-9]{6}$/, c.codeInvalidFormat),
    locale: z.enum(LOCALES).catch("en"),
  });

export const completeSchema = (c: CorporateMessages) =>
  z
    .object({
      password: z
        .string()
        .transform(normalizePassword)
        .pipe(
          z
            .string()
            .min(PASSWORD_MIN, interpolate(c.passwordTooShort, { min: PASSWORD_MIN }))
            .max(PASSWORD_MAX, interpolate(c.passwordTooLong, { max: PASSWORD_MAX }))
            .refine(passwordStrong, c.passwordWeak),
        ),
      confirmPassword: z.string().transform(normalizePassword),
      locale: z.enum(LOCALES).catch("en"),
    })
    .refine((v) => v.password === v.confirmPassword, { path: ["confirmPassword"], error: c.passwordMismatch });

export const onboardingSchema = (f: FormMessages, c: CorporateMessages) =>
  z.object({
    company: z.string().trim().min(1, c.companyRequired).max(200, c.companyTooLong),
    companyNumber: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 .\-/]{2,24}$/, c.companyNumberInvalid),
    phoneCountry: z
      .string()
      .trim()
      .transform((v) => v.replace(/^\+/, ""))
      .pipe(z.string().regex(/^[0-9]{1,4}$/, f.phoneCountryInvalid)),
    phone: z
      .string()
      .trim()
      .regex(/^[0-9 ()\-.]{5,20}$/, f.phoneNumberInvalid),
    contactMethod: z.enum(CONTACT_METHODS, { error: c.chooseOption }),
    signatory: z.string().trim().min(1, c.signatoryRequired).max(120, c.fieldTooLong),
    pointOfCall: z.string().trim().min(1, c.pointOfCallRequired).max(120, c.fieldTooLong),
    vehicle: z.enum(CORPORATE_VEHICLE_KEYS, { error: c.chooseOption }),
    tripTime: z.enum(TRIP_TIMES, { error: c.chooseOption }),
    duration: z.enum(DURATIONS, { error: c.chooseOption }),
    collection: z.string().trim().min(1, c.collectionRequired).max(200, c.fieldTooLong),
    destination: z.string().trim().min(1, c.destinationRequired).max(200, c.fieldTooLong),
    // Same wall-clock string the date field submits ("YYYY-MM-DDTHH:mm"), stored as Netherlands time
    pickupAt: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, f.pickupInvalid)
      .refine((value) => !isBeforeLead(value, amsterdamWall()), f.pickupTooSoon),
    passengers: z.coerce.number({ error: c.chooseOption }).int().min(1, c.chooseOption).max(MAX_PASSENGERS, c.chooseOption),
    luggage: z.coerce.number({ error: c.luggageInvalid }).int().min(0, c.luggageInvalid).max(MAX_BAGS, c.luggageInvalid),
    handLuggage: z.coerce.number().int().min(0).max(MAX_SMALL_BAGS),
    returnStatus: z.enum(RETURN_STATUSES, { error: c.chooseOption }),
    // Present only when the booker opened "Add a return journey". Empty means they opened it and did not choose a time.
    returnAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, f.returnInvalid).optional(),
    stops: z
      .array(
        z.object({
          place: z.string().trim().min(1).max(200, c.fieldTooLong),
          wait: z.number().int().min(0).max(180),
        }),
      )
      .max(5),
    notes: z.string().trim().max(2000, f.notesTooLong).optional(),
    locale: z.enum(LOCALES).catch("en"),
  }).superRefine((v, ctx) => {
    if (!phoneLengthOk(v.phoneCountry, v.phone)) ctx.addIssue({ code: "custom", path: ["phone"], message: f.phoneNumberInvalid });
    if (v.returnAt && v.returnAt <= v.pickupAt) ctx.addIssue({ code: "custom", path: ["returnAt"], message: f.returnBeforePickup });
    if (samePlace(v.collection, v.destination)) ctx.addIssue({ code: "custom", path: ["destination"], message: f.samePlace });
    const fleetKey = CORPORATE_VEHICLES.find((car) => car.key === v.vehicle)?.fleetKey;
    const fit = capacityProblem(fleetKey, v.passengers, v.luggage);
    if (fit.passengers) ctx.addIssue({ code: "custom", path: ["vehicle"], message: f.vehiclePassengers });
    if (fit.luggage) ctx.addIssue({ code: "custom", path: ["luggage"], message: f.vehicleLuggage });
  }).transform(({ phoneCountry, phone, ...rest }) => ({ ...rest, phone: `+${phoneCountry} ${phone}` }));

export type RequestField = keyof z.input<ReturnType<typeof requestSchema>>;
export type OnboardingField = keyof z.input<ReturnType<typeof onboardingSchema>>;
export type CompleteField = keyof z.input<ReturnType<typeof completeSchema>>;
export type CodeField = keyof z.input<ReturnType<typeof codeSchema>>;