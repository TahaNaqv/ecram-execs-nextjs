import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, schema } from "@/lib/db";

export const INTRODUCER_COOKIE = "ee_introducer_session";
const SESSION_DAYS = 7;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export type IntroducerSession = {
  id: string;
  name: string;
  email: string | null;
  legalName: string | null;
  companyName: string | null;
  status: "active" | "terminated";
};

export async function createIntroducerSession(introducerId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(schema.introducerSessions).values({ id: hashToken(token), introducerId, expiresAt });
  await db.delete(schema.introducerSessions).where(lt(schema.introducerSessions.expiresAt, new Date()));
  (await cookies()).set(INTRODUCER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroyIntroducerSession() {
  const store = await cookies();
  const token = store.get(INTRODUCER_COOKIE)?.value;
  if (token) await db.delete(schema.introducerSessions).where(eq(schema.introducerSessions.id, hashToken(token)));
  store.delete(INTRODUCER_COOKIE);
}

export const getIntroducer = cache(async (): Promise<IntroducerSession | null> => {
  const token = (await cookies()).get(INTRODUCER_COOKIE)?.value;
  if (!token) return null;
  const [row] = await db
    .select({
      id: schema.introducers.id,
      name: schema.introducers.name,
      email: schema.introducers.email,
      legalName: schema.introducers.legalName,
      companyName: schema.introducers.companyName,
      status: schema.introducers.status,
    })
    .from(schema.introducerSessions)
    .innerJoin(schema.introducers, eq(schema.introducers.id, schema.introducerSessions.introducerId))
    .where(and(eq(schema.introducerSessions.id, hashToken(token)), gt(schema.introducerSessions.expiresAt, sql`now()`)))
    .limit(1);
  if (!row || row.status !== "active") return null;
  return row;
});

export async function requireIntroducer(): Promise<IntroducerSession> {
  const introducer = await getIntroducer();
  if (!introducer) {
    const { introducerLoginPath } = await import("./login-path");
    redirect(await introducerLoginPath());
  }
  return introducer;
}

export const hashInviteToken = hashToken;
