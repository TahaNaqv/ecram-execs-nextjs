import type { NextRequest } from "next/server";
import { getGuestBooking } from "@/lib/quotes/guest";
import { withinLimit } from "@/lib/rate-limit";
import { receiptBooking, rideReceiptResponse } from "@/lib/receipt/booking";
import { receiptIssued } from "@/lib/receipt/rules";

const HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };

/**
 * A visitor's ride receipt (ritbewijs) as a PDF: /api/booking/receipt?ref=EE-XXXXXX&k=…
 * Needs the private key of the booking's link, checked exactly as the booking page checks it (lib/quotes/guest.ts): a wrong
 * key, someone else's reference or a company's booking all answer as not found, and so does a booking that is not confirmed,
 * paid or completed. Runs on the Node.js runtime (the default):
 * the receipt's fonts and logo are read from the project folder.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const ref = params.get("ref");
  const guest = await getGuestBooking(ref, params.get("k"));
  if (!guest) return new Response("Not found", { status: 404, headers: HEADERS });
  // Drawing a PDF is the most work the public site does for one request
  if (!withinLimit(`ride-receipt:${guest.id}`, 20, 10 * 60_000)) return new Response("Too many requests", { status: 429, headers: HEADERS });
  const row = await receiptBooking(guest.id);
  // A receipt is for a ride the team has accepted: a booking still in review, or cancelled, has none
  if (!row || !receiptIssued(row.status)) return new Response("Not found", { status: 404, headers: HEADERS });
  try {
    return await rideReceiptResponse(row, { inline: params.get("inline") === "1" });
  } catch (err) {
    console.error(`[booking/receipt] ${guest.reference} failed`, err);
    return new Response("The receipt could not be made. Please try again.", { status: 500, headers: HEADERS });
  }
}
