"use client";

import { useEffect, useState } from "react";
import type { OfferedVehicle } from "@/lib/fleet/vehicles";
import type { RateOverrides } from "@/lib/pricing/rates";

type RatesResponse = {
  vehicles?: OfferedVehicle[];
  rateOverrides?: RateOverrides;
  unavailable?: string[];
};

const EMPTY_UNAVAILABLE: ReadonlySet<string> = new Set();

/**
 * Keeps booking fleet, unavailable flags, and rate/km overrides in sync with Admin edits using uncached fetches on
 * mount and whenever the tab regains focus.
 */
export function useLiveFleetRates(
  initialVehicles: OfferedVehicle[],
  initialRateOverrides: RateOverrides | undefined,
) {
  const [live, setLive] = useState<{
    vehicles?: OfferedVehicle[];
    rateOverrides?: RateOverrides;
    unavailable: ReadonlySet<string>;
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
          setLive((prev) => ({
            vehicles: Array.isArray(data.vehicles) ? data.vehicles : prev?.vehicles,
            rateOverrides: data.rateOverrides && typeof data.rateOverrides === "object" ? data.rateOverrides : prev?.rateOverrides,
            unavailable: Array.isArray(data.unavailable) ? new Set(data.unavailable) : (prev?.unavailable ?? EMPTY_UNAVAILABLE),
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
    unavailable: live?.unavailable ?? EMPTY_UNAVAILABLE,
  };
}
