import { bookableVehicles, recommendBookableVehicle } from "../fleet/bookable.ts";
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
  unavailable: ReadonlySet<string> = new Set(),
): {
  cars: { key: string; count: number }[];
  suggested: boolean;
} {
  const poolOffers = offered ? bookableVehicles(offered, unavailable) : null;
  const allowed = poolOffers
    ? new Set(poolOffers.flatMap((offer) => [offer.key, normalizeVehicleKey(offer.key) ?? offer.key]))
    : null;
  const known = (key: string) => !allowed || allowed.has(key) || allowed.has(normalizeVehicleKey(key) ?? key);

  const picks = fleetPicks(b.vehicles);
  if (picks.length > 0) {
    if (picks.some((pick) => !known(pick.key))) return { cars: [], suggested: false };
    return { cars: picks, suggested: false };
  }
  const raw = typeof b.vehicle === "string" ? b.vehicle.trim() : "";
  const one = raw && raw !== "advise" ? (normalizeVehicleKey(raw) ?? raw) : undefined;
  if (one) {
    if (!known(one)) return { cars: [], suggested: false };
    return { cars: [{ key: one, count: 1 }], suggested: false };
  }
  const pax = Math.max(1, b.passengers ?? 1);
  // An offered list, including an empty one, is the fleet. Never fall back to the printed catalogue.
  if (poolOffers) {
    if (poolOffers.length === 0) return { cars: [], suggested: true };
    const fleetPool = FLEET.filter((vehicle) =>
      poolOffers.some((offer) => (normalizeVehicleKey(offer.key) ?? offer.key) === vehicle.key),
    ).map((vehicle) => {
      const live = poolOffers.find((offer) => (normalizeVehicleKey(offer.key) ?? offer.key) === vehicle.key);
      return live?.seats != null && vehicle.specs
        ? { ...vehicle, name: live.name || vehicle.name, specs: { ...vehicle.specs, passengers: live.seats } }
        : vehicle;
    });
    const convoy = fleetPool.length > 0 ? fitConvoy(fleetPool, pax) : undefined;
    if (convoy) return { cars: convoy, suggested: true };
    const printed = fleetPool.length > 0 ? suggestVehicle(fleetPool, { pax, bags: b.luggage ?? 0 }) : undefined;
    if (printed) return { cars: [{ key: printed.key, count: 1 }], suggested: true };
    const suggested = recommendBookableVehicle(poolOffers, { pax, bags: b.luggage ?? 0 });
    return { cars: suggested ? [{ key: suggested.key, count: 1 }] : [], suggested: true };
  }
  const pool = FLEET;
  const convoy = fitConvoy(pool, pax);
  if (convoy) return { cars: convoy, suggested: true };
  const car = suggestVehicle(pool, { pax, bags: b.luggage ?? 0 });
  return { cars: car ? [{ key: car.key, count: 1 }] : [], suggested: true };
}
