"use server";

import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { refresh, revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { DUMMY_HASH, hashPassword, verifyPassword } from "@/lib/auth/password";
import { db, schema } from "@/lib/db";
import { sendPasswordChanged } from "@/lib/email";
import { LOCALES, type Locale } from "@/lib/i18n/config";
import { dictionaryFromForm } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { localizedPath } from "@/lib/i18n/pathnames";
import { withinLimit } from "@/lib/rate-limit";
import { visitor } from "@/lib/request-meta";
import { safeNext } from "./portal";
import { contactColumns } from "./columns";
import {
  CHALLENGE_COOKIE,
  FLOW_EPOCH_COOKIE,
  CODE_MINUTES,
  CONSENT_TEXT_VERSION,
  LOGIN_IP_LIMIT,
  LOGIN_LOCK,
  MAX_ATTEMPTS,
  VERIFIED_COOKIE,
  codeMatches,
  signVerified,
  verifiedValid,
} from "./otp";
import { endSession, startSession } from "./session";
import { createCorporatePortalSession, destroyCorporatePortalSession } from "./portal-session";
import { syncCompanyAdmin } from "./users";
import type { CorporateState } from "./state";
import { CONTACT_METHODS, PASSWORD_MAX, SIGNUP_VEHICLE_KEYS, codeSchema, completeSchema, normalizePassword, type CodeField, type CompleteField } from "./validation";

const formLocale = (formData: FormData): Locale => {
  const value = String(formData.get("locale") ?? "");
  return (LOCALES as readonly string[]).includes(value) ? (value as Locale) : "en";
};

/**
 * A finished registration redirects away, and Next keeps the page that was left — including its Server Action result —
 * in the client router cache. The next visit would otherwise replay that result until the browser cache is cleared.
 * Called immediately before redirect(); redirect() throws, so nothing after it runs.
 */
function stampFlowEpoch(jar: Awaited<ReturnType<typeof cookies>>) {
  jar.set(FLOW_EPOCH_COOKIE, String(Date.now()), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24,
  });
}

/**
 * Drops an unfinished sign-up so a refresh or a later visit starts from an empty form.
 * `onlyId` ignores a newer challenge issued after this page was opened (the visitor already asked for a code).
 * A password-reset challenge is left in place.
 */
export async function abandonSignupChallenge(onlyId?: string) {
  const jar = await cookies();
  const id = jar.get(CHALLENGE_COOKIE)?.value;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
  if (onlyId && id !== onlyId) return;

  const [row] = await db
    .select({ purpose: schema.corporateChallenges.purpose })
    .from(schema.corporateChallenges)
    .where(eq(schema.corporateChallenges.id, id))
    .limit(1);
  if (row?.purpose === "reset") return;

  jar.delete(CHALLENGE_COOKIE);
  jar.delete(VERIFIED_COOKIE);
}

function revalidateRegistration() {
  revalidatePath("/[locale]/corporate-partner/signup", "page");
  revalidatePath("/[locale]/corporate-partner/forgot-password", "page");
  revalidatePath("/[locale]/corporate-partner", "page");
  revalidatePath("/[locale]/corporate-partner/account", "layout");
  for (const locale of LOCALES) {
    revalidatePath(localizedPath("/corporate-partner/signup", locale));
    revalidatePath(localizedPath("/corporate-partner/forgot-password", locale));
    revalidatePath(localizedPath("/corporate-partner", locale));
    revalidatePath(localizedPath("/corporate-partner/account", locale));
  }
  refresh();
}

/**
 * The first of the two last steps of sign-up and of a password reset: the emailed code, on its own. A right code is what
 * proves the address. It does not sign anyone in or store anything; it only leaves a signed cookie saying this browser
 * proved this challenge's code, which is what lets the password be chosen next (see completeCode).
 */
