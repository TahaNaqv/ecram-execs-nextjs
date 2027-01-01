import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { moneybirdConfigured } from "@/lib/moneybird/config";
import { refreshChargeInvoices } from "@/lib/moneybird/charges";
import { sweepMoneybird } from "@/lib/moneybird/sync";
import { syncPeriodInvoices } from "@/lib/corporate/period-invoice";
import { refreshAllConsolidatedPayments, refreshAllCorporateAccountInvoices } from "@/lib/corporate/mollie-invoice";

/**
 * Run by the server's crontab every ten minutes (docs/server-setup.md):
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/cron/moneybird
 * Finishes Moneybird work a booking change could not, and reads paid / late states back. Needs CRON_SECRET.
 */
function authorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export async function POST(req: NextRequest) {
  if (!authorised(req)) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  // Month payments: a paid checkout whose webhook and return were both missed is recorded here (pages only read)
  await refreshAllConsolidatedPayments().catch((err) => console.error("[corporate] month payment sweep failed", err));
  await refreshAllCorporateAccountInvoices().catch((err) => console.error("[corporate] monthly invoice backfill failed", err));
  if (!moneybirdConfigured()) return NextResponse.json({ ok: true, off: true });
  try {
    const result = await sweepMoneybird();
    // Close-protection invoices of their own (lib/moneybird/charges.ts)
    const charges = await refreshChargeInvoices().catch((err) => {
      console.error("[moneybird] close-protection sweep failed", err);
      return null;
    });
    await syncPeriodInvoices().catch((err) => console.error("[moneybird] consolidated invoice sync failed", err));
    return NextResponse.json({ ok: true, ...result, charges });
  } catch (err) {
    console.error("[moneybird] sweep failed", err);
    return NextResponse.json({ error: "Sweep failed" }, { status: 500 });
  }
}
