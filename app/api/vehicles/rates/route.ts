import { NextResponse } from "next/server";
import { closeProtectionRateOverrides } from "@/lib/admin/close-protection-rates";
import { db } from "@/lib/db";
import { vehicles } from "@/lib/db/schema";
import { bookableFleet, liveRateOverrides } from "@/lib/fleet/catalog";
import { switchedOffKeys } from "@/lib/fleet/vehicles";

/**
 * Live bookable fleet, unavailable keys, rate overrides (hourly + per-km allowance/rates), and Close Protection rates.
 * Uncached so changes saved in /admin/vehicles or /admin/desk take effect immediately on open booking tabs.
 */
export async function GET() {
  try {
    const [fleet, rateOverrides, closeProtectionRates, statusRows] = await Promise.all([
      bookableFleet(),
      liveRateOverrides(),
      closeProtectionRateOverrides(),
      db.select({ id: vehicles.id, modelKey: vehicles.modelKey, status: vehicles.status }).from(vehicles),
    ]);
    return NextResponse.json(
      {
        vehicles: fleet,
        rateOverrides,
        closeProtectionRates,
        unavailable: switchedOffKeys(statusRows),
      },
      { headers: { "Cache-Control": "private, no-cache, no-store, must-revalidate" } },
    );
  } catch (error) {
    console.error("[vehicles/rates] failed", error);
    return NextResponse.json(
      { error: "Rates unavailable" },
      { status: 500, headers: { "Cache-Control": "private, no-cache, no-store, must-revalidate" } },
    );
  }
}
