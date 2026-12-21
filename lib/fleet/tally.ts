import { fleetModelKey, vehicleModel } from "./vehicles.ts";

/**
 * How many units of each registered model are on the fleet. Counted only from the vehicles table:
 * a second VLE 300 makes it "2× Mercedes-Benz VLE 300", and a model that is not registered does not appear.
 * A car registered without a model counts on its own, under its saved name. Coming soon never counts as active.
 */

export type ModelTally = {
  /** The model's key, or "car:<id>" for a car of its own */
  key: string;
  name: string;
  /** Units registered */
  units: number;
  /** Units switched on and bookable (not coming soon) */
  active: number;
};

type Row = { id: string; name: string; modelKey?: string | null; status?: string; available?: boolean };

const isOn = (row: Row) => row.available ?? row.status === "available";

/** The unit a row belongs to in the tally, to filter a list by it. */
export const tallyKey = (row: { id: string; modelKey?: string | null }) => {
  const model = vehicleModel(row);
  if (model) return model;
  // A car of its own, with its duplicates (model_key = the first car's id): "car:<first car's id>"
  return `car:${fleetModelKey(row)}`;
};

export function modelTally(rows: readonly Row[], comingSoonKeys: ReadonlySet<string> = new Set()): ModelTally[] {
  const tally = new Map<string, ModelTally>();
  for (const row of rows) {
    const key = tallyKey(row);
    const canonical = fleetModelKey(row);
    const entry = tally.get(key) ?? { key, name: row.name, units: 0, active: 0 };
    // The first car of a shared model names the group, even when a duplicate is counted first.
    if (row.id === canonical) entry.name = row.name;
    entry.units += 1;
    const soon = comingSoonKeys.has(key) || comingSoonKeys.has(canonical) || comingSoonKeys.has(row.id);
    if (isOn(row) && !soon) entry.active += 1;
    tally.set(key, entry);
  }
  return [...tally.values()].sort((a, b) => a.name.localeCompare(b.name));
}
