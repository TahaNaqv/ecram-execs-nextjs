import { cookies } from "next/headers";
import { isPublicLocale, LANDING_LOCALE, type Locale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";

/** Locale carried by an introducer sign-in or setup form. */
export function localeFromForm(formData: FormData): Locale {
  const value = formData.get("locale");
  const locale = typeof value === "string" ? value : undefined;
  return isPublicLocale(locale) ? locale : LANDING_LOCALE;
}

/** The public introducer sign-in URL for the visitor's saved language. */
export async function introducerLoginPath() {
  const saved = (await cookies()).get("NEXT_LOCALE")?.value;
  const locale = isPublicLocale(saved) ? saved : LANDING_LOCALE;
  return localizedPath("/introducer/login", locale);
}
