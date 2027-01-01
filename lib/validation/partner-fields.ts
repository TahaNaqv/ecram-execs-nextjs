import { z } from "zod";

/** Shared field rules for introducer and corporate-partner forms, server actions, and portal APIs. */

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const ISO_COUNTRY = /^[A-Z]{2}$/;
export const E164 = /^\+[1-9]\d{6,14}$/;
export const LEGAL_NAME = /^[\p{L}\p{N}\s\-'&.]+$/u;
export const DUTCH_BTW = /^NL\d{9}B\d{2}$/;
export const EU_VAT = /^[A-Z]{2}[A-Z0-9]{4,14}$/;
export const BIC = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
export const SEPA_REFERENCE = /^[a-zA-Z0-9/\-?:().,'+ ]*$/;
export const PO_REFERENCE = /^[a-zA-Z0-9\-/_ ]*$/;
export const FLIGHT_NUMBER = /^[A-Z0-9][A-Z0-9 -]{1,11}$|^[A-Z0-9]{1,3}-[A-Z0-9]{1,8}$/;
export const REGISTRATION = /^[A-Z0-9]{4,20}$/;
export const PDF_MAX_BYTES = 10 * 1024 * 1024;
export const INVITE_HOURS = 48;
export const INVITE_RESEND_MS = 5 * 60 * 1000;

export const INTRODUCER_TYPES = ["individual", "company"] as const;
export const VAT_STATUSES = ["nl_21", "eu_reverse_charge", "non_vat"] as const;
export const INTRODUCER_STATUSES = ["active", "terminated"] as const;
export const CORPORATE_USER_ROLES = ["company_admin", "authorised_booker"] as const;
export const CORPORATE_USER_STATUSES = ["invited", "active", "suspended", "removed"] as const;
export const PAYMENT_TERMS = [3, 7] as const;
/** Live hospitality keys. Spec aliases chocolate/newspaper map onto these. */
export const HOSPITALITY_KEYS = ["champagne", "chocolates", "flowers", "newspapers"] as const;

const HOSPITALITY_ALIAS: Record<string, (typeof HOSPITALITY_KEYS)[number]> = {
  champagne: "champagne",
  chocolate: "chocolates",
  chocolates: "chocolates",
  flowers: "flowers",
  newspaper: "newspapers",
  newspapers: "newspapers",
};

/** ISO 13616 lengths for the countries this desk is most likely to pay. Unknown countries still need 15–34 characters. */
const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28,
  CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18,
  GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32,
  LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27,
  ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

export const SEPA_COUNTRIES = new Set([
  "AD", "AT", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GI", "GR", "HR", "HU",
  "IE", "IS", "IT", "LI", "LT", "LU", "LV", "MC", "MT", "NL", "NO", "PL", "PT", "RO", "SE", "SI", "SK", "SM", "VA",
]);

export function fieldIssues(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the highlighted fields.";
}

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

export function normalizeIban(value: string) {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function normalizeVat(value: string) {
  return value.replace(/\s+/g, "").toUpperCase();
}

/** Accepts a stored phone with spaces and returns E.164 when the digits form a valid international number. */
export function toE164(value: string): string | null {
  const compact = value.trim().replace(/[\s()-]/g, "");
  return E164.test(compact) ? compact : null;
}

export function isSepaCountry(country: string) {
  return SEPA_COUNTRIES.has(country.trim().toUpperCase());
}

export function ibanChecksumOk(iban: string) {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let expanded = "";
  for (const char of rearranged) {
    const code = char.charCodeAt(0);
    expanded += code >= 65 && code <= 90 ? String(code - 55) : char;
  }
  let remainder = 0;
  for (const digit of expanded) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1;
}

export function ibanValid(iban: string) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return false;
  const expected = IBAN_LENGTH[iban.slice(0, 2)];
  if (expected ? iban.length !== expected : iban.length < 15 || iban.length > 34) return false;
  if (iban.startsWith("NL") && !/^NL\d{2}[A-Z]{4}\d{10}$/.test(iban)) return false;
  return ibanChecksumOk(iban);
}

export function validIsoDate(value: string) {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function addYears(isoDate: string, years: number) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.toISOString().slice(0, 10);
}

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .max(255, "Email can be at most 255 characters.")
  .pipe(z.email("Enter a valid email address."));

const countryField = z
  .string()
  .trim()
  .toUpperCase()
  .regex(ISO_COUNTRY, "Use a two-letter country code, such as NL.");

export const introducerProfileSchema = (today: string, complete = true) =>
  z
    .object({
      introducerType: z.enum(INTRODUCER_TYPES, { error: "Choose individual or company." }),
      legalName: z
        .string()
        .trim()
        .min(2, "Legal name must be 2–120 characters.")
        .max(120, "Legal name must be 2–120 characters.")
        .regex(LEGAL_NAME, "Legal name may contain letters, digits, spaces, hyphens, apostrophes, periods, and &."),
      titlePosition: z.string().trim().max(80, "Title or position must be 2–80 characters."),
      companyName: z.string().trim().max(150, "Company name must be 2–150 characters."),
      registrationNumber: z.string().trim().toUpperCase().max(20, "Registration number must be 4–20 letters or digits."),
      vatStatus: complete ? z.enum(VAT_STATUSES, { error: "Choose a VAT status." }) : z.union([z.enum(VAT_STATUSES), z.literal("")]),
      vatNumber: z.string().trim(),
      legalBillingAddress: complete
        ? z.string().trim().min(10, "Billing address must be 10–300 characters.").max(300, "Billing address must be 10–300 characters.")
        : z.string().trim().max(300, "Billing address must be 10–300 characters."),
      country: countryField,
      email: emailField,
      phone: complete
        ? z.string().trim().regex(E164, "Enter the phone in international format, starting with + and the country code.")
        : z.string().trim(),
      accountHolderName: complete
        ? z.string().trim().min(2, "Account holder must be 2–120 characters.").max(120, "Account holder must be 2–120 characters.")
        : z.string().trim().max(120, "Account holder must be 2–120 characters."),
      bankName: complete
        ? z.string().trim().min(2, "Bank name must be 2–100 characters.").max(100, "Bank name must be 2–100 characters.")
        : z.string().trim().max(100, "Bank name must be 2–100 characters."),
      bankAddress: complete
        ? z.string().trim().min(5, "Bank address must be 5–250 characters.").max(250, "Bank address must be 5–250 characters.")
        : z.string().trim().max(250, "Bank address must be 5–250 characters."),
      bankCountry: complete ? countryField : z.string().trim().toUpperCase(),
      iban: z.string().trim().transform(normalizeIban),
      bicSwift: z.string().trim().toUpperCase(),
      currency: z.literal("EUR", { error: "Payout currency is EUR only." }),
      paymentReference: z.string().trim().max(35, "Payment reference can be at most 35 characters."),
      agreementEffectiveDate: z.string().trim(),
      status: z.enum(INTRODUCER_STATUSES, { error: "Choose active or terminated." }),
    })
    .superRefine((value, ctx) => {
      if (value.introducerType === "company") {
        if (value.titlePosition.length < 2 || value.titlePosition.length > 80) {
          ctx.addIssue({ code: "custom", path: ["titlePosition"], message: "Title or position is required for a company and must be 2–80 characters." });
        }
        if (value.companyName.length < 2 || value.companyName.length > 150) {
          ctx.addIssue({ code: "custom", path: ["companyName"], message: "Company name is required and must be 2–150 characters." });
        }
      } else if (value.titlePosition && (value.titlePosition.length < 2 || value.titlePosition.length > 80)) {
        ctx.addIssue({ code: "custom", path: ["titlePosition"], message: "Title or position must be 2–80 characters." });
      }
      if (value.registrationNumber) {
        if (value.country === "NL" && value.introducerType === "company") {
          if (!/^\d{8}$/.test(value.registrationNumber) && !REGISTRATION.test(value.registrationNumber)) {
            ctx.addIssue({ code: "custom", path: ["registrationNumber"], message: "Enter a KvK number of 8 digits, or a foreign registration number." });
          }
        } else if (!REGISTRATION.test(value.registrationNumber)) {
          ctx.addIssue({ code: "custom", path: ["registrationNumber"], message: "Registration number must be 4–20 letters or digits." });
        }
      } else if (complete && value.country === "NL" && value.introducerType === "company") {
        ctx.addIssue({ code: "custom", path: ["registrationNumber"], message: "KvK number must be exactly 8 digits" });
      }
      const vat = normalizeVat(value.vatNumber);
      if (value.vatStatus === "nl_21") {
        if (!DUTCH_BTW.test(vat)) ctx.addIssue({ code: "custom", path: ["vatNumber"], message: "Enter a Dutch VAT number like NL123456789B01." });
      } else if (value.vatStatus === "eu_reverse_charge") {
        if (!EU_VAT.test(vat) || vat.startsWith("NL")) {
          ctx.addIssue({ code: "custom", path: ["vatNumber"], message: "Enter a non-Dutch EU VAT number." });
        }
      }
      if (value.iban) {
        if (!ibanValid(value.iban)) ctx.addIssue({ code: "custom", path: ["iban"], message: "Enter a valid IBAN, including the checksum." });
        else if (value.bankCountry && value.iban.slice(0, 2) !== value.bankCountry) {
          ctx.addIssue({ code: "custom", path: ["iban"], message: "The IBAN country must match the bank country." });
        }
      } else if (complete) {
        ctx.addIssue({ code: "custom", path: ["iban"], message: "Enter a valid IBAN, including the checksum." });
      }
      if (value.bankCountry && !isSepaCountry(value.bankCountry)) {
        if (!BIC.test(value.bicSwift)) ctx.addIssue({ code: "custom", path: ["bicSwift"], message: "BIC / SWIFT is required for a bank outside SEPA." });
      } else if (value.bicSwift && !BIC.test(value.bicSwift)) {
        ctx.addIssue({ code: "custom", path: ["bicSwift"], message: "Enter a valid BIC / SWIFT, or leave it empty." });
      }
      if (value.paymentReference && !SEPA_REFERENCE.test(value.paymentReference)) {
        ctx.addIssue({ code: "custom", path: ["paymentReference"], message: "Payment reference may only use SEPA-safe characters." });
      }
      if (!value.agreementEffectiveDate && !complete) {
        // Existing live introducers can be saved before the full legal profile is filled in.
      } else if (!validIsoDate(value.agreementEffectiveDate)) {
        ctx.addIssue({ code: "custom", path: ["agreementEffectiveDate"], message: "Enter the agreement date as YYYY-MM-DD." });
      } else if (value.agreementEffectiveDate > addYears(today, 1)) {
        ctx.addIssue({ code: "custom", path: ["agreementEffectiveDate"], message: "The agreement date cannot be more than one year in the future." });
      }
    })
    .transform((value) => ({
      ...value,
      titlePosition: value.titlePosition || null,
      companyName: value.introducerType === "individual" ? null : value.companyName,
      registrationNumber: value.registrationNumber || null,
      vatStatus: value.vatStatus || null,
      vatNumber: value.vatStatus === "non_vat" || !value.vatStatus ? null : normalizeVat(value.vatNumber),
      bicSwift: value.bicSwift || null,
      paymentReference: value.paymentReference || null,
    }));

export type IntroducerProfile = z.output<ReturnType<typeof introducerProfileSchema>>;

export const introducerCompanyDatesSchema = (today: string) =>
  z
    .object({
      dateOfIntroduction: z.string().trim(),
      firstCompletedBookingDate: z.string().trim().nullable(),
    })
    .superRefine((value, ctx) => {
      if (!validIsoDate(value.dateOfIntroduction)) {
        ctx.addIssue({ code: "custom", path: ["dateOfIntroduction"], message: "Enter the introduction date as YYYY-MM-DD." });
      } else if (value.dateOfIntroduction > today) {
        ctx.addIssue({ code: "custom", path: ["dateOfIntroduction"], message: "The introduction date cannot be in the future." });
      }
      if (value.firstCompletedBookingDate) {
        if (!validIsoDate(value.firstCompletedBookingDate)) {
          ctx.addIssue({ code: "custom", path: ["firstCompletedBookingDate"], message: "Enter the first booking date as YYYY-MM-DD." });
        } else if (validIsoDate(value.dateOfIntroduction) && value.firstCompletedBookingDate < value.dateOfIntroduction) {
          ctx.addIssue({ code: "custom", path: ["firstCompletedBookingDate"], message: "The first completed booking cannot be before the introduction." });
        }
      }
    });

export const discrepancyNoteSchema = z
  .string()
  .trim()
  .min(10, "Describe the discrepancy in at least 10 characters.")
  .max(1000, "The note can be at most 1000 characters.");

export const billingEmailSchema = emailField;

export const PAYMENT_TERMS_MESSAGE = "Choose 3 days, 7 days, or pay at booking.";

/** The form value for a company without a payment window: the team withdrew its terms, it pays at booking. Stored as NULL. */
export const PAY_AT_BOOKING = "pay_at_booking";

/**
 * Reads a payment-terms form value: "3", "7" or "pay_at_booking" (null). Anything else, an empty value included, is
 * refused: a missing or garbled value must never quietly turn a 7-day account into a 3-day one. The caller keeps the
 * account's current value when the form did not send the field at all.
 */
export function parsePaymentTerms(value: unknown): { ok: true; days: 3 | 7 | null } | { ok: false } {
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === PAY_AT_BOOKING) return { ok: true, days: null };
  if (raw === 3 || raw === "3") return { ok: true, days: 3 };
  if (raw === 7 || raw === "7") return { ok: true, days: 7 };
  return { ok: false };
}

/** The form value of a stored window. */
export function paymentTermsFormValue(days: number | null | undefined): string {
  return days == null ? PAY_AT_BOOKING : days === 7 ? "7" : "3";
}

export const paymentTermsSchema = z.union([z.literal(3), z.literal(7)], { error: PAYMENT_TERMS_MESSAGE });

export const paymentTermsFieldSchema = z
  .union([z.literal("3"), z.literal("7"), z.literal(3), z.literal(7), z.literal(PAY_AT_BOOKING)], { error: PAYMENT_TERMS_MESSAGE })
  .transform((value) => (value === PAY_AT_BOOKING ? null : value === 7 || value === "7" ? 7 : 3) as 3 | 7 | null);

export const dutchKvkSchema = z
  .string()
  .trim()
  .refine(
    (value) => value === "" || /^\d{8}$/.test(value) || REGISTRATION.test(value.toUpperCase()),
    "Enter a KvK number of 8 digits, or a foreign registration number.",
  );

export const corporateVatSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase())
  .refine(
    (value) => value === "" || DUTCH_BTW.test(value) || (EU_VAT.test(value) && !value.startsWith("NL")),
    "Enter a VAT number like NL123456789B01, or a non-Dutch EU VAT number.",
  );

