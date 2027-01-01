import { and, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { partnerOwns, REF_RE } from "@/lib/corporate/bookings";
import { corporateApiAccount } from "@/lib/corporate/portal-session";
import { db, schema } from "@/lib/db";
import { withinLimit } from "@/lib/rate-limit";
import { rideReceiptResponse } from "@/lib/receipt/booking";
import { receiptIssued } from "@/lib/receipt/rules";

const HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };

/**
 * The ride receipt (ritbewijs) of a company's booking as a PDF, for the signed-in partner it belongs to:
 * /api/portal/booking/receipt?ref=EE-XXXXXX. The sign-in is checked against the database and the booking must be that
 * partner's (anyone else's answers exactly like one that does not exist). Runs on the Node.js runtime (the default): the
 * receipt's fonts and logo are read from the project folder.
 */
export async function GET(request: NextRequest) {
  // The same sign-in as the rest of the portal: a signed-in portal user (manager or booker), not a company cookie that a
  // removed or suspended login may still carry
  const auth = await corporateApiAccount();
  if ("status" in auth) return new Response(auth.status === 403 ? "Forbidden" : "Unauthorized", { status: auth.status, headers: HEADERS });
  const contact = { id: auth.account.accountId };
  // Drawing a PDF is heavy work for one request: the same allowance per contact as a visitor's link has per booking
  if (!withinLimit(`ride-receipt:partner:${contact.id}`, 20, 10 * 60_000)) return new Response("Too many requests", { status: 429, headers: HEADERS });
  const ref = request.nextUrl.searchParams.get("ref") ?? "";
  if (!REF_RE.test(ref)) return new Response("Not found", { status: 404, headers: HEADERS });
  const q = schema.quoteRequests;
  const [row] = await db.select().from(q).where(and(eq(q.reference, ref), partnerOwns(contact.id))).limit(1);
  // A receipt is for a ride the team has accepted: a booking still in review, or cancelled, has none
  if (!row || !receiptIssued(row.status)) return new Response("Not found", { status: 404, headers: HEADERS });
  try {
    return await rideReceiptResponse(row, { inline: request.nextUrl.searchParams.get("inline") === "1" });
  } catch (err) {
    console.error(`[portal/receipt] ${row.reference} failed`, err);
    return new Response("The receipt could not be made. Please try again.", { status: 500, headers: HEADERS });
  }
}