export async function verifyCode(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { forms: f, corporatePartner: c } = await dictionaryFromForm(formData);
  const fail = (message: string, fieldErrors: Partial<Record<CodeField, string>> = {}) =>
    ({ status: "error", message, fieldErrors, values: {} }) as const;

  const parsed = codeSchema(c).safeParse({ code: String(formData.get("code") ?? ""), locale: formLocale(formData) });
  if (!parsed.success) return fail(f.checkHighlighted, { code: parsed.error.issues[0]?.message ?? c.codeInvalidFormat });

  const id = (await cookies()).get(CHALLENGE_COOKIE)?.value;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return { status: "locked", message: c.codeExpired };

  try {
    // Count the attempt first and atomically, so parallel guesses can't exceed the limit
    const [challenge] = await db
      .update(schema.corporateChallenges)
      .set({ attempts: sql`${schema.corporateChallenges.attempts} + 1` })
      .where(
        and(
          eq(schema.corporateChallenges.id, id),
          isNull(schema.corporateChallenges.consumedAt),
          gt(schema.corporateChallenges.expiresAt, sql`now()`),
          sql`${schema.corporateChallenges.attempts} < ${MAX_ATTEMPTS}`,
        ),
      )
      .returning();
    if (!challenge) {
      // Either it has expired or been used, or the attempts are spent; tell those two apart for the visitor
      const [row] = await db.select().from(schema.corporateChallenges).where(eq(schema.corporateChallenges.id, id)).limit(1);
      if (row && row.attempts >= MAX_ATTEMPTS) return { status: "locked", message: c.tooManyAttempts };
      return { status: "locked", message: c.codeExpired };
    }

    if (challenge.purpose === "signup") return { status: "locked", message: c.codeExpired };

    if (!codeMatches(challenge.id, parsed.data.code, challenge.codeHmac)) {
      // The last allowed guess was wrong: say so now, rather than "0 attempts left" and a refusal next time
      if (challenge.attempts >= MAX_ATTEMPTS) return { status: "locked", message: c.tooManyAttempts };
      const message = interpolate(c.codeInvalid, { remaining: MAX_ATTEMPTS - challenge.attempts });
      return fail(message, { code: message });
    }

    // Good for as long as the code itself, and no longer than a code's lifetime from now
    const until = Math.min(challenge.expiresAt.getTime(), Date.now() + CODE_MINUTES * 60_000);
    (await cookies()).set(VERIFIED_COOKIE, signVerified(challenge.id, until), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires: new Date(until),
    });
  } catch (err) {
    console.error("[corporate] verify failed", err);
    return fail(c.serverError);
  }
  return { status: "verified" };
}

/**
 * The last step of sign-up and of a password reset: the chosen password. It is only accepted for a challenge whose code
 * this browser has proved (verifyCode), and it is only stored — and the person only signed in — then, together with the
 * challenge being used up. Nothing in the returned state carries a password.
 */
