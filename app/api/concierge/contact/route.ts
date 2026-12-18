import { NextResponse } from "next/server";
import { normalizeContactPatch } from "@/lib/concierge/contact";
import { readConciergeContact, saveConciergeContact, SESSION_ID } from "@/lib/concierge/store";
import { isLocale, DEFAULT_LOCALE } from "@/lib/i18n/config";

export const runtime = "nodejs";

/**
 * Read or write the name and email on a concierge chat.
 * POST and PATCH are the same write: sending the stored values again returns them unchanged.
 */
async function writeContact(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Send a JSON body." }, { status: 400 });
  }

  const sessionId = typeof body.session === "string" ? body.session : typeof body.sessionId === "string" ? body.sessionId : "";
  if (!SESSION_ID.test(sessionId)) {
    return NextResponse.json({ error: "A concierge session id is required." }, { status: 400 });
  }

  const normalized = normalizeContactPatch(body);
  if (!normalized.ok) return NextResponse.json({ error: normalized.error }, { status: 400 });

  const locale = typeof body.locale === "string" && isLocale(body.locale) ? body.locale : DEFAULT_LOCALE;
  if (normalized.patch.name === undefined && normalized.patch.email === undefined) {
    const current = await readConciergeContact(sessionId);
    if (!current) return NextResponse.json({ error: "No concierge session with that id." }, { status: 404 });
    return NextResponse.json({ contact: current });
  }

  try {
    const contact = await saveConciergeContact({ sessionId, locale, ...normalized.patch });
    return NextResponse.json({ contact });
  } catch (error) {
    console.error("[concierge] contact update failed", error);
    return NextResponse.json({ error: "The contact details could not be saved." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  return writeContact(req);
}

export async function PATCH(req: Request) {
  return writeContact(req);
}

export async function GET(req: Request) {
  const sessionId = new URL(req.url).searchParams.get("session") ?? "";
  if (!SESSION_ID.test(sessionId)) {
    return NextResponse.json({ error: "A concierge session id is required." }, { status: 400 });
  }
  const contact = await readConciergeContact(sessionId);
  if (!contact) return NextResponse.json({ error: "No concierge session with that id." }, { status: 404 });
  return NextResponse.json({ contact });
}
