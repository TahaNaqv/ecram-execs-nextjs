import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { generateIntroducerInvoices } from "@/lib/introducers/invoices";

function authorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** Month-end self-billing drafts. Does not send anything to Moneybird. */
export async function POST(req: NextRequest) {
  if (!authorised(req)) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (process.env.INTRODUCER_SELF_BILLING_CRON !== "1") {
    return NextResponse.json({ ok: true, disabled: true, reason: "Introducer self-billing crons stay disabled until commission is verified and the first invoices are approved." });
  }
  try {
    const result = await generateIntroducerInvoices();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[introducers] invoice generation failed", err);
    return NextResponse.json({ error: "Generation failed" }, { status: 500 });
  }
}