export async function completeCode(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { forms: f, corporatePartner: c } = await dictionaryFromForm(formData);
  const locale = formLocale(formData);
  const fail = (message: string, fieldErrors: Partial<Record<CompleteField, string>> = {}) =>
    ({ status: "error", message, fieldErrors, values: {} }) as const;

  const parsed = completeSchema(c).safeParse({
    password: String(formData.get("password") ?? ""),
    confirmPassword: String(formData.get("confirmPassword") ?? ""),
    locale,
  });
  if (!parsed.success) {
    const fieldErrors: Partial<Record<CompleteField, string>> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path[0] as CompleteField] ??= issue.message;
    return fail(f.checkHighlighted, fieldErrors);
  }
  const { password } = parsed.data;

  const jar = await cookies();
  const id = jar.get(CHALLENGE_COOKIE)?.value;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return { status: "locked", message: c.codeExpired };
  // No proof of the code, or proof for another challenge: back to the start
  if (!verifiedValid(id, jar.get(VERIFIED_COOKIE)?.value)) return { status: "locked", message: c.codeExpired };

  try {
    // Read first, change nothing: whose code this is, and whether a password is about to be replaced.
    // A new sign-up has no partner row yet; the details sit on the challenge until this step.
    const [challengeRow] = await db.select().from(schema.corporateChallenges).where(eq(schema.corporateChallenges.id, id)).limit(1);
    if (!challengeRow) return { status: "locked", message: c.codeExpired };
    if (challengeRow.purpose === "signup") return { status: "locked", message: c.codeExpired };
    const signup = (challengeRow.pendingSignup ?? null) as {
      email?: string;
      name?: string;
      position?: string;
      companyName?: string;
      kvkNumber?: string | null;
      signatory?: string;
      pointOfCall?: string;
      phone?: string;
      billingStreet?: string;
      billingPostcode?: string;
      billingCity?: string;
      billingCountry?: string;
      vatNumber?: string | null;
      invoiceEmail?: string | null;
      locale?: "en" | "nl";
      ipHash?: string;
      userAgent?: string | null;
      preferredVehicle?: string | null;
      preferredContact?: string | null;
      requestedPaymentTermsDays?: number | null;
    } | null;
    // Checked again on the way out of the jsonb: a value the table's checks refuse would undo the whole sign-up
    const choices = {
      preferredVehicle: (SIGNUP_VEHICLE_KEYS as readonly string[]).includes(signup?.preferredVehicle ?? "") ? signup!.preferredVehicle! : null,
      preferredContact: (CONTACT_METHODS as readonly string[]).includes(signup?.preferredContact ?? "") ? signup!.preferredContact! : null,
      requestedPaymentTermsDays: Number(signup?.requestedPaymentTermsDays) === 7 ? 7 : 3,
    };
    const [linkedContact] = challengeRow.contactId
      ? await db
          .select({
            email: schema.corporateContacts.email,
            hadPassword: sql<boolean>`(${schema.corporateContacts.passwordHash} is not null)`,
            suspendedAt: schema.corporateContacts.suspendedAt,
            archivedAt: schema.corporateContacts.archivedAt,
          })
          .from(schema.corporateContacts)
          .where(eq(schema.corporateContacts.id, challengeRow.contactId))
          .limit(1)
      : [];
    if (linkedContact?.suspendedAt || linkedContact?.archivedAt) return { status: "locked", message: c.codeExpired };
    const [resetUser] = challengeRow.corporateUserId
      ? await db
          .select({
            id: schema.corporateUsers.id,
            email: schema.corporateUsers.email,
            name: schema.corporateUsers.name,
            accountId: schema.corporateUsers.corporateAccountId,
            hadPassword: sql<boolean>`(${schema.corporateUsers.passwordHash} is not null)`,
            status: schema.corporateUsers.status,
            active: schema.corporateUsers.active,
            role: schema.corporateUsers.role,
          })
          .from(schema.corporateUsers)
          .where(and(eq(schema.corporateUsers.id, challengeRow.corporateUserId), sql`${schema.corporateUsers.status} <> 'removed'`))
          .limit(1)
      : [];
    if (challengeRow.corporateUserId && (!resetUser || !resetUser.active || resetUser.status === "suspended")) {
      return { status: "locked", message: c.codeExpired };
    }
    const linked = resetUser
      ? { email: resetUser.email, hadPassword: resetUser.hadPassword }
      : linkedContact
        ? { email: linkedContact.email, hadPassword: linkedContact.hadPassword }
        : null;
    const before = linked ?? (signup?.email ? { email: signup.email, hadPassword: false } : null);
    if (!before) return { status: "locked", message: c.codeExpired };
    if (password.toLowerCase() === before.email) return fail(f.checkHighlighted, { password: c.passwordSameAsEmail });
    if (challengeRow.purpose === "reset") {
      const [blocked] = await db
        .select({ status: schema.corporateUsers.status, active: schema.corporateUsers.active, role: schema.corporateUsers.role })
        .from(schema.corporateUsers)
        .where(and(sql`lower(${schema.corporateUsers.email}) = ${before.email.toLowerCase()}`, sql`${schema.corporateUsers.status} <> 'removed'`))
        .limit(1);
      if (blocked && (blocked.status === "suspended" || !blocked.active)) {
        return { status: "locked", message: c.codeExpired };
      }
      if (!blocked && !challengeRow.corporateUserId) {
        // A code issued before the login was removed must not set the company password either.
        const [removed] = await db
          .select({ id: schema.corporateUsers.id })
          .from(schema.corporateUsers)
          .where(and(sql`lower(${schema.corporateUsers.email}) = ${before.email.toLowerCase()}`, sql`${schema.corporateUsers.status} = 'removed'`))
          .limit(1);
        if (removed) return { status: "locked", message: c.codeExpired };
      }
      if (!challengeRow.corporateUserId && blocked && blocked.role !== "company_admin") {
        return { status: "locked", message: c.codeExpired };
      }
    }

    // Still usable: not used up, not expired (the code was right a moment ago, but may not have been used since)
    const [challenge] = await db
      .select()
      .from(schema.corporateChallenges)
      .where(and(eq(schema.corporateChallenges.id, id), isNull(schema.corporateChallenges.consumedAt), gt(schema.corporateChallenges.expiresAt, sql`now()`)))
      .limit(1);
    if (!challenge) return { status: "locked", message: c.codeExpired };

    const passwordHash = await hashPassword(password);

    if (challengeRow.purpose === "reset" && resetUser) {
      const saved = await db.transaction(async (tx) => {
        const [used] = await tx
          .update(schema.corporateChallenges)
          .set({ consumedAt: new Date() })
          .where(and(eq(schema.corporateChallenges.id, id), isNull(schema.corporateChallenges.consumedAt)))
          .returning({ id: schema.corporateChallenges.id });
        if (!used) return false;
        const [user] = await tx
          .update(schema.corporateUsers)
          .set({
            passwordHash,
            passwordSetAt: new Date(),
            failedLogins: 0,
            lockedUntil: null,
            status: "active",
            active: true,
            updatedAt: new Date(),
          })
          .where(and(eq(schema.corporateUsers.id, resetUser.id), sql`${schema.corporateUsers.status} <> 'removed'`))
          .returning({ id: schema.corporateUsers.id });
        return Boolean(user);
      });
      if (!saved) return { status: "locked", message: c.codeExpired };
      await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.userId, resetUser.id));
      await startSession(resetUser.accountId);
      await createCorporatePortalSession(resetUser.id);
      jar.delete(CHALLENGE_COOKIE);
      jar.delete(VERIFIED_COOKIE);
      stampFlowEpoch(jar);
      if (before.hadPassword) after(() => sendPasswordChanged({ email: resetUser.email, name: resetUser.name, locale }));
    } else {

    // Single use, and the password lands together with it: either both happen or neither does
    const contact = await db.transaction(async (tx) => {
      const [used] = await tx
        .update(schema.corporateChallenges)
        .set({ consumedAt: new Date() })
        .where(and(eq(schema.corporateChallenges.id, id), isNull(schema.corporateChallenges.consumedAt)))
        .returning({ contactId: schema.corporateChallenges.contactId });
      if (!used) return null;

      // What was typed on the sign-up form only now takes effect, with the address proven; a reset changes none of it
      const signUp = challenge.purpose === "signup";
      let contactId = used.contactId;
      if (signUp && !contactId && signup?.email && signup.name && signup.position && signup.companyName) {
        const [existing] = await tx
          .select({ id: schema.corporateContacts.id, passwordHash: schema.corporateContacts.passwordHash })
          .from(schema.corporateContacts)
          .where(and(sql`lower(${schema.corporateContacts.email}) = ${signup.email.toLowerCase()}`, isNull(schema.corporateContacts.archivedAt)))
          .limit(1);
        // Admin-created accounts already have a password and wait for email proof; this step verifies them.
        if (existing?.passwordHash && !challenge.contactId) throw new Error("CORPORATE_ALREADY_REGISTERED");
        if (!existing) {
          const { corporateEmailConflict } = await import("./email-uniqueness");
          if (await corporateEmailConflict(signup.email)) throw new Error("CORPORATE_ALREADY_REGISTERED");
        }
        if (existing) {
          contactId = existing.id;
          // A contact the team made earlier: their own choices stay; the request and empty preferences are filled in
          await tx
            .update(schema.corporateContacts)
            .set({
              requestedPaymentTermsDays: choices.requestedPaymentTermsDays,
              preferredVehicle: sql`coalesce(${schema.corporateContacts.preferredVehicle}, ${choices.preferredVehicle})`,
              preferredContact: sql`coalesce(${schema.corporateContacts.preferredContact}, ${choices.preferredContact})`,
            })
            .where(eq(schema.corporateContacts.id, existing.id));
        } else {
          const [created] = await tx
            .insert(schema.corporateContacts)
            .values({
              email: signup.email,
              emailDomain: signup.email.split("@")[1] || "corporate",
              name: signup.name,
              position: signup.position,
              companyName: signup.companyName,
              kvkNumber: signup.kvkNumber ?? null,
              signatory: signup.signatory ?? null,
              pointOfCall: signup.pointOfCall ?? null,
              phone: signup.phone ?? null,
              billingStreet: signup.billingStreet ?? null,
              billingPostcode: signup.billingPostcode ?? null,
              billingCity: signup.billingCity ?? null,
              billingCountry: signup.billingCountry || "NL",
              vatNumber: signup.vatNumber ?? null,
              invoiceEmail: signup.invoiceEmail ?? null,
              billingEmail: signup.invoiceEmail ?? null,
              locale: signup.locale === "nl" ? "nl" : "en",
              ipHash: signup.ipHash ?? null,
              userAgent: signup.userAgent ?? null,
              source: "website",
              paymentTermsDays: 3,
              ...choices,
            })
            .returning({ id: schema.corporateContacts.id });
          contactId = created?.id ?? null;
        }
        if (contactId) await tx.update(schema.corporateChallenges).set({ contactId }).where(eq(schema.corporateChallenges.id, id));
      }
      if (!contactId) return null;
      const [row] = await tx
        .update(schema.corporateContacts)
        .set({
          passwordHash,
          passwordSetAt: new Date(),
          failedLogins: 0,
          lockedUntil: null,
          verifiedAt: sql`coalesce(${schema.corporateContacts.verifiedAt}, now())`,
          lastLoginAt: new Date(),
          lastAccessAt: new Date(),
          updatedAt: new Date(),
          ...(signUp
            ? {
                name: challenge.pendingName ?? sql`${schema.corporateContacts.name}`,
                position: challenge.pendingPosition ?? sql`${schema.corporateContacts.position}`,
                // Consent is given by ticking the box, and only ever recorded for a verified address
                ...(challenge.pendingConsent
                  ? { marketingConsent: true, consentTextVersion: CONSENT_TEXT_VERSION, consentedAt: new Date() }
                  : {}),
              }
            : {}),
        })
        .where(eq(schema.corporateContacts.id, contactId))
        .returning(contactColumns);

      // Verifying the address does not look up or attach any booking. A guest request that used this
      // email stays on its own until the team links it from the admin booking.
      return row;
    });
    if (!contact) return { status: "locked", message: c.codeExpired };

    const { syncCompanyAdmin } = await import("@/lib/corporate/users");
    await syncCompanyAdmin(contact.id);

    // A password change ends every other sign-in of this account, and the browser gets a brand-new session
    await startSession(contact.id, { revokeOthers: true });
    const portalUsers = await db
      .select({ id: schema.corporateUsers.id })
      .from(schema.corporateUsers)
      .where(and(eq(schema.corporateUsers.corporateAccountId, contact.id), sql`lower(${schema.corporateUsers.email}) = ${contact.email.toLowerCase()}`));
    for (const user of portalUsers) {
      await db.delete(schema.corporateUserSessions).where(eq(schema.corporateUserSessions.userId, user.id));
    }
    jar.delete(CHALLENGE_COOKIE);
    jar.delete(VERIFIED_COOKIE);
    stampFlowEpoch(jar);
    // Whoever owns the address is told when a password that existed is replaced
    if (before.hadPassword) after(() => sendPasswordChanged({ email: contact.email, name: contact.name, locale }));
    // The newsletter tick, now on a verified address: onto the newsletter list (lib/marketing/contacts.ts)
    if (challenge.purpose === "signup" && challenge.pendingConsent) {
      after(async () => {
        const { recordOptIn } = await import("@/lib/marketing/contacts");
        await recordOptIn({ email: contact.email, name: contact.name, source: "corporate", sourceRef: contact.companyName ?? null }).catch((err) =>
          console.error("[newsletter] corporate opt-in not recorded", err),
        );
        const { sendNewsletterConfirmation } = await import("@/lib/marketing/brevo");
        await sendNewsletterConfirmation({ email: contact.email, name: contact.name, locale: signup?.locale ?? "en" });
      });
    }
    }
  } catch (err) {
    if (err instanceof Error && err.message === "CORPORATE_ALREADY_REGISTERED") {
      return fail("This email is already registered.", { password: "This email is already registered." });
    }
    console.error("[corporate] complete failed", err);
    return fail(c.serverError);
  }
  // Outside the try: redirect() works by throwing. Drop the registration screens first, so the next account
  // is not offered the challenge and the action result that this one just consumed. A cache miss must not
  // strand someone whose account was already created.
  try {
    revalidateRegistration();
  } catch (err) {
    console.error("[corporate] revalidate failed", err);
  }
  redirect(localizedPath("/corporate-partner/account", locale));
}