export const corporatePartnerSaveSchema = z.object({
  companyName: z.string().trim().min(2, "Enter the company name.").max(200, "Company name can be at most 200 characters."),
  kvkNumber: dutchKvkSchema,
  vatNumber: corporateVatSchema.optional(),
  billingEmail: billingEmailSchema.optional(),
  billingCountry: z.string().trim().toUpperCase().regex(ISO_COUNTRY, "Use a two-letter country code, such as NL.").optional(),
  paymentTermsDays: paymentTermsFieldSchema.optional(),
});

export const corporateUserSchema = z.object({
  fullName: z.string().trim().min(2, "Name must be 2–120 characters.").max(120, "Name must be 2–120 characters."),
  email: emailField,
  phone: z
    .string()
    .trim()
    .refine((value) => value === "" || toE164(value) !== null, "Enter the phone in international format, starting with + and the country code.")
    .transform((value) => (value ? toE164(value) : null)),
  role: z.enum(CORPORATE_USER_ROLES, { error: "Choose company admin or authorised booker." }),
  status: z.enum(CORPORATE_USER_STATUSES).optional(),
});

export const corporateBookingFieldsSchema = z.object({
  poCostCentreRef: z
    .string()
    .trim()
    .max(60, "PO or cost-centre reference can be at most 60 characters.")
    .regex(PO_REFERENCE, "PO or cost-centre reference may only contain letters, digits, spaces, hyphens, slashes, and underscores.")
    .transform((value) => value || null),
  flightNumber: z
    .string()
    .trim()
    .toUpperCase()
    .max(12, "Flight number can be at most 12 characters.")
    .refine((value) => value === "" || FLIGHT_NUMBER.test(value.replace(/\s+/g, " ")), "Enter a flight number like KL1234 or an aircraft registration like PH-ABC.")
    .transform((value) => value || null),
});

