import { customerHourly, defaultExtraKmRate, defaultKmPerHour, hourlyRate, type DayKind, type Segment } from "../pricing/rates.ts";
import { bagCapacity, FLEET, UPCOMING } from "./vehicles.ts";

/**
 * The models the team can pick when registering a car (Fleet & Compliance, "Register New Vehicle"): choosing one fills in
 * its standard specs and its rate card (euro cents per hour, excluding 9% VAT, per Ecram Execs Rate Card_3.pdf).
 * Pure: read by the admin form in the browser.
 *
 * Announced upcoming models are included so they can appear in Units per model / the table and be registered at 0 specs.
 */

export type ModelTemplate = {
  key: string;
  name: string;
  seats: number | null;
  /** Large suitcases with the seats in place (lib/fleet/vehicles.ts bagCapacity) */
  luggage: number | null;
  rangeKm: number | null;
  includedKmPerHour: number | null;
  corporateRatePerKm: number | null;
  publicRatePerKm: number | null;
  /** Euro cents per hour, excluding 9% VAT */
  rates: Record<Segment, Record<DayKind, number | null>>;
};

const DAYS: DayKind[] = ["weekday", "saturday", "sunday"];
const EMPTY_RATES = {
  public: Object.fromEntries(DAYS.map((day) => [day, null])) as Record<DayKind, number | null>,
  corporate: Object.fromEntries(DAYS.map((day) => [day, null])) as Record<DayKind, number | null>,
};

function netRate(key: string, segment: Segment, day: DayKind): number | null {
  return customerHourly(key, segment, day) ?? hourlyRate(key, segment, day);
}

export const MODEL_TEMPLATES: ModelTemplate[] = [
  ...FLEET.map((vehicle) => ({
    key: vehicle.key,
    name: vehicle.name,
    seats: vehicle.specs?.passengers ?? null,
    luggage: vehicle.specs ? bagCapacity(vehicle) : null,
    rangeKm: vehicle.specs?.rangeKm ?? null,
    includedKmPerHour: defaultKmPerHour(vehicle.key),
    corporateRatePerKm: defaultExtraKmRate("corporate", vehicle.key),
    publicRatePerKm: defaultExtraKmRate("public", vehicle.key),
    rates: {
      public: Object.fromEntries(DAYS.map((day) => [day, netRate(vehicle.key, "public", day)])) as Record<DayKind, number | null>,
      corporate: Object.fromEntries(DAYS.map((day) => [day, netRate(vehicle.key, "corporate", day)])) as Record<DayKind, number | null>,
    },
  })),
  ...UPCOMING.map((vehicle) => ({
    key: vehicle.key,
    name: vehicle.name,
    seats: null,
    luggage: null,
    rangeKm: null,
    includedKmPerHour: null,
    corporateRatePerKm: null,
    publicRatePerKm: null,
    rates: EMPTY_RATES,
  })),
];

export const modelTemplate = (key: string | null | undefined) => MODEL_TEMPLATES.find((template) => template.key === key);
