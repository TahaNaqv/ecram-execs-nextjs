import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { ACTIVATION_LINK_MINUTES, CHALLENGE_COOKIE, MAX_ATTEMPTS, VERIFIED_COOKIE, codeMatches, signVerified } from "@/lib/corporate/otp";
import { cookieOptions } from "@/lib/corporate/session";
import { localizedPath } from "@/lib/i18n/pathnames";
import type { Locale } from "@/lib/i18n/config";

/**
 * Opens the partner activation email link: proves the emailed code against the challenge row,
 * with the same attempt/expiry rules as verifyCode, then sends the visitor to set their password.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ locale: string }> }) {
  const { locale: raw } = await params;
  const locale: Locale = raw === "nl" ? "nl" : "en";
  const id = req.nextUrl.searchParams.get("c")?.trim() ?? "";
  const code = req.nextUrl.searchParams.get("code")?.trim() ?? "";
  const login = localizedPath("/corporate-partner/login", locale);
  const fail = () => NextResponse.redirect(new URL(login, req.url));

  // Require a real challenge id — never accept a bare 6-digit code without one.
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9]{6}$/.test(code)) {
    return fail();
  }

  // Count the attempt first and atomically (same pattern as verifyCode).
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
    return fail();
  }

  if (!codeMatches(challenge.id, code, challenge.codeHmac)) {
    return fail();
  }

  const until = Math.min(challenge.expiresAt.getTime(), Date.now() + ACTIVATION_LINK_MINUTES * 60_000);
  const jar = await cookies();
  jar.set(CHALLENGE_COOKIE, id, cookieOptions(new Date(Date.now() + 60 * 60_000)));
  jar.set(VERIFIED_COOKIE, signVerified(challenge.id, until), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(until),
  });

  // Public sign-up is closed. An old activation link now lands on sign-in; invited users use the setup link.
  return NextResponse.redirect(new URL(login, req.url));
}
