import { NextRequest, NextResponse } from "next/server";
import { isLocale, type Locale } from "@/lib/i18n/config";
import { requestDoubleOptIn } from "@/lib/marketing/brevo";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hits = new Map<string, number[]>();

function limited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((at) => now - at < 60 * 60_000);
  if (recent.length >= 5) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  return false;
}

function namePart(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Public newsletter sign-up. Sends Brevo's confirmation email; the list is updated only after the visitor confirms. */
export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (limited(ip)) return NextResponse.json({ ok: false, error: "rate" }, { status: 429 });

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });
  const body = payload as Record<string, unknown>;
  if (String(body.company ?? "").trim()) return NextResponse.json({ ok: true });
  const consented = body.consent === true || body.consent === "true" || body.consent === "on";
  if (!consented) return NextResponse.json({ ok: false, error: "consent" }, { status: 400 });

  const email = String(body.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) return NextResponse.json({ ok: false, error: "email" }, { status: 400 });

  const locale: Locale = isLocale(String(body.locale ?? "")) ? (String(body.locale) as Locale) : "en";
  const fullName = namePart(body.name, 120);
  const explicitFirst = namePart(body.firstName, 60);
  const explicitLast = namePart(body.lastName, 60);
  const [splitFirst, ...rest] = fullName.split(" ");
  const firstName = explicitFirst || splitFirst || "";
  const lastName = explicitLast || rest.join(" ");

  const result = await requestDoubleOptIn({
    email,
    firstName: firstName || undefined,
    lastName: lastName || undefined,
    locale,
  });
  if (!result.ok) {
    const status = result.status === 503 || result.status === 502 ? 503 : 400;
    return NextResponse.json({ ok: false, error: status === 503 ? "unavailable" : "rejected" }, { status });
  }
  return NextResponse.json({ ok: true });
}
