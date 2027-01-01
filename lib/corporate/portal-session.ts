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
import { rethrowControlFlow } from "@/lib/errors/report";
import { corporateInvoiceTerms, creditTerms } from "@/lib/payments/schedule";
import { getCorporateContact } from "./access";
import { ACCESS_COOKIE, hashToken } from "./otp";

export type CorporatePaymentTerms = 3 | 7;

/** The window shown for a company that has one: 3 or 7 days. Anything else reads as 3 (use corporateMonthlyTerms to tell "none"). */
export function corporatePaymentTerms(value: unknown): CorporatePaymentTerms {
  return corporateInvoiceTerms(typeof value === "number" || typeof value === "string" ? value : null);
}

/**
 * The company's payment window, or null when it has none: the team withdrew its terms, and it pays at booking in full
 * (the client, 30 Dec 2026). Only a stored null means that; any other stray value reads as 3 days.
 */
export function corporateMonthlyTerms(value: unknown): CorporatePaymentTerms | null {
  if (value == null) return null;
  return corporatePaymentTerms(value);
}

const window37 = (value: unknown) => {
  const days = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return days === 3 || days === 7;
};

/**
 * Whether a company's booking is invoiced on a payment window (and so shown on the monthly statement) instead of paid at
 * booking. A booking made on a window keeps it. One without a window follows the account, unless it was made to be paid
 * at booking (it has a payment plan): that one stays paid online, also when the account gets its terms back.
 * Retail bookings follow the booking's own window.
 */
export function corporateBookingOnMonthlyInvoice(bookingTerms: unknown, accountTerms: unknown, corporate: boolean, paymentPlan?: unknown) {
  if (!corporate) return creditTerms(bookingTerms as number | string | null | undefined);
  if (window37(bookingTerms)) return true;
  if (paymentPlan) return false;
  return window37(accountTerms);
}

/** True when this booking is invoiced on a payment window rather than paid by a card checkout of its own. */
export async function corporateBookingSettlesMonthly(
  booking: { corporateContactId: string | null; invoiceTermsDays: number | null; paymentPlan?: string | null } | null | undefined,
) {
  if (!booking) return false;
  if (!booking.corporateContactId) return creditTerms(booking.invoiceTermsDays);
  if (window37(booking.invoiceTermsDays)) return true;
  if (booking.paymentPlan) return false;
  const [contact] = await db
    .select({ paymentTermsDays: schema.corporateContacts.paymentTermsDays })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, booking.corporateContactId))
    .limit(1);
  return corporateBookingOnMonthlyInvoice(booking.invoiceTermsDays, contact?.paymentTermsDays, true, booking.paymentPlan);
}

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
  paymentTermsDays: CorporatePaymentTerms | null;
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

/** Opaque id for the current corporate sign-in. A new login gets a new id, so an old booking draft cannot be reused. */
export async function getCorporateBookingSessionKey(): Promise<string | null> {
  const store = await cookies();
  const portal = store.get(CORPORATE_PORTAL_COOKIE)?.value;
  if (portal) return hashInviteToken(portal);
  const access = store.get(ACCESS_COOKIE)?.value;
  if (access) return hashToken(access);
  return null;
}

export async function destroyCorporatePortalSession() {
  const store = await cookies();
  const token = store.get(CORPORATE_PORTAL_COOKIE)?.value;
  if (token) await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.id, hashInviteToken(token)));
  store.delete(CORPORATE_PORTAL_COOKIE);
}

export const getCorporatePortalUser = cache(async (): Promise<CorporatePortalUser | null> => {
  try {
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
        suspendedAt: schema.corporateContacts.suspendedAt,
        contactLockedUntil: schema.corporateContacts.lockedUntil,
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
    if (!row || !row.active || row.status !== "active" || row.archivedAt || row.suspendedAt) return null;
    const terms = corporateMonthlyTerms(row.paymentTermsDays);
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
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] portal session lookup failed", err);
    return null;
  }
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

/** True when a portal cookie is present but the user is suspended, inactive, or the company is closed. */
export async function corporatePortalSessionRejected(): Promise<boolean> {
  try {
    const token = (await cookies()).get(CORPORATE_PORTAL_COOKIE)?.value;
    if (!token) return false;
    return (await getCorporatePortalUser()) === null;
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] portal session check failed", err);
    return false;
  }
}

/** Removed logins count too: once a company has had portal users, the old company cookie no longer signs anyone in. */
async function accountHasPortalUsers(accountId: string) {
  const [row] = await db.select({ id: schema.corporateUsers.id }).from(schema.corporateUsers).where(eq(schema.corporateUsers.corporateAccountId, accountId)).limit(1);
  return Boolean(row);
}

/** Company admin when this browser signed in as that user. A company cookie alone is not enough once portal users exist. */
export async function corporatePortalRole(): Promise<"company_admin" | "authorised_booker" | null> {
  const account = await corporatePortalAccount();
  return account?.role ?? null;
}

/** Account id, role, and user id from the signed-in portal user. The company cookie is used only for a legacy account with no portal users. */
export async function corporatePortalAccount(): Promise<{ accountId: string; role: "company_admin" | "authorised_booker"; userId: string | null } | null> {
  const user = await getCorporatePortalUser();
  if (user) return { accountId: user.corporateAccountId, role: user.role, userId: user.id };
  if (await corporatePortalSessionRejected()) return null;
  const contact = await getCorporateContact();
  if (!contact || (await accountHasPortalUsers(contact.id))) return null;
  return { accountId: contact.id, role: "company_admin", userId: null };
}

export type CorporateApiAccount = {
  accountId: string;
  role: "company_admin" | "authorised_booker";
  companyName: string | null;
  paymentTermsDays: CorporatePaymentTerms | null;
};

/** Portal API identity. Suspended users and closed companies answer 403; a missing session answers 401. */
export async function corporateApiAccount(): Promise<{ account: CorporateApiAccount } | { status: 401 | 403 }> {
  if (await corporatePortalSessionRejected()) return { status: 403 };
  const account = await corporatePortalAccount();
  if (!account) return { status: 401 };
  const user = await getCorporatePortalUser();
  if (user) {
    return { account: { accountId: user.corporateAccountId, role: user.role, companyName: user.companyName, paymentTermsDays: user.paymentTermsDays } };
  }
  const contact = await getCorporateContact();
  if (!contact || contact.id !== account.accountId) return { status: 401 };
  const terms = corporateMonthlyTerms(contact.paymentTermsDays);
  return { account: { accountId: contact.id, role: account.role, companyName: contact.companyName, paymentTermsDays: terms } };
}

export async function requireCompanyAdmin(): Promise<{ id: string; companyName: string | null; paymentTermsDays: CorporatePaymentTerms | null }> {
  const role = await corporatePortalRole();
  if (!role) redirect(await loginPath());
  if (role !== "company_admin") forbidden();
  const user = await getCorporatePortalUser();
  if (user) return { id: user.corporateAccountId, companyName: user.companyName, paymentTermsDays: user.paymentTermsDays };
  const contact = await getCorporateContact();
  if (!contact) redirect(await loginPath());
  const terms = corporateMonthlyTerms(contact.paymentTermsDays);
  return { id: contact.id, companyName: contact.companyName, paymentTermsDays: terms };
}
