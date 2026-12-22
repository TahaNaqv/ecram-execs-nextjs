import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, schema } from "@/lib/db";
import type { CorporateUserRole, CorporateUserStatus } from "@/lib/db/schema";
import { forbidden } from "next/navigation";
import { currentLocale } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { getCorporateContact } from "./access";

export const CORPORATE_PORTAL_COOKIE = "ee_corporate_session";
const SESSION_DAYS = 7;
export const hashInviteToken = (token: string) => createHash("sha256").update(token).digest("hex");

export type CorporatePortalUser = {
  id: string;
  corporateAccountId: string;
  name: string;
  email: string;
  phone: string | null;
  position: string | null;
  role: CorporateUserRole;
  status: CorporateUserStatus;
  companyName: string | null;
  kvkNumber: string | null;
  vatNumber: string | null;
  billingEmail: string | null;
  paymentTermsDays: 3 | 7 | null;
  billingStreet: string | null;
  billingPostcode: string | null;
  billingCity: string | null;
  billingCountry: string;
};

export async function createCorporatePortalSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(schema.corporateUserSessions).values({ id: hashInviteToken(token), userId, expiresAt });
  await db.delete(schema.corporateUserSessions).where(lt(schema.corporateUserSessions.expiresAt, new Date()));
  (await cookies()).set(CORPORATE_PORTAL_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroyCorporatePortalSession() {
  const store = await cookies();
  const token = store.get(CORPORATE_PORTAL_COOKIE)?.value;
  if (token) await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.id, hashInviteToken(token)));
  store.delete(CORPORATE_PORTAL_COOKIE);
}

export const getCorporatePortalUser = cache(async (): Promise<CorporatePortalUser | null> => {
  const token = (await cookies()).get(CORPORATE_PORTAL_COOKIE)?.value;
  if (!token) return null;
  const [row] = await db
    .select({
      id: schema.corporateUsers.id,
      corporateAccountId: schema.corporateUsers.corporateAccountId,
      name: schema.corporateUsers.name,
      email: schema.corporateUsers.email,
      phone: schema.corporateUsers.phone,
      position: schema.corporateUsers.position,
      role: schema.corporateUsers.role,
      status: schema.corporateUsers.status,
      active: schema.corporateUsers.active,
      lockedUntil: schema.corporateUsers.lockedUntil,
      archivedAt: schema.corporateContacts.archivedAt,
      companyName: schema.corporateContacts.companyName,
      kvkNumber: schema.corporateContacts.kvkNumber,
      vatNumber: schema.corporateContacts.vatNumber,
      billingEmail: schema.corporateContacts.billingEmail,
      invoiceEmail: schema.corporateContacts.invoiceEmail,
      paymentTermsDays: schema.corporateContacts.paymentTermsDays,
      billingStreet: schema.corporateContacts.billingStreet,
      billingPostcode: schema.corporateContacts.billingPostcode,
      billingCity: schema.corporateContacts.billingCity,
      billingCountry: schema.corporateContacts.billingCountry,
    })
    .from(schema.corporateUserSessions)
    .innerJoin(schema.corporateUsers, eq(schema.corporateUsers.id, schema.corporateUserSessions.userId))
    .innerJoin(schema.corporateContacts, eq(schema.corporateContacts.id, schema.corporateUsers.corporateAccountId))
    .where(and(eq(schema.corporateUserSessions.id, hashInviteToken(token)), gt(schema.corporateUserSessions.expiresAt, sql`now()`)))
    .limit(1);
  if (!row || !row.active || row.status === "suspended" || row.archivedAt || (row.lockedUntil && row.lockedUntil > new Date())) return null;
  const terms = row.paymentTermsDays === 3 || row.paymentTermsDays === 7 ? row.paymentTermsDays : null;
  return {
    id: row.id,
    corporateAccountId: row.corporateAccountId,
    name: row.name,
    email: row.email,
    phone: row.phone,
    position: row.position,
    role: row.role,
    status: row.status,
    companyName: row.companyName,
    kvkNumber: row.kvkNumber,
    vatNumber: row.vatNumber,
    billingEmail: row.billingEmail || row.invoiceEmail,
    paymentTermsDays: terms,
    billingStreet: row.billingStreet,
    billingPostcode: row.billingPostcode,
    billingCity: row.billingCity,
    billingCountry: row.billingCountry || "NL",
  };
});

async function loginPath() {
  const locale = await currentLocale();
  return localizedPath("/corporate-partner/login", locale);
}

export async function requireCorporatePortalUser(): Promise<CorporatePortalUser> {
  const user = await getCorporatePortalUser();
  if (!user) redirect(await loginPath());
  return user;
}

/** Company admin when this browser signed in as that user, or as the account holder with no separate user session. */
export async function corporatePortalRole(): Promise<"company_admin" | "authorised_booker" | null> {
  const user = await getCorporatePortalUser();
  if (user) return user.role;
  const contact = await getCorporateContact();
  return contact ? "company_admin" : null;
}

export async function requireCompanyAdmin(): Promise<{ id: string; companyName: string | null; paymentTermsDays: 3 | 7 | null }> {
  const role = await corporatePortalRole();
  if (!role) redirect(await loginPath());
  if (role !== "company_admin") forbidden();
  const user = await getCorporatePortalUser();
  if (user) return { id: user.corporateAccountId, companyName: user.companyName, paymentTermsDays: user.paymentTermsDays };
  const contact = await getCorporateContact();
  if (!contact) redirect(await loginPath());
  const terms = contact.paymentTermsDays === 3 || contact.paymentTermsDays === 7 ? contact.paymentTermsDays : null;
  return { id: contact.id, companyName: contact.companyName, paymentTermsDays: terms };
}