/**
 * Signs in an existing corporate user. This never creates an account and never rejects an address for already being registered.
 */
export async function login(_prev: CorporateState, formData: FormData): Promise<CorporateState> {
  const { corporatePartner: c } = await dictionaryFromForm(formData);
  const locale = formLocale(formData);
  const email = String(formData.get("portal_email") ?? formData.get("email") ?? "").trim().toLowerCase();
  const password = normalizePassword(String(formData.get("portal_secret") ?? formData.get("password") ?? ""));
  const values = { email };
  const refuse = (message: string) => ({ status: "error", message, fieldErrors: {}, values }) as const;

  if (String(formData.get("company_website") ?? "") !== "") return refuse(c.loginFailed);
  if (!email || !password || email.length > 200 || password.length > PASSWORD_MAX) return refuse(c.loginFailed);

  try {
    const { ipHash } = await visitor();
    const isDev = process.env.NODE_ENV !== "production";
    if (!isDev && !withinLimit(`cp-login:${ipHash}`, LOGIN_IP_LIMIT.max, LOGIN_IP_LIMIT.windowMs)) return refuse(c.rateLimited);

    const users = schema.corporateUsers;
    const candidates = await db
      .select({
        id: users.id,
        accountId: users.corporateAccountId,
        passwordHash: users.passwordHash,
        active: users.active,
        status: users.status,
        failedLogins: users.failedLogins,
        locked: sql<boolean>`coalesce(${users.lockedUntil} > now(), false)`,
        archivedAt: schema.corporateContacts.archivedAt,
        suspendedAt: schema.corporateContacts.suspendedAt,
        contactLocked: sql<boolean>`coalesce(${schema.corporateContacts.lockedUntil} > now(), false)`,
      })
      .from(users)
      .innerJoin(schema.corporateContacts, eq(schema.corporateContacts.id, users.corporateAccountId))
      .where(and(sql`lower(${users.email}) = ${email}`, sql`${users.status} <> 'removed'`));

    // One live corporate login per email. Removed users are ignored so a reused address cannot sign in twice.
    const portalUser = candidates.length === 1 ? candidates[0] : undefined;
    if (candidates.length > 1) {
      await verifyPassword(password, DUMMY_HASH);
      return refuse(c.loginFailed);
    }

    if (portalUser) {
      const passwordOk = await verifyPassword(password, portalUser.passwordHash ?? DUMMY_HASH);
      if (!passwordOk) {
        await db
          .update(users)
          .set({
            failedLogins: sql`${users.failedLogins} + 1`,
            lockedUntil: sql`case when ${users.failedLogins} + 1 >= ${LOGIN_LOCK.max} then now() + (${LOGIN_LOCK.minutes} || ' minutes')::interval else ${users.lockedUntil} end`,
          })
          .where(eq(users.id, portalUser.id));
        await db
          .update(users)
          .set({ failedLogins: 0 })
          .where(and(eq(users.id, portalUser.id), sql`${users.lockedUntil} > now()`, sql`${users.failedLogins} >= ${LOGIN_LOCK.max}`));
        return refuse(c.loginFailed);
      }
      if (!portalUser.active || portalUser.status === "suspended" || portalUser.status === "removed" || portalUser.archivedAt || portalUser.suspendedAt) {
        return refuse(c.loginSuspended);
      }
      if (portalUser.status === "invited" || !portalUser.passwordHash) {
        return refuse(c.loginSetupIncomplete);
      }
      if (portalUser.locked || portalUser.contactLocked) {
        return refuse(c.loginFailed);
      }
      await db.update(users).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, portalUser.id));
      await startSession(portalUser.accountId);
      await createCorporatePortalSession(portalUser.id);
    } else {
      // Legacy company logins that predate corporate_users still live on the account contact.
      const t = schema.corporateContacts;
      const [contact] = await db
        .select({
          id: t.id,
          passwordHash: t.passwordHash,
          locked: sql<boolean>`coalesce(${t.lockedUntil} > now(), false)`,
          archivedAt: t.archivedAt,
          suspendedAt: t.suspendedAt,
          failedLogins: t.failedLogins,
        })
        .from(t)
        .where(and(sql`lower(${t.email}) = ${email}`, isNull(t.archivedAt)))
        .limit(1);
      if (!contact) {
        await verifyPassword(password, DUMMY_HASH);
        return refuse(c.loginFailed);
      }
      const passwordOk = await verifyPassword(password, contact.passwordHash ?? DUMMY_HASH);
      if (!passwordOk) {
        if (!contact.locked) {
          await db
            .update(t)
            .set({
              failedLogins: sql`${t.failedLogins} + 1`,
              lockedUntil: sql`case when ${t.failedLogins} + 1 >= ${LOGIN_LOCK.max} then now() + (${LOGIN_LOCK.minutes} || ' minutes')::interval else ${t.lockedUntil} end`,
            })
            .where(eq(t.id, contact.id));
          await db
            .update(t)
            .set({ failedLogins: 0 })
            .where(and(eq(t.id, contact.id), sql`${t.lockedUntil} > now()`, sql`${t.failedLogins} >= ${LOGIN_LOCK.max}`));
        }
        return refuse(c.loginFailed);
      }
      if (contact.archivedAt || contact.suspendedAt) {
        return refuse(c.loginSuspended);
      }
      if (!contact.passwordHash) {
        return refuse(c.loginSetupIncomplete);
      }
      if (contact.locked) {
        return refuse(c.loginFailed);
      }
      await db.update(t).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date(), lastAccessAt: new Date() }).where(eq(t.id, contact.id));
      await startSession(contact.id);
      await syncCompanyAdmin(contact.id);
      const [adminUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.corporateAccountId, contact.id), sql`lower(${users.email}) = ${email}`))
        .limit(1);
      if (adminUser) await createCorporatePortalSession(adminUser.id);
    }
  } catch (err) {
    console.error("[corporate] login failed", err);
    return refuse(c.serverError);
  }
  redirect(safeNext(String(formData.get("next") ?? ""), locale) ?? localizedPath("/corporate-partner/account", locale));
}

/** Signs this browser out and returns to the Corporate Partner start page. */
export async function logout(formData: FormData) {
  const locale = formLocale(formData);
  await endSession();
  await destroyCorporatePortalSession();
  const jar = await cookies();
  jar.delete(CHALLENGE_COOKIE);
  jar.delete(VERIFIED_COOKIE);
  stampFlowEpoch(jar);
  try {
    revalidateRegistration();
  } catch (err) {
    console.error("[corporate] revalidate failed", err);
  }
  redirect(localizedPath("/corporate-partner/login", locale));
}
