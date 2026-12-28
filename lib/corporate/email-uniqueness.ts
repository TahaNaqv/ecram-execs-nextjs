import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Main corporate accounts live in corporate_contacts. There is no separate corporate_accounts table. */
export const CORPORATE_MANAGER_EMAIL_TAKEN = "This email is already registered as a Corporate Account manager.";
export const CORPORATE_AUTHORISED_EMAIL_TAKEN = "This email is already registered as an Authorised User on a corporate account.";

export type CorporateEmailExclude = {
  corporateAccountId?: string;
  corporateUserId?: string;
  corporateContactId?: string;
};

export class CorporateEmailTakenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorporateEmailTakenError";
  }
}

export function normalizeCorporateEmail(email: string) {
  return email.trim().toLowerCase();
}

function excludedAccountId(exclude?: CorporateEmailExclude) {
  return exclude?.corporateAccountId || exclude?.corporateContactId || null;
}

async function mirroredManagerEmail(accountId: string) {
  const [contact] = await db
    .select({ email: schema.corporateContacts.email })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  return contact ? normalizeCorporateEmail(contact.email) : null;
}

/**
 * Corporate login emails are unique across main accounts and authorised users.
 * Introducer emails are a separate portal and are never consulted here.
 * Archived accounts and removed users do not occupy an email.
 */
export async function corporateEmailConflict(email: string, exclude?: CorporateEmailExclude): Promise<string | null> {
  const needle = normalizeCorporateEmail(email);
  if (!needle) return null;
  const accountId = excludedAccountId(exclude);

  const [contact] = await db
    .select({ id: schema.corporateContacts.id })
    .from(schema.corporateContacts)
    .where(
      and(
        sql`lower(${schema.corporateContacts.email}) = ${needle}`,
        isNull(schema.corporateContacts.archivedAt),
        accountId ? ne(schema.corporateContacts.id, accountId) : undefined,
      ),
    )
    .limit(1);
  if (contact) return CORPORATE_MANAGER_EMAIL_TAKEN;

  const managerEmail = accountId ? await mirroredManagerEmail(accountId) : null;
  const users = await db
    .select({
      id: schema.corporateUsers.id,
      accountId: schema.corporateUsers.corporateAccountId,
      role: schema.corporateUsers.role,
      email: schema.corporateUsers.email,
    })
    .from(schema.corporateUsers)
    .where(and(sql`lower(${schema.corporateUsers.email}) = ${needle}`, sql`${schema.corporateUsers.status} <> 'removed'`));

  for (const user of users) {
    if (exclude?.corporateUserId && user.id === exclude.corporateUserId) continue;
    const mirroredManager =
      Boolean(accountId) &&
      user.accountId === accountId &&
      user.role === "company_admin" &&
      managerEmail === needle;
    if (mirroredManager) continue;
    return user.role === "company_admin" ? CORPORATE_MANAGER_EMAIL_TAKEN : CORPORATE_AUTHORISED_EMAIL_TAKEN;
  }
  return null;
}

/** Throws when this email already belongs to another live corporate account or authorised user. */
export async function assertCorporateEmailAvailable(email: string, exclude?: CorporateEmailExclude) {
  const conflict = await corporateEmailConflict(email, exclude);
  if (conflict) throw new CorporateEmailTakenError(conflict);
  return normalizeCorporateEmail(email);
}

export const CORPORATE_BILLING_EMAIL_TAKEN = "This billing email is already used by another corporate account or authorised user.";

/**
 * Billing emails are unique across live corporate accounts and their authorised users.
 * The current account may keep its own login or user emails. Introducer emails are never consulted.
 */
export async function corporateBillingEmailConflict(email: string, accountId: string): Promise<string | null> {
  const needle = normalizeCorporateEmail(email);
  if (!needle) return null;
  const [contact] = await db
    .select({ id: schema.corporateContacts.id })
    .from(schema.corporateContacts)
    .where(
      and(
        isNull(schema.corporateContacts.archivedAt),
        ne(schema.corporateContacts.id, accountId),
        sql`(
          lower(${schema.corporateContacts.email}) = ${needle}
          or lower(coalesce(${schema.corporateContacts.billingEmail}, '')) = ${needle}
          or lower(coalesce(${schema.corporateContacts.invoiceEmail}, '')) = ${needle}
        )`,
      ),
    )
    .limit(1);
  if (contact) return CORPORATE_BILLING_EMAIL_TAKEN;

  const [user] = await db
    .select({ id: schema.corporateUsers.id })
    .from(schema.corporateUsers)
    .where(
      and(
        sql`lower(${schema.corporateUsers.email}) = ${needle}`,
        sql`${schema.corporateUsers.status} <> 'removed'`,
        ne(schema.corporateUsers.corporateAccountId, accountId),
      ),
    )
    .limit(1);
  return user ? CORPORATE_BILLING_EMAIL_TAKEN : null;
}