export function hospitalityPicks(raw: unknown): { ok: true; picks: { key: (typeof HOSPITALITY_KEYS)[number]; count: number; option?: string }[] } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, picks: [] };
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: "Hospitality add-ons could not be read." };
    }
  }
  if (!Array.isArray(parsed)) return { ok: false, error: "Hospitality add-ons could not be read." };
  const picks: { key: (typeof HOSPITALITY_KEYS)[number]; count: number; option?: string }[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") return { ok: false, error: "Hospitality add-ons could not be read." };
    const keyRaw = String((item as { key?: unknown }).key ?? "");
    const key = HOSPITALITY_ALIAS[keyRaw];
    if (!key) return { ok: false, error: "Choose only champagne, chocolate, flowers, or newspaper." };
    if (seen.has(key)) continue;
    seen.add(key);
    const countRaw = (item as { count?: unknown }).count;
    const count = typeof countRaw === "number" && Number.isInteger(countRaw) && countRaw > 0 ? Math.min(countRaw, 10) : 1;
    const option = key === "chocolates" ? "classic" : undefined;
    picks.push(option ? { key, count, option } : { key, count });
  }
  return { ok: true, picks };
}

export function passwordMeetsRules(value: string) {
  return value.length >= 12 && value.length <= 128 && /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value) && /[^A-Za-z0-9]/.test(value);
}

