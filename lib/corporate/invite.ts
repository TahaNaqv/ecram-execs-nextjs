import "server-only";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { sendCorporateInvite } from "@/lib/email";
import { spokenLocale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { INVITE_HOURS, INVITE_RESEND_MS } from "@/lib/validation/partner-fields";
import { hashInviteToken } from "./portal-session";

/** Emails a one-time password setup link. The raw token is never stored. */
export async function sendCorporateSetupLink(userId: string): Promise<{ ok: true } | { error: string }> {
  const [user] = await db
    .select({
      id: schema.corporateUsers.id,
      name: schema.corporateUsers.name,
      email: schema.corporateUsers.email,
      active: schema.corporateUsers.active,
      status: schema.corporateUsers.status,
      inviteSentAt: schema.corporateUsers.inviteSentAt,
      companyName: schema.corporateContacts.companyName,
      locale: schema.corporateContacts.locale,
      suspendedAt: schema.corporateContacts.suspendedAt,
      archivedAt: schema.corporateContacts.archivedAt,
    })
    .from(schema.corporateUsers)
    .innerJoin(schema.corporateContacts, eq(schema.corporateContacts.id, schema.corporateUsers.corporateAccountId))
    .where(eq(schema.corporateUsers.id, userId))
    .limit(1);
  if (!user?.email) return { error: "Add an email address before sending the setup link." };
  if (!user.active || user.status === "suspended" || user.status === "removed" || user.suspendedAt || user.archivedAt) return { error: "This authorised user is suspended." };
  if (user.inviteSentAt && Date.now() - user.inviteSentAt.getTime() < INVITE_RESEND_MS) {
    return { error: "Wait five minutes before sending another setup link." };
  }
  const token = randomBytes(32).toString("base64url");
  await db
    .update(schema.corporateUsers)
    .set({
      inviteToken: hashInviteToken(token),
      inviteTokenExpiresAt: new Date(Date.now() + INVITE_HOURS * 60 * 60 * 1000),
      inviteSentAt: new Date(),
      status: user.status === "active" ? "active" : "invited",
    })
    .where(eq(schema.corporateUsers.id, user.id));
  const site = (process.env.SITE_URL ?? "").replace(/\/$/, "");
  const sent = await sendCorporateInvite({
    to: user.email,
    name: user.name,
    companyName: user.companyName,
    link: `${site}${localizedPath("/corporate-partner/setup-password", spokenLocale(user.locale))}?token=${encodeURIComponent(token)}`,
  });
  if (!sent) return { error: "The setup email could not be sent." };
  return { ok: true };
}
