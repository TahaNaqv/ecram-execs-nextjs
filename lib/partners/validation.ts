import { z } from "zod";
import { DECLARATIONS, DRIVER_CRITERIA, type Declaration, type DocumentName } from "./criteria";
import { LOCALES } from "@/lib/i18n/config";
import { phoneLengthOk } from "@/lib/phone";

/** The messages the schema needs. `dictionary.forms` satisfies this structurally. */
export type ApplicationMessages = {
  nameRequired: string;
  nameTooLong: string;
  emailInvalid: string;
  phoneCountryInvalid: string;
  phoneNumberInvalid: string;
  kvkInvalid: string;
  experienceRequired: string;
  experienceWhole: string;
  experienceMin: string;
  experienceMax: string;
  plateInvalid: string;
  notesTooLong: string;
  declarationRequired: string;
};

const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (token, key: string) => (key in values ? String(values[key]) : token));

export const applicationSchema = (t: ApplicationMessages) => {
  const confirmed = z.literal("on", { error: t.declarationRequired });
  return z.object({
    name: z.string().trim().min(1, t.nameRequired).max(120, t.nameTooLong),
    email: z.string().trim().toLowerCase().max(200).pipe(z.email(t.emailInvalid)),
    // The country code is chosen apart from the number, as in the booking form; the number is held to that country's length
    phoneCountry: z
      .string()
      .trim()
      .transform((v) => v.replace(/^\+/, ""))
      .pipe(z.string().regex(/^[0-9]{1,4}$/, t.phoneCountryInvalid)),
    phone: z
      .string()
      .trim()
      .regex(/^[0-9 ()\-.]{5,24}$/, t.phoneNumberInvalid),
    // TODO: restore KVK & license validation after testing
    // Was: 8-digit KvK only — `.pipe(z.string().regex(/^\d{8}$/, t.kvkInvalid))`
    kvk: z
      .string()
      .transform((v) => v.replace(/\s/g, ""))
      .pipe(z.string().max(32)),
    experienceYears: z.coerce
      .number({ error: t.experienceRequired })
      .int(t.experienceWhole)
      .min(DRIVER_CRITERIA.minExperienceYears, fill(t.experienceMin, { years: DRIVER_CRITERIA.minExperienceYears }))
      .max(60, t.experienceMax),
    // Dutch plates are 6 letters/digits, written with or without dashes
    plate: z
      .string()
      .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, ""))
      .pipe(z.string().regex(/^[A-Z0-9]{6}$/, t.plateInvalid)),
    notes: z.string().trim().max(2000, t.notesTooLong).optional(),
    // `next/root-params` is unavailable in Server Actions, so the form carries the locale.
    locale: z.enum(LOCALES).catch("en"),
    ...(Object.fromEntries(DECLARATIONS.map((d) => [d, confirmed])) as Record<Declaration, typeof confirmed>),
  }).superRefine(({ phoneCountry, phone }, ctx) => {
    if (!phoneLengthOk(phoneCountry, phone)) ctx.addIssue({ code: "custom", path: ["phone"], message: t.phoneNumberInvalid });
  }).transform(({ phoneCountry, phone, ...rest }) => ({ ...rest, phone: `+${phoneCountry} ${phone}` }));
};

export type ApplicationInput = z.infer<ReturnType<typeof applicationSchema>>;
export type ApplicationField = keyof ApplicationInput;
/** Everything the form can flag an error on */
export type FormField = ApplicationField | "phoneCountry" | DocumentName;
