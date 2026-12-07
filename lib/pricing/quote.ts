import "server-only";
import { bookingRules, DEFAULT_BOOKING_RULES, minHoursFrom } from "@/lib/admin/booking-rules";
import { closeProtectionRateOverrides } from "@/lib/admin/close-protection-rates";
import { cachedDriveEstimate } from "@/lib/fleet/estimate";
import { carsToPrice, customKmFromOffered } from "./booking";
import {
  closeProtectionPackageTitle,
  matchCloseProtectionPackage,
  normalizeCloseProtectionTier,
  type CloseProtectionTierKey,
} from "./close-protection";
import { cleanExtras } from "./extras";
import { bookableFleet, customRates, liveRateOverrides } from "@/lib/fleet/catalog";
import { priceBooking, type Price, type Segment } from "./rates";

const clean = (s: string) => s.trim().replace(/\s+/g, " ");

type Priced = {
  service: string;
  collection?: string | null;
  destination?: string | null;
  destinations?: string[] | null;
  destinationWaits?: number[] | null;
  pickupAt?: string | null;
  returnAt?: string | null;
  durationHours?: number | null;
  passengers?: number | null;
  luggage?: number | null;
  vehicle?: string | null;
  vehicles?: unknown;
  extras?: unknown;
  closeProtectionTier?: unknown;
};

/**
 * The rate-card price of a booking as it is saved, worked out on the server whatever the browser showed. A transfer's
 * hours come from the same cached drive time the review step showed (see /api/route-estimate), so the two agree. Null
 * when it cannot be priced; never throws, so pricing can never stop a booking.
 */
export async function priceForRequest(b: Priced, segment: Segment): Promise<Price | null> {
  if (!b.pickupAt || b.service === "bespoke") return null;
  // An hourly booking without its hours (the team's own form does not ask) is not priced as a transfer
  if (b.service === "hourly" && !b.durationHours) return null;
  try {
    const hourly = b.service === "hourly" && Boolean(b.durationHours);
    const stops = (b.destinations ?? []).map(clean).filter(Boolean);
    const [found, rates, rateOverrides, closeProtectionRates, offered, rules] = await Promise.all([
      !hourly && b.collection && b.destination
        ? cachedDriveEstimate(clean(b.collection), clean(b.destination), stops).catch(() => null)
        : Promise.resolve(null),
      customRates(),
      liveRateOverrides(),
      closeProtectionRateOverrides().catch(() => ({})),
      bookableFleet().catch(() => undefined),
      bookingRules().catch(() => null),
    ]);
    // Each stop's wait, as the form sent them with the stops (blank stops are dropped with their waits).
    // Each stop's wait is billed in full, as on the live site: the free waiting in Settings is the wait at the pick-up,
    // not time the customer books at a stop (review of 2 Dec 2026; changing that is the client's pricing decision)
    const stopWaits = hourly ? 0 : (b.destinationWaits ?? []).slice(0, stops.length).reduce((sum, w) => sum + (Number.isFinite(w) && w > 0 ? w : 0), 0);
    const settings = rules ?? DEFAULT_BOOKING_RULES;
    const waitMinutes = stopWaits;
    const { cars, suggested } = carsToPrice(b, offered);
    return priceBooking({
      segment,
      pickupAt: b.pickupAt,
      returnAt: b.returnAt,
      hours: hourly ? b.durationHours : null,
      driveSeconds: found?.seconds ?? null,
      distanceMeters: found?.meters ?? null,
      waitMinutes,
      minHours: minHoursFrom(settings),
      cars,
      suggested,
      extras: cleanExtras(b.extras),
      closeProtection: normalizeCloseProtectionTier(b.closeProtectionTier),
      closeProtectionRates,
      customRates: rates,
      customKm: customKmFromOffered(offered),
      rateOverrides,
    });
  } catch (err) {
    console.error("[pricing] could not price a booking", err);
    return null;
  }
}

/** Resolves submitted Close Protection fields and stamps package metadata onto the server-priced snapshot. */
export function resolveSubmittedCloseProtection(input: {
  closeProtection?: boolean;
  closeProtectionSelected?: boolean;
  closeProtectionTier?: CloseProtectionTierKey | string | null;
  closeProtectionLabel?: string | null;
  closeProtectionRateCents?: number | null;
}) {
  const tier =
    normalizeCloseProtectionTier(input.closeProtectionTier) ??
    matchCloseProtectionPackage(input.closeProtectionLabel)?.key ??
    null;
  const selected = Boolean(input.closeProtection || input.closeProtectionSelected || tier);
  const label = input.closeProtectionLabel?.trim() || (tier ? closeProtectionPackageTitle(tier) : "");
  return { tier, selected, label, rateCents: input.closeProtectionRateCents ?? undefined };
}

export function applySubmittedCloseProtectionMetadata(
  priceEstimate: Price | null,
  cp: ReturnType<typeof resolveSubmittedCloseProtection>,
): Price | null {
  if (!priceEstimate || !cp.selected) return priceEstimate;
  return {
    ...priceEstimate,
    closeProtectionSelected: true,
    ...(cp.tier ? { closeProtectionTier: priceEstimate.closeProtectionTier ?? cp.tier } : {}),
    ...(cp.label ? { closeProtectionLabel: cp.label } : {}),
    ...(priceEstimate.closeProtectionRateCents !== undefined
      ? {}
      : cp.rateCents !== undefined
        ? { closeProtectionRateCents: cp.rateCents }
        : {}),
  };
}
