import { FLEET, normalizeVehicleKey } from "@/lib/fleet/vehicles";
import { EXTRA_KEYS, type ExtraKey } from "@/lib/pricing/extras";

const EXTRA_KEY_SET = new Set<string>(EXTRA_KEYS);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function quantityOf(value: Record<string, unknown>): number {
  const raw = value.count ?? value.quantity ?? value.qty;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 1;
}

function extraKeyOf(value: unknown): ExtraKey | null {
  if (typeof value === "string") {
    const key = value.trim().toLowerCase();
    return EXTRA_KEY_SET.has(key) ? (key as ExtraKey) : null;
  }
  const record = asRecord(value);
  if (!record) return null;
  for (const candidate of [record.key, record.id]) {
    if (typeof candidate === "string" && EXTRA_KEY_SET.has(candidate.trim())) return candidate.trim() as ExtraKey;
  }
  return null;
}

function vehicleKeyOf(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const known = normalizeVehicleKey(trimmed);
    if (known) return known;
    const named = FLEET.find((car) => car.name.toLowerCase() === trimmed.toLowerCase());
    return named?.key ?? trimmed;
  }
  const record = asRecord(value);
  if (!record) return null;
  for (const candidate of [record.key, record.id, record.name, record.model, record.title, record.label]) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const key = vehicleKeyOf(candidate);
    if (key) return key;
  }
  return null;
}

function normalizeExtras(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.flatMap((item) => {
    if (typeof item === "string") {
      const key = extraKeyOf(item);
      return key ? [{ key, count: 1 }] : [];
    }
    const record = asRecord(item);
    if (!record) return [];
    const key = extraKeyOf(record);
    if (!key) return [];
    return [{ key, count: quantityOf(record), ...(typeof record.option === "string" ? { option: record.option } : {}) }];
  });
}

function normalizeVehicles(value: unknown): unknown {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items.flatMap((item) => {
    const key = vehicleKeyOf(item);
    if (!key || key === "advise") return [];
    const record = asRecord(item);
    return [{ key, count: record ? quantityOf(record) : 1 }];
  });
}

/** Map the names a chat snapshot may use onto the booking draft keys the concierge stores. */
export function normalizeConciergeDraft(raw: unknown): Record<string, unknown> {
  const source = asRecord(raw) ?? {};
  const next: Record<string, unknown> = { ...source };
  const extras = source.extras ?? source.addOns ?? source.selectedExtras;
  if (extras !== undefined) next.extras = normalizeExtras(extras);
  const vehicles = source.vehicles ?? source.cars ?? source.selectedVehicles;
  if (vehicles !== undefined) next.vehicles = normalizeVehicles(vehicles);
  const vehicle = source.vehicle ?? source.car ?? source.selectedVehicle ?? source.Car;
  if (typeof vehicle === "string" && vehicle.trim()) next.vehicle = vehicleKeyOf(vehicle) ?? vehicle.trim();
  else if (vehicle && typeof vehicle === "object") {
    const key = vehicleKeyOf(vehicle);
    if (key) next.vehicle = key;
  }
  return next;
}

const CHOICE_KEYS = ["extras", "addOns", "selectedExtras", "vehicles", "cars", "selectedVehicles", "vehicle", "car", "selectedVehicle", "Car", "closeProtection"] as const;

/** Keep a previously stored car, add-on, or close-protection choice when the browser omitted it or sent null. */
export function mergeStoredChoices(stored: unknown, incoming: unknown): Record<string, unknown> {
  const previous = normalizeConciergeDraft(stored);
  const next = { ...(asRecord(incoming) ?? {}) };
  for (const key of CHOICE_KEYS) {
    if (next[key] === undefined || next[key] === null) {
      if (previous[key] !== undefined) next[key] = previous[key];
    }
  }
  if (next.extras === undefined && previous.extras !== undefined) next.extras = previous.extras;
  if (next.vehicles === undefined && previous.vehicles !== undefined) next.vehicles = previous.vehicles;
  if (next.vehicle === undefined && previous.vehicle !== undefined) next.vehicle = previous.vehicle;
  if (next.closeProtection === undefined && previous.closeProtection !== undefined) next.closeProtection = previous.closeProtection;
  return next;
}

const droppedExtras = (message: string) =>
  /\b(no|without|skip|none|remove|drop|cancel)\b.{0,40}\b(add[\s-]?ons?|extras?|champagne|chocolates?|flowers?|newspapers?|trailer)\b|\b(no add[\s-]?ons?|geen bijboekingen|zonder extras)\b/i.test(
    message,
  );

const droppedCars = (message: string) =>
  /\b(remove|clear|drop|change|different|another|other)\b.{0,30}\b(car|cars|vehicle|vehicles|auto|auto's)\b|\b(no car|without a car|geen auto)\b/i.test(message);

const droppedProtection = (message: string) =>
  /\b(no|without|none|remove|drop)\b.{0,30}\b(close protection|security|protection)\b|\bclose protection:\s*none\b/i.test(message);

type ChoiceDraft = {
  extras?: { key: string; count: number; option?: string }[];
  vehicle?: string;
  vehicles?: { key: string; count: number }[];
  closeProtection?: string;
};

/** Restore cars, add-ons, and close protection when a later turn dropped them without the visitor replacing them. */
export function keepBookingChoices<T extends ChoiceDraft>(before: T, after: T, message: string): T {
  const next: T = { ...after };
  const hadExtras = Array.isArray(before.extras) && before.extras.length > 0;
  const hasExtras = Array.isArray(after.extras) && after.extras.length > 0;
  if (hadExtras && !hasExtras && !droppedExtras(message) && !(Array.isArray(after.extras) && after.extras.length === 0 && /\b(skip|none|no extras|geen)\b/i.test(message))) {
    next.extras = before.extras;
  }
  const hadCars = Boolean(before.vehicle || (before.vehicles && before.vehicles.length > 0));
  const hasCars = Boolean(after.vehicle || (after.vehicles && after.vehicles.length > 0));
  if (hadCars && !hasCars && !droppedCars(message)) {
    if (before.vehicle) next.vehicle = before.vehicle;
    if (before.vehicles) next.vehicles = before.vehicles;
  }
  if (before.closeProtection && after.closeProtection === undefined && !droppedProtection(message)) {
    next.closeProtection = before.closeProtection;
  }
  return next;
}
