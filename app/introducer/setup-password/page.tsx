import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isPublicLocale, LANDING_LOCALE } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";

export const instant = false;

/** Older unprefixed setup links now open the localized page, with the token kept on the query string. */
export default async function IntroducerSetupRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const saved = (await cookies()).get("NEXT_LOCALE")?.value;
  const locale = isPublicLocale(saved) ? saved : LANDING_LOCALE;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") params.set(key, value);
  }
  const query = params.toString();
  redirect(`${localizedPath("/introducer/setup-password", locale)}${query ? `?${query}` : ""}`);
}
