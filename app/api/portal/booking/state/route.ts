import { and, desc, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { partnerOwns, REF_RE } from "@/lib/corporate/bookings";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { db, schema } from "@/lib/db";
import { mollieConfig } from "@/lib/mollie/config";
import { IN_PROGRESS, refreshOnReturn } from "@/lib/mollie/pay";

const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

/**
 * Live status and Mollie payment polling endpoint for an authenticated corporate partner's booking page.
 */
export async function GET(request: NextRequest) {
  const gate = await corporateApiAccount();
  if ("status" in gate) return NextResponse.json({ error: gate.status === 403 ? "forbidden" : "unauthorized" }, { status: gate.status, headers: HEADERS });

  const ref = request.nextUrl.searchParams.get("ref") ?? "";
  if (!REF_RE.test(ref)) return NextResponse.json({ error: "not_found" }, { status: 404, headers: HEADERS });

  const q = schema.quoteRequests;
  const [booking] = await db
    .select({ id: q.id, status: q.status, paymentStatus: q.paymentStatus })
    .from(q)
    .where(and(eq(q.reference, ref), partnerOwns(gate.account.accountId)))
    .limit(1);
  if (!booking) return NextResponse.json({ error: "not_found" }, { status: 404, headers: HEADERS });

  const mode = mollieConfig()?.mode ?? "live";
  const latestPayment = async () => {
    const [row] = await db
      .select({ status: schema.payments.status })
      .from(schema.payments)
      .where(and(eq(schema.payments.requestId, booking.id), eq(schema.payments.mode, mode)))
      .orderBy(desc(schema.payments.createdAt))
      .limit(1);
    return row?.status ?? null;
  };

  let payment = await latestPayment();
  if (request.nextUrl.searchParams.get("sync") === "1" && payment && (IN_PROGRESS as readonly string[]).includes(payment)) {
    await refreshOnReturn(booking.id).catch(() => undefined);
    payment = await latestPayment();
  }

  return NextResponse.json({ status: booking.status, payment, paymentStatus: booking.paymentStatus }, { headers: HEADERS });
}
