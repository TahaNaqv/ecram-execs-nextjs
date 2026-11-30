import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { CODE_MINUTES, CHALLENGE_COOKIE, VERIFIED_COOKIE, codeMatches, signVerified } from "@/lib/corporate/otp";
import { cookieOptions } from "@/lib/corporate/session";
import { localizedPath } from "@/lib/i18n/pathnames";
import type { Locale } from "@/lib/i18n/config";

/**
 * Opens the partner activation email link: proves the emailed code, then sends the visitor
 * to set/confirm their password so verifiedAt can be recorded.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ locale: string }> }) {
  const { locale: raw } = await params;
  const locale: Locale = raw === "nl" ? "nl" : "en";
  const id = req.nextUrl.searchParams.get("c")?.trim() ?? "";
  const code = req.nextUrl.searchParams.get("code")?.trim() ?? "";
  const signup = localizedPath("/corporate-partner/signup", locale);

  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9]{6}$/.test(code)) {
    return NextResponse.redirect(new URL(signup, req.url));
  }

  const [challenge] = await db
    .select()
    .from(schema.corporateChallenges)
    .where(
      and(
        eq(schema.corporateChallenges.id, id),
        isNull(schema.corporateChallenges.consumedAt),
        gt(schema.corporateChallenges.expiresAt, sql`now()`),
      ),
    )
    .limit(1);

  if (!challenge || !codeMatches(challenge.id, code, challenge.codeHmac)) {
    return NextResponse.redirect(new URL(signup, req.url));
  }

  const until = Math.min(challenge.expiresAt.getTime(), Date.now() + CODE_MINUTES * 60_000);
  const jar = await cookies();
  jar.set(CHALLENGE_COOKIE, id, cookieOptions(new Date(Date.now() + 60 * 60_000)));
  jar.set(VERIFIED_COOKIE, signVerified(challenge.id, until), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(until),
  });

  return NextResponse.redirect(new URL(signup, req.url));
}
