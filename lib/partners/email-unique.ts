import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** True when another introducer already uses this lowercased email. Corporate and admin logins are separate. */
export async function introducerEmailTaken(email: string, exceptIntroducerId?: string) {
  const needle = email.trim().toLowerCase();
  const [introducer] = await db
    .select({ id: schema.introducers.id })
    .from(schema.introducers)
    .where(
      exceptIntroducerId
        ? and(sql`lower(${schema.introducers.email}) = ${needle}`, ne(schema.introducers.id, exceptIntroducerId))
        : sql`lower(${schema.introducers.email}) = ${needle}`,
    )
    .limit(1);
  return Boolean(introducer);
}

/** True when a live corporate account already uses this lowercased contact email. */
export async function corporateContactEmailTaken(email: string, exceptContactId?: string) {
  const needle = email.trim().toLowerCase();
  const [contact] = await db
    .select({ id: schema.corporateContacts.id })
    .from(schema.corporateContacts)
    .where(
      and(
        sql`lower(${schema.corporateContacts.email}) = ${needle}`,
        isNull(schema.corporateContacts.archivedAt),
        exceptContactId ? ne(schema.corporateContacts.id, exceptContactId) : undefined,
      ),
    )
    .limit(1);
  return Boolean(contact);
}

/** The portal user on this corporate account with the same lowercased email, including a removed row. */
export async function corporateUserOnAccount(accountId: string, email: string, exceptUserId?: string) {
  const needle = email.trim().toLowerCase();
  const sameAccount = and(
    eq(schema.corporateUsers.corporateAccountId, accountId),
    sql`lower(${schema.corporateUsers.email}) = ${needle}`,
    exceptUserId ? ne(schema.corporateUsers.id, exceptUserId) : undefined,
  );
  const [user] = await db
    .select({
      id: schema.corporateUsers.id,
      status: schema.corporateUsers.status,
      active: schema.corporateUsers.active,
      role: schema.corporateUsers.role,
    })
    .from(schema.corporateUsers)
    .where(sameAccount)
    .limit(1);
  return user ?? null;
}

/** Active and invited members block a second login on the same corporate account. */
export function corporateUserBlocksAdd(user: { status: string; active: boolean } | null) {
  return Boolean(user && user.active && (user.status === "active" || user.status === "invited"));
}
