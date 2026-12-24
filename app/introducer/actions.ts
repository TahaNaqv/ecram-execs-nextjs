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

const LOGIN_LOCK = { max: 8, minutes: 15 };

export async function loginIntroducer(formData: FormData) {
  const email = String(formData.get("portal_email") ?? formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("portal_secret") ?? formData.get("password") ?? "");
  const [person] = email
    ? await db.select().from(schema.introducers).where(sql`lower(${schema.introducers.email}) = ${email}`).limit(1)
    : [];
  const ok = person?.passwordHash ? await verifyPassword(password, person.passwordHash) : (await verifyPassword(password, DUMMY_HASH), false);
  if (!person || !ok || person.status !== "active" || (person.lockedUntil && person.lockedUntil > new Date())) {
    if (person && person.status === "active" && !(person.lockedUntil && person.lockedUntil > new Date())) {
      const locked = person.failedLogins + 1 >= LOGIN_LOCK.max;
      await db
        .update(schema.introducers)
        .set({
          failedLogins: locked ? 0 : person.failedLogins + 1,
          lockedUntil: locked ? new Date(Date.now() + LOGIN_LOCK.minutes * 60 * 1000) : person.lockedUntil,
        })
        .where(eq(schema.introducers.id, person.id));
    }
    redirect(`${localizedPath("/introducer/login", localeFromForm(formData))}?error=1`);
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
  const [person] = await db
    .select()
    .from(schema.introducers)
    .where(and(eq(schema.introducers.inviteToken, hashInviteToken(token)), gt(schema.introducers.inviteTokenExpiresAt, new Date())))
    .limit(1);
  if (!person || person.status !== "active") redirect(`${localizedPath("/introducer/setup-password", locale)}?error=expired`);
  await db
    .update(schema.introducers)
    .set({ passwordHash: await hashPassword(password), passwordSetAt: new Date(), inviteToken: null, inviteTokenExpiresAt: null, failedLogins: 0, lockedUntil: null })
    .where(eq(schema.introducers.id, person.id));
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
