import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Keeps the company admin portal user in step with the account login used by the existing partner pages. */
export async function syncCompanyAdmin(contactId: string) {
  const [contact] = await db
    .select({
      id: schema.corporateContacts.id,
      name: schema.corporateContacts.name,
      email: schema.corporateContacts.email,
      phone: schema.corporateContacts.phone,
      position: schema.corporateContacts.position,
      passwordHash: schema.corporateContacts.passwordHash,
      passwordSetAt: schema.corporateContacts.passwordSetAt,
    })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, contactId))
    .limit(1);
  if (!contact) return;
  const [existing] = await db
    .select({
      id: schema.corporateUsers.id,
      status: schema.corporateUsers.status,
      active: schema.corporateUsers.active,
      role: schema.corporateUsers.role,
    })
    .from(schema.corporateUsers)
    .where(and(eq(schema.corporateUsers.corporateAccountId, contact.id), sql`lower(${schema.corporateUsers.email}) = ${contact.email.toLowerCase()}`))
    .limit(1);
  if (existing) {
    if (existing.status === "suspended" || existing.status === "removed" || !existing.active) return;
    await db
      .update(schema.corporateUsers)
      .set({
        name: contact.name,
        phone: contact.phone,
        position: contact.position,
        passwordHash: contact.passwordHash,
        passwordSetAt: contact.passwordSetAt,
      })
      .where(eq(schema.corporateUsers.id, existing.id));
    return;
  }
  const { corporateEmailConflict } = await import("./email-uniqueness");
  if (await corporateEmailConflict(contact.email, { corporateAccountId: contact.id, corporateContactId: contact.id })) return;
  await db.insert(schema.corporateUsers).values({
    corporateAccountId: contact.id,
    name: contact.name,
    email: contact.email.toLowerCase(),
    phone: contact.phone,
    position: contact.position,
    role: "company_admin",
    passwordHash: contact.passwordHash,
    passwordSetAt: contact.passwordSetAt,
    status: contact.passwordHash ? "active" : "invited",
  });
}