export const pdfUploadIssue = (file: { type: string; size: number; name?: string }) => {
  if (file.size <= 0) return "Choose a PDF file.";
  if (file.size > PDF_MAX_BYTES) return "The PDF must be 10 MB or smaller.";
  if (file.type && file.type !== "application/pdf") return "Upload a PDF file.";
  if (file.name && !file.name.toLowerCase().endsWith(".pdf")) return "Upload a PDF file.";
  return null;
};

export function maskKvk(value: string, country = "NL") {
  if (country.trim().toUpperCase() === "NL" || country.trim() === "") return value.replace(/\D/g, "").slice(0, 8);
  return value.replace(/[^a-zA-Z0-9 -]/g, "").slice(0, 32);
}

export function maskVat(value: string, status: string) {
  if (status === "non_vat") return "";
  const clean = value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return status === "nl_21" ? clean.slice(0, 14) : clean.slice(0, 16);
}

export function maskCorporateVat(value: string) {
  return value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 16);
}

export function maskPhone(value: string) {
  return value.replace(/(?!^\+)\D/g, "").slice(0, 16);
}

export function maskIban(value: string) {
  return value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 34);
}

export function maskBic(value: string) {
  return value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 11);
}

export function maskPaymentReference(value: string) {
  return value.replace(/[^a-zA-Z0-9/\-?:().,'+ ]/g, "").slice(0, 35);
}

export function maskPoReference(value: string) {
  return value.replace(/[^a-zA-Z0-9\-/_ ]/g, "").slice(0, 60);
}

export function maskFlightNumber(value: string) {
  return value.replace(/[^a-zA-Z0-9 ]/g, "").toUpperCase().slice(0, 12);
}

export function maskCountry(value: string) {
  return value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);
}

export function kvkLiveError(value: string, country = "NL") {
  if (!value) return "";
  const dutch = country.trim().toUpperCase() === "NL" || country.trim() === "";
  if (dutch) return /^\d{8}$/.test(value) ? "" : "Enter a KvK number of 8 digits.";
  return /^[A-Za-z0-9][A-Za-z0-9 -]{1,31}$/.test(value) ? "" : "Registration number may contain letters, digits, spaces, and hyphens.";
}

export function vatLiveError(value: string, status: string) {
  if (status === "non_vat" || !value) return "";
  if (status === "nl_21") return DUTCH_BTW.test(value) ? "" : "Enter a Dutch VAT number like NL123456789B01.";
  if (status === "eu_reverse_charge") {
    return EU_VAT.test(value) && !value.startsWith("NL") ? "" : "Enter a non-Dutch EU VAT number.";
  }
  return "";
}

export function corporateVatLiveError(value: string) {
  if (!value) return "";
  if (value.startsWith("NL")) return DUTCH_BTW.test(value) ? "" : "Enter a Dutch VAT number like NL123456789B01.";
  return EU_VAT.test(value) ? "" : "Enter a VAT number like NL123456789B01, or a non-Dutch EU VAT number.";
}

export function phoneLiveError(value: string) {
  if (!value) return "";
  return E164.test(value) ? "" : "Enter the phone in international format, starting with + and the country code.";
}

export function ibanLiveError(value: string) {
  if (!value) return "";
  return ibanValid(value) ? "" : "Enter a valid IBAN, including the checksum.";
}

export function bicLiveError(value: string, required: boolean) {
  if (!value) return required ? "BIC / SWIFT is required for a bank outside SEPA." : "";
  return BIC.test(value) ? "" : "BIC / SWIFT must be 8 or 11 letters or digits.";
}

export function flightLiveError(value: string) {
  if (!value) return "";
  return FLIGHT_NUMBER.test(value.replace(/\s+/g, " ").toUpperCase()) ? "" : "Enter a flight number like KL1234 or an aircraft registration like PH-ABC.";
}

export function poLiveError(value: string) {
  if (!value) return "";
  if (value.length > 60) return "PO or cost-centre reference can be at most 60 characters.";
  return PO_REFERENCE.test(value) ? "" : "PO or cost-centre reference may only contain letters, digits, spaces, hyphens, slashes, and underscores.";
}

export async function pdfFileIssue(file: File) {
  const basic = pdfUploadIssue(file);
  if (basic) return basic;
  const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  return pdfBytesIssue(header);
}

export function pdfBytesIssue(bytes: Uint8Array) {
  if (bytes.byteLength > PDF_MAX_BYTES) return "The PDF must be 10 MB or smaller.";
  const header = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0, bytes[4] ?? 0);
  if (bytes.byteLength < 5 || header !== "%PDF-") return "The file is not a PDF.";
  return null;
}

/** Fields an introducer may see. Agreement files, invite tokens, and internal notes stay off this list. */
export const INTRODUCER_PORTAL_PROFILE_KEYS = [
  "legalName",
  "introducerType",
  "companyName",
  "vatNumber",
  "vatStatus",
  "legalBillingAddress",
  "email",
  "phone",
  "accountHolderName",
  "bankName",
  "iban",
  "bicSwift",
] as const;
