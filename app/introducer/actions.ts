"use server";

import { and, eq, gt, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db, schema } from "@/lib/db";
import { hashPassword, verifyPassword, DUMMY_HASH } from "@/lib/auth/password";
import { createIntroducerSession, destroyIntroducerSession, hashInviteToken, requireIntroducer } from "@/lib/introducers/session";
import { approveIntroducerInvoice, reportIntroducerDiscrepancy } from "@/lib/introducers/invoices";
import { localizedPath } from "@/lib/i18n/pathnames";
import { introducerLoginPath, localeFromForm } from "@/lib/introducers/login-path";
import { passwordMeetsRules } from "@/lib/validation/partner-fields";
import { withinLimit } from "@/lib/rate-limit";
import { visitor } from "@/lib/request-meta";

const LOGIN_LOCK = { max: 8, minutes: 15 };
const LOGIN_IP_LIMIT = { max: 20, windowMs: 15 * 60 * 1000 };

export async function loginIntroducer(formData: FormData) {
  const email = String(formData.get("portal_email") ?? formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("portal_secret") ?? formData.get("password") ?? "");
  const locale = localeFromForm(formData);
  const { ipHash } = await visitor();
  if (!withinLimit(`introducer-login:${ipHash}`, LOGIN_IP_LIMIT.max, LOGIN_IP_LIMIT.windowMs)) {
    redirect(`${localizedPath("/introducer/login", locale)}?error=1`);
  }
  const [person] = email
    ? await db.select().from(schema.introducers).where(sql`lower(${schema.introducers.email}) = ${email}`).limit(1)
    : [];
  const ok = person?.passwordHash ? await verifyPassword(password, person.passwordHash) : (await verifyPassword(password, DUMMY_HASH), false);
  if (!person || !ok || person.status !== "active" || (person.lockedUntil && person.lockedUntil > new Date())) {
    if (person && person.status === "active" && !(person.lockedUntil && person.lockedUntil > new Date())) {
      await db
        .update(schema.introducers)
        .set({
          failedLogins: sql`case when ${schema.introducers.failedLogins} + 1 >= ${LOGIN_LOCK.max} then 0 else ${schema.introducers.failedLogins} + 1 end`,
          lockedUntil: sql`case when ${schema.introducers.failedLogins} + 1 >= ${LOGIN_LOCK.max} then now() + (${LOGIN_LOCK.minutes} || ' minutes')::interval else ${schema.introducers.lockedUntil} end`,
        })
        .where(eq(schema.introducers.id, person.id));
    }
    redirect(`${localizedPath("/introducer/login", locale)}?error=1`);
  }
  await db.update(schema.introducers).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(schema.introducers.id, person.id));
  await createIntroducerSession(person.id);
  redirect("/introducer");
}

export async function logoutIntroducer() {
  await destroyIntroducerSession();
  redirect(await introducerLoginPath());
}

export async function setupIntroducerPassword(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const locale = localeFromForm(formData);
  if (!passwordMeetsRules(password) || password !== confirm) redirect(`${localizedPath("/introducer/setup-password", locale)}?token=${encodeURIComponent(token)}&error=1`);
  const tokenHash = hashInviteToken(token);
  const [person] = await db
    .select()
    .from(schema.introducers)
    .where(and(eq(schema.introducers.inviteToken, tokenHash), gt(schema.introducers.inviteTokenExpiresAt, new Date())))
    .limit(1);
  if (!person || person.status !== "active") redirect(`${localizedPath("/introducer/setup-password", locale)}?error=expired`);
  const [saved] = await db
    .update(schema.introducers)
    .set({ passwordHash: await hashPassword(password), passwordSetAt: new Date(), inviteToken: null, inviteTokenExpiresAt: null, failedLogins: 0, lockedUntil: null })
    .where(and(eq(schema.introducers.id, person.id), eq(schema.introducers.inviteToken, tokenHash), gt(schema.introducers.inviteTokenExpiresAt, new Date())))
    .returning({ id: schema.introducers.id });
  if (!saved) redirect(`${localizedPath("/introducer/setup-password", locale)}?error=expired`);
  await db.delete(schema.introducerSessions).where(eq(schema.introducerSessions.introducerId, person.id));
  await createIntroducerSession(person.id);
  redirect("/introducer");
}

export async function approveInvoice(formData: FormData) {
  const introducer = await requireIntroducer();
  const id = String(formData.get("id") ?? "");
  const result = await approveIntroducerInvoice(id, introducer.id);
  if ("error" in result) redirect(`/introducer/invoices/${id}?error=1`);
  redirect(`/introducer/invoices/${id}`);
}

export async function reportDiscrepancy(formData: FormData) {
  const introducer = await requireIntroducer();
  const id = String(formData.get("id") ?? "");
  const result = await reportIntroducerDiscrepancy(id, introducer.id, String(formData.get("note") ?? ""));
  if ("error" in result) redirect(`/introducer/invoices/${id}?error=1`);
  redirect(`/introducer/invoices/${id}`);
}
