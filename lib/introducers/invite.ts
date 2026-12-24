import "server-only";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db, schema } from "@/lib/db";
import { sendIntroducerInvite } from "@/lib/email";
import { LANDING_LOCALE } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { configuredOrigin, parseOrigin } from "@/lib/site-origin";
import { INVITE_HOURS, INVITE_RESEND_MS } from "@/lib/validation/partner-fields";
import { hashInviteToken } from "./session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE_SITE = /^https:\/\/(www\.)?ecramexecs\.(com|nl)$/i;

export type IntroducerInviteResult =
  | { ok: true; email: string; sentAt: string }
  | { error: string; email?: string; setupLink?: string };

function originFromHeaders(headerList: Headers) {
  const direct = parseOrigin(headerList.get("origin"));
  if (direct) return direct;
  const host = (headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "").split(",")[0]?.trim();
  if (!host) return null;
  const proto = (headerList.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https")).split(",")[0]?.trim();
  return parseOrigin(`${proto}://${host}`);
}

/** Public origin for the setup link: configured app URL, then the request that asked for the invite. */
export async function introducerInviteOrigin(request?: Request) {
  const configured = parseOrigin(process.env.NEXT_PUBLIC_APP_URL) ?? configuredOrigin();
  if (configured) return configured;
  if (request) {
    const fromRequest = originFromHeaders(request.headers) ?? parseOrigin(new URL(request.url).origin);
    if (fromRequest) return fromRequest;
  }
  return originFromHeaders(await headers()) ?? "http://localhost:3000";
}

function fallbackAllowed() {
  const origin = parseOrigin(process.env.NEXT_PUBLIC_APP_URL) ?? configuredOrigin() ?? "";
  if (process.env.NODE_ENV !== "production") return true;
  return !LIVE_SITE.test(origin);
}

function resendReady() {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendIntroducerSetupInvite(id: string, origin: string): Promise<IntroducerInviteResult> {
  if (!UUID.test(id)) return { error: "That introducer could not be found." };
  const [person] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, id)).limit(1);
  if (!person?.email) return { error: "Add an email address before sending the setup link." };
  if (person.status !== "active") return { error: "A terminated introducer cannot receive a setup link." };
  if (person.inviteSentAt && Date.now() - person.inviteSentAt.getTime() < INVITE_RESEND_MS) {
    return { error: "Wait five minutes before sending another setup link.", email: person.email };
  }

  const token = randomBytes(32).toString("base64url");
  const setupLink = `${origin.replace(/\/$/, "")}${localizedPath("/introducer/setup-password", LANDING_LOCALE)}?token=${encodeURIComponent(token)}`;
  await db
    .update(schema.introducers)
    .set({
      inviteToken: hashInviteToken(token),
      inviteTokenExpiresAt: new Date(Date.now() + INVITE_HOURS * 60 * 60 * 1000),
    })
    .where(eq(schema.introducers.id, id));

  if (!resendReady()) {
    return {
      error: "The setup email could not be sent because Resend is not configured.",
      email: person.email,
      ...(fallbackAllowed() ? { setupLink } : {}),
    };
  }

  const sent = await sendIntroducerInvite({
    to: person.email,
    name: person.legalName || person.name,
    link: setupLink,
  });
  if (!sent) {
    return {
      error: "The setup email could not be sent.",
      email: person.email,
      ...(fallbackAllowed() ? { setupLink } : {}),
    };
  }

  const sentAt = new Date();
  await db.update(schema.introducers).set({ inviteSentAt: sentAt }).where(eq(schema.introducers.id, id));
  return { ok: true, email: person.email, sentAt: sentAt.toISOString() };
}
