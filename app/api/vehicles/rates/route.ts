import { NextResponse } from "next/server";
import { closeProtectionRateOverrides } from "@/lib/admin/close-protection-rates";
import { db } from "@/lib/db";
import { vehicles } from "@/lib/db/schema";
import { readAddonOffers } from "@/lib/addons/offers";
import { bookableFleet, comingSoon, liveRateOverrides, trailerOffer } from "@/lib/fleet/catalog";
import { switchedOffKeys } from "@/lib/fleet/vehicles";

/**
 * Live bookable fleet, coming-soon map, unavailable keys, rate overrides (hourly + per-km allowance/rates), and Close
 * Protection rates. Uncached so changes saved in /admin/vehicles or /admin/desk take effect immediately on open tabs.
 * Custom cars include the saved electric range and amenity list.
 */
export async function GET() {
  try {
    const [fleet, soon, rateOverrides, closeProtectionRates, statusRows, trailer, addons] = await Promise.all([
      bookableFleet(),
      comingSoon(),
      liveRateOverrides(),
      closeProtectionRateOverrides(),
      db.select({ id: vehicles.id, modelKey: vehicles.modelKey, status: vehicles.status }).from(vehicles),
      trailerOffer(),
      readAddonOffers(),
    ]);
    return NextResponse.json(
      {
        vehicles: fleet,
        comingSoon: soon,
        rateOverrides,
        closeProtectionRates,
        unavailable: switchedOffKeys(statusRows),
        trailer,
        addons,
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
