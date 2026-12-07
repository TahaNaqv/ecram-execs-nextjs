import { FLEET, fitConvoy, fleetPicks, normalizeVehicleKey, suggestVehicle, type OfferedVehicle } from "../fleet/vehicles.ts";
import type { CustomKmRates } from "./rates.ts";

/** Extract per-vehicle km allowance and €/km overrides from the offered fleet list for `priceBooking`. */
export function customKmFromOffered(offered?: readonly OfferedVehicle[]): CustomKmRates | undefined {
  if (!offered || offered.length === 0) return undefined;
  const km: CustomKmRates = {};
  for (const car of offered) {
    if (car.includedKmPerHour !== undefined || car.corporateRatePerKm !== undefined || car.publicRatePerKm !== undefined) {
      km[car.key] = {
        ...(car.includedKmPerHour !== undefined ? { includedKmPerHour: car.includedKmPerHour } : {}),
        ...(car.corporateRatePerKm !== undefined ? { corporateRatePerKm: car.corporateRatePerKm } : {}),
        ...(car.publicRatePerKm !== undefined ? { publicRatePerKm: car.publicRatePerKm } : {}),
      };
    }
  }
  return Object.keys(km).length > 0 ? km : undefined;
}

/**
 * The cars a booking is priced for: the ones the visitor chose, or, when they leave the choice to the team, the car (or
 * the set of cars, for a party too large for one) we would suggest from the whole fleet. A suggestion makes the price a
 * "from" price. The browser and the server both ask this, so they price the same cars.
 */
export function carsToPrice(
  b: { vehicles?: unknown; vehicle?: string | null; passengers?: number | null; luggage?: number | null },
  offered?: readonly OfferedVehicle[],
): {
  cars: { key: string; count: number }[];
  suggested: boolean;
} {
  const picks = fleetPicks(b.vehicles);
  if (picks.length > 0) return { cars: picks, suggested: false };
  const one = normalizeVehicleKey(b.vehicle);
  if (one) return { cars: [{ key: one, count: 1 }], suggested: false };
  const pax = Math.max(1, b.passengers ?? 1);
  const fleetPool =
    offered && offered.length > 0
      ? FLEET.filter((v) => offered.some((o) => !o.expected && (normalizeVehicleKey(o.key) ?? o.key) === v.key)).map((v) => {
          const live = offered.find((o) => (normalizeVehicleKey(o.key) ?? o.key) === v.key);
          return live?.seats != null && v.specs
            ? { ...v, name: live.name || v.name, specs: { ...v.specs, passengers: live.seats } }
            : v;
        })
      : FLEET;
  const pool = fleetPool.length > 0 ? fleetPool : FLEET;
  const convoy = fitConvoy(pool, pax);
  if (convoy) return { cars: convoy, suggested: true };
  const car = suggestVehicle(pool, { pax, bags: b.luggage ?? 0 });
  return { cars: car ? [{ key: car.key, count: 1 }] : [], suggested: true };
}
