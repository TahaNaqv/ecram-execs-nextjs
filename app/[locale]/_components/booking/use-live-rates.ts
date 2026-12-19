"use client";

import { useEffect, useState } from "react";
import { normalizeVehicleKey, type OfferedVehicle } from "@/lib/fleet/vehicles";
import type { CloseProtectionRateOverrides } from "@/lib/pricing/close-protection";
import type { RateOverrides } from "@/lib/pricing/rates";

type RatesResponse = {
  vehicles?: OfferedVehicle[];
  comingSoon?: Record<string, string>;
  rateOverrides?: RateOverrides;
  closeProtectionRates?: CloseProtectionRateOverrides;
  unavailable?: string[];
  trailer?: { available?: boolean };
  addons?: { key: string; name?: string; availability: string; expected: string | null; bookable: boolean }[];
};

const EMPTY_UNAVAILABLE: ReadonlySet<string> = new Set();

/**
 * Keeps booking fleet, unavailable flags, rate/km overrides, and Close Protection rates in sync with Admin edits using
 * uncached fetches on mount and whenever the tab regains focus.
 */
export function useLiveFleetRates(
  initialVehicles: OfferedVehicle[],
  initialRateOverrides: RateOverrides | undefined,
  initialCloseProtectionRates?: CloseProtectionRateOverrides,
  initialTrailerBookable = true,
  initialAddons: { key: string; name?: string; availability: string; expected: string | null; bookable: boolean }[] = [],
) {
  const [live, setLive] = useState<{
    vehicles?: OfferedVehicle[];
    rateOverrides?: RateOverrides;
    closeProtectionRates?: CloseProtectionRateOverrides;
    unavailable: ReadonlySet<string>;
    trailerBookable?: boolean;
    addons?: { key: string; name?: string; availability: string; expected: string | null; bookable: boolean }[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    let currentController: AbortController | null = null;

    const refresh = () => {
      currentController?.abort();
      const controller = new AbortController();
      currentController = controller;
      fetch("/api/vehicles/rates", { cache: "no-store", signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: RatesResponse | null) => {
          if (!active || !data) return;
          const soonMap =
            data.comingSoon && typeof data.comingSoon === "object" && !Array.isArray(data.comingSoon)
              ? data.comingSoon
              : null;
          const nextVehicles = Array.isArray(data.vehicles)
            ? soonMap
              ? data.vehicles.map((vehicle) => {
                  const normalized = normalizeVehicleKey(vehicle.key);
                  const soon = vehicle.key in soonMap || Boolean(normalized && normalized in soonMap);
                  const expected = soon
                    ? (soonMap[vehicle.key] ?? (normalized ? soonMap[normalized] : undefined) ?? "")
                    : null;
                  return { ...vehicle, soon, expected: expected || null };
                })
              : data.vehicles
            : undefined;
          setLive((prev) => ({
            vehicles: nextVehicles ?? prev?.vehicles,
            rateOverrides: data.rateOverrides && typeof data.rateOverrides === "object" ? data.rateOverrides : prev?.rateOverrides,
            closeProtectionRates:
              data.closeProtectionRates && typeof data.closeProtectionRates === "object"
                ? data.closeProtectionRates
                : prev?.closeProtectionRates,
            unavailable: Array.isArray(data.unavailable) ? new Set(data.unavailable) : (prev?.unavailable ?? EMPTY_UNAVAILABLE),
            trailerBookable: typeof data.trailer?.available === "boolean" ? data.trailer.available : prev?.trailerBookable,
            addons: Array.isArray(data.addons) ? data.addons : prev?.addons,
          }));
        })
        .catch(() => {});
    };

    refresh();

    const onFocus = () => refresh();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      currentController?.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return {
    vehicles: live?.vehicles ?? initialVehicles,
    rateOverrides: live?.rateOverrides ?? initialRateOverrides,
    closeProtectionRates: live?.closeProtectionRates ?? initialCloseProtectionRates,
    unavailable: live?.unavailable ?? EMPTY_UNAVAILABLE,
    trailerBookable: live?.trailerBookable ?? initialTrailerBookable,
    addonOffers: live?.addons ?? initialAddons,
  };
}
