import "server-only";
import { redirect } from "next/navigation";
import { currentLocale } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { localizedPath, type AppRoute } from "@/lib/i18n/pathnames";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getCorporateContact } from "./access";
import { contactColumns } from "./columns";
import { corporatePortalSessionRejected, getCorporatePortalUser } from "./portal-session";

/**
 * The gate every portal page goes through, inside its <Suspense> (it reads the visitor's cookie). The sign-in is
 * checked against the database; without one the visitor is sent to log in and brought straight back afterwards.
 */
export async function requirePartner(route: AppRoute, search = "") {
  const locale = await currentLocale();
  const back = `${localizedPath(route, locale)}${search}`;
  const login = `${localizedPath("/corporate-partner/login", locale)}?next=${encodeURIComponent(back)}`;
  if (await corporatePortalSessionRejected()) redirect(login);
  const user = await getCorporatePortalUser();
  let contact = null as Awaited<ReturnType<typeof getCorporateContact>>;
  if (user) {
    const [row] = await db.select(contactColumns).from(schema.corporateContacts).where(eq(schema.corporateContacts.id, user.corporateAccountId)).limit(1);
    contact = row ?? null;
  } else {
    contact = await getCorporateContact();
    if (contact) {
      const [portalUser] = await db.select({ id: schema.corporateUsers.id }).from(schema.corporateUsers).where(eq(schema.corporateUsers.corporateAccountId, contact.id)).limit(1);
      // Removed logins count too: the company cookie alone is only for accounts that never had portal users.
      if (portalUser) contact = null;
    }
  }
  if (!contact) redirect(login);
  return { locale, contact };
}

/**
 * Where to go after signing in, if the visitor was sent to log in from a portal page. Only an address inside the
 * portal of this language is accepted, so the login form cannot be used to send anyone to another site.
 */
export function safeNext(value: string, locale: Locale): string | null {
  const base = localizedPath("/corporate-partner/account", locale);
  if (!value.startsWith(base) || value.length > 300 || /[\\\r\n]/.test(value) || value.includes("//")) return null;
  return value.length === base.length || "/?#".includes(value[base.length]) ? value : null;
}
