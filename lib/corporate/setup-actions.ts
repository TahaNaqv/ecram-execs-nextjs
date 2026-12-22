"use server";

import { and, eq, gt, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { hashPassword } from "@/lib/auth/password";
import { db, schema } from "@/lib/db";
import { LOCALES, type Locale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { normalizePassword, PASSWORD_MAX, PASSWORD_MIN, passwordStrong } from "@/lib/corporate/validation";
import { hashInviteToken } from "./portal-session";

const formLocale = (formData: FormData): Locale => {
  const value = String(formData.get("locale") ?? "");
  return (LOCALES as readonly string[]).includes(value) ? (value as Locale) : "en";
};

/** Sets the password from an invite link, then sends the user to the localized login page. */
export async function setupCorporatePassword(formData: FormData) {
  const locale = formLocale(formData);
  const token = String(formData.get("token") ?? "");
  const password = normalizePassword(String(formData.get("password") ?? ""));
  const confirm = normalizePassword(String(formData.get("confirm") ?? ""));
  const setup = localizedPath("/corporate-partner/setup-password", locale);
  const fail = `${setup}?token=${encodeURIComponent(token)}&error=1`;
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX || password !== confirm || !passwordStrong(password)) redirect(fail);

  const [user] = await db
    .select()
    .from(schema.corporateUsers)
    .where(and(eq(schema.corporateUsers.inviteToken, hashInviteToken(token)), gt(schema.corporateUsers.inviteTokenExpiresAt, new Date())))
    .limit(1);
  if (!user || !user.active || user.status === "suspended") redirect(`${setup}?error=expired`);

  const passwordHash = await hashPassword(password);
  await db
    .update(schema.corporateUsers)
    .set({ passwordHash, passwordSetAt: new Date(), inviteToken: null, inviteTokenExpiresAt: null, failedLogins: 0, lockedUntil: null, status: "active", active: true })
    .where(eq(schema.corporateUsers.id, user.id));
  if (user.role === "company_admin") {
    await db
      .update(schema.corporateContacts)
      .set({ passwordHash, passwordSetAt: new Date(), verifiedAt: new Date(), failedLogins: 0, lockedUntil: null })
      .where(and(eq(schema.corporateContacts.id, user.corporateAccountId), sql`lower(${schema.corporateContacts.email}) = ${user.email.toLowerCase()}`));
  }
  redirect(localizedPath("/corporate-partner/login", locale));
}
