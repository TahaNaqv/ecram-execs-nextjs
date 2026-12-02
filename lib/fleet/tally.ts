import { FLEET, UPCOMING, vehicleModel } from "./vehicles.ts";

/**
 * How many units of each model are registered, and how many of them are on (the client, 27 Nov 2026): registering a
 * second VLE 300 makes it "2× Mercedes-Benz VLE 300", switching one off or removing it brings the count down again.
 * Counted from the vehicles register itself, so it is always what the register says. A car registered without a model
 * counts on its own, under its name. Models marked coming soon never count as active/available.
 *
 * Every printed catalog model (bookable FLEET + announced UPCOMING) always appears — even at 0× — so Units per model
 * matches the Coming soon / Bookable cards above.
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

/** Printed catalog models shown on Fleet overview (bookable + announced). */
export function catalogTallyModels(): { key: string; name: string }[] {
  return [
    ...FLEET.map((vehicle) => ({ key: vehicle.key, name: vehicle.name })),
    ...UPCOMING.map((vehicle) => ({ key: vehicle.key, name: vehicle.name })),
  ];
}

export function modelTally(rows: readonly Row[], comingSoonKeys: ReadonlySet<string> = new Set()): ModelTally[] {
  const tally = new Map<string, ModelTally>();
  for (const model of catalogTallyModels()) {
    tally.set(model.key, { key: model.key, name: model.name, units: 0, active: 0 });
  }
  for (const row of rows) {
    const model = vehicleModel(row);
    // Upcoming keys are not in VEHICLE_KEYS — still group by modelKey when it matches the catalog.
    const catalogKey =
      model ??
      (row.modelKey && tally.has(row.modelKey) ? row.modelKey : null) ??
      (tally.has(row.id) ? row.id : null);
    const key = catalogKey ?? `car:${row.id}`;
    const name = (catalogKey && tally.get(catalogKey)?.name) || (model && FLEET.find((vehicle) => vehicle.key === model)?.name) || row.name;
    const entry = tally.get(key) ?? { key, name, units: 0, active: 0 };
    entry.units += 1;
    const soon = Boolean((model || catalogKey) && comingSoonKeys.has(model ?? catalogKey!));
    if (isOn(row) && !soon) entry.active += 1;
    tally.set(key, entry);
  }
  // Fleet order, then upcoming, then cars of their own by name
  const catalog = catalogTallyModels();
  const order = (key: string) => {
    const index = catalog.findIndex((vehicle) => vehicle.key === key);
    return index === -1 ? catalog.length : index;
  };
  return [...tally.values()].sort((a, b) => order(a.key) - order(b.key) || a.name.localeCompare(b.name));
}

/** The unit a row belongs to in the tally, to filter a list by it. */
export const tallyKey = (row: { id: string; modelKey?: string | null }) => {
  const model = vehicleModel(row);
  if (model) return model;
  if (row.modelKey && catalogTallyModels().some((entry) => entry.key === row.modelKey)) return row.modelKey;
  return `car:${row.id}`;
};
