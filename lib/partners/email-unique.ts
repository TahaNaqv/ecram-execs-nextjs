import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** True when the email is already used by an admin, introducer, or corporate portal user. */
export async function emailTaken(email: string, except?: { introducerId?: string; corporateUserId?: string }) {
  const needle = email.trim().toLowerCase();
  const [admin] = await db.select({ id: schema.adminUsers.id }).from(schema.adminUsers).where(sql`lower(${schema.adminUsers.email}) = ${needle}`).limit(1);
  if (admin) return true;
  const [introducer] = await db
    .select({ id: schema.introducers.id })
    .from(schema.introducers)
    .where(except?.introducerId ? and(sql`lower(${schema.introducers.email}) = ${needle}`, ne(schema.introducers.id, except.introducerId)) : sql`lower(${schema.introducers.email}) = ${needle}`)
    .limit(1);
  if (introducer) return true;
  const [user] = await db
    .select({ id: schema.corporateUsers.id })
    .from(schema.corporateUsers)
    .where(except?.corporateUserId ? and(sql`lower(${schema.corporateUsers.email}) = ${needle}`, ne(schema.corporateUsers.id, except.corporateUserId)) : sql`lower(${schema.corporateUsers.email}) = ${needle}`)
    .limit(1);
  return Boolean(user);
}

/** True when this corporate account already has a portal user with the same lowercased email. */
export async function corporateUserOnAccount(accountId: string, email: string, exceptUserId?: string) {
  const needle = email.trim().toLowerCase();
  const sameAccount = and(
    eq(schema.corporateUsers.corporateAccountId, accountId),
    sql`lower(${schema.corporateUsers.email}) = ${needle}`,
    exceptUserId ? ne(schema.corporateUsers.id, exceptUserId) : undefined,
  );
  const [user] = await db.select({ id: schema.corporateUsers.id }).from(schema.corporateUsers).where(sameAccount).limit(1);
  return Boolean(user);
}
