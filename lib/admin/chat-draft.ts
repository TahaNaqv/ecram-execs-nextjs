import { displayVehicleName, vehicleByKey } from "@/lib/fleet/vehicles";
import { closeProtectionLineLabel, isCloseProtectionTier } from "@/lib/pricing/close-protection";
import { EXTRA_KEYS, extraName, type ExtraKey, type ExtraNames } from "@/lib/pricing/extras";

const EXTRA_KEY_SET = new Set<string>(EXTRA_KEYS);
const HIDDEN_KEYS = new Set(["addOns", "selectedExtras", "cars", "selectedVehicles", "car", "selectedVehicle", "Car", "vehicle", "extras", "vehicles", "closeProtection"]);

type DraftCopy = {
  empty: string;
  advise: string;
  names: ExtraNames & { closeProtectionNone?: string };
};

function textOf(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed && trimmed !== "[object Object]" ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function named(value: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const text = textOf(value[key]);
    if (text) return text;
  }
  return null;
}

function quantityOf(value: Record<string, unknown>): number | null {
  const raw = value.quantity ?? value.qty ?? value.count;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

function withCount(label: string, count: number | null): string {
  return count && count > 1 ? `${count} × ${label}` : label;
}

function vehicleLabel(value: unknown): string | null {
  if (typeof value === "string") {
    const key = value.trim();
    if (!key) return null;
    if (key === "advise") return null;
    const known = vehicleByKey(key);
    return known ? displayVehicleName(known.name) : key;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const label = named(record, ["name", "model", "title", "label"]) ?? (typeof record.key === "string" || typeof record.id === "string" ? vehicleLabel(record.key ?? record.id) : null);
  return label ? withCount(label, quantityOf(record)) : null;
}

function extraLabel(value: unknown, names: ExtraNames): string | null {
  if (typeof value === "string") {
    const key = value.trim();
    if (!key) return null;
    return EXTRA_KEY_SET.has(key) ? extraName(names, { key: key as ExtraKey }) : key;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const key = typeof record.key === "string" ? record.key : typeof record.id === "string" ? record.id : "";
  const option = typeof record.option === "string" ? record.option : undefined;
  const label =
    named(record, ["name", "title", "label"]) ??
    (EXTRA_KEY_SET.has(key) ? extraName(names, { key: key as ExtraKey, option }) : textOf(key));
  return label ? withCount(label, quantityOf(record)) : null;
}

function objectLabel(value: Record<string, unknown>): string | null {
  return named(value, ["name", "title", "label", "model", "place", "value"]);
}

function listLabel(items: unknown[], format: (item: unknown) => string | null, empty: string, joiner: string): string {
  if (items.length === 0) return empty;
  const labels = items.map(format).filter((label): label is string => Boolean(label));
  return labels.length > 0 ? labels.join(joiner) : empty;
}

function usable(value: unknown): boolean {
  if (value == null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function firstPresent(source: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (usable(source[key])) return source[key];
  }
  return undefined;
}

function protectionLabel(value: unknown, copy: DraftCopy): string | null {
  if (value == null || value === "" || value === "none" || value === false) return null;
  if (isCloseProtectionTier(value)) return closeProtectionLineLabel(value, copy.names);
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "object") return objectLabel(value as Record<string, unknown>);
  return null;
}

/** Add-ons from every stored alias, plus close protection when a package was chosen. */
export function formatChatAddOns(source: Record<string, unknown>, copy: DraftCopy): string {
  const raw = firstPresent(source, ["addOns", "extras", "selectedExtras"]);
  const items = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const labels = items.map((item) => extraLabel(item, copy.names)).filter((label): label is string => Boolean(label));
  const protection = protectionLabel(source.closeProtection, copy);
  if (protection) labels.push(protection);
  return labels.length > 0 ? labels.join(", ") : copy.empty;
}

/** Cars from every stored alias. `NA` only when no car was recorded. */
export function formatChatCars(source: Record<string, unknown>, copy: DraftCopy): string {
  const raw = firstPresent(source, ["vehicles", "cars", "selectedVehicles", "car", "selectedVehicle", "Car", "vehicle"]);
  if (raw === "advise" || source.vehicle === "advise") {
    const listed = Array.isArray(raw) ? raw : [];
    if (listed.length === 0) return copy.advise;
  }
  const items = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const labels = items.map(vehicleLabel).filter((label): label is string => Boolean(label));
  if (labels.length > 0) return labels.join(", ");
  if (source.vehicle === "advise" || source.car === "advise" || source.selectedVehicle === "advise") return copy.advise;
  return copy.empty;
}

/** One recorded booking field, as plain text. Empty values and nested objects never render blank or as `[object Object]`. */
export function formatChatDraftValue(key: string, value: unknown, copy: DraftCopy): string {
  if (key === "extras" || key === "addOns") return formatChatAddOns({ extras: value }, copy);
  if (key === "vehicles") return formatChatCars({ vehicles: value }, copy);

  if (value == null) return copy.empty;
  if (typeof value === "string" && value.trim() === "") return copy.empty;

  if (key === "vehicle") {
    if (value === "advise") return copy.advise;
    return vehicleLabel(value) ?? copy.empty;
  }

  if (key === "closeProtection") {
    if (value === "none") return copy.names.closeProtectionNone ?? copy.empty;
    if (isCloseProtectionTier(value)) return closeProtectionLineLabel(value, copy.names);
  }

  if (key === "stops" && Array.isArray(value)) {
    return listLabel(
      value,
      (item) => {
        if (!item || typeof item !== "object") return textOf(item);
        const record = item as { place?: unknown; wait?: unknown };
        const place = textOf(record.place);
        if (!place) return objectLabel(item as Record<string, unknown>);
        return typeof record.wait === "number" && record.wait > 0 ? `${place} (${record.wait} min)` : place;
      },
      copy.empty,
      "\n",
    );
  }

  if (Array.isArray(value)) {
    return listLabel(
      value,
      (item) => {
        if (item == null) return null;
        if (typeof item === "object") return objectLabel(item as Record<string, unknown>);
        return textOf(item);
      },
      copy.empty,
      ", ",
    );
  }

  if (typeof value === "object") return objectLabel(value as Record<string, unknown>) ?? copy.empty;

  return textOf(value) ?? (typeof value === "boolean" ? String(value) : copy.empty);
}

export type ChatBookingSnapshot = {
  service: string;
  collection: string | null;
  destination: string | null;
  destinations: string[] | null;
  pickupAt: string | null;
  durationHours: number | null;
  passengers: number | null;
  luggage: number | null;
  handLuggage: number | null;
  flightNumber: string | null;
  vehicle: string | null;
  vehicleCount: number;
  vehicles: { key: string; count: number }[] | null;
  extras: { key: string; count: number; option?: string }[] | null;
  name: string;
  email: string;
  phone: string;
  notes: string | null;
  passengerName: string | null;
  passengerPhone: string | null;
  entity: string | null;
  entityKvk: string | null;
};

function recordedDraft(draft: Record<string, unknown> | null | undefined): draft is Record<string, unknown> {
  return Boolean(draft && Object.keys(draft).length > 0);
}

/** The booking fields saved on the request, shaped like the chat draft the sidebar already formats. */
export function draftFromBookingRequest(request: ChatBookingSnapshot): Record<string, unknown> {
  const draft: Record<string, unknown> = {
    mode: request.service === "hourly" ? "hourly" : "oneway",
    name: request.name,
    email: request.email,
    phone: request.phone,
  };
  if (request.collection) draft.from = request.collection;
  if (request.destination) draft.to = request.destination;
  if (request.destinations && request.destinations.length > 0) draft.stops = request.destinations;
  if (request.pickupAt) draft.at = request.pickupAt;
  if (request.durationHours != null) draft.hours = request.durationHours;
  if (request.passengers != null) draft.passengers = request.passengers;
  if (request.luggage != null) draft.bags = request.luggage;
  if (request.handLuggage != null) draft.small = request.handLuggage;
  if (request.flightNumber) draft.flight = request.flightNumber;
  if (request.vehicles && request.vehicles.length > 0) draft.vehicles = request.vehicles;
  else if (request.vehicle) draft.vehicles = [{ key: request.vehicle, count: request.vehicleCount || 1 }];
  if (request.vehicle) draft.vehicle = request.vehicle;
  draft.extras = request.extras ?? [];
  if (request.notes) draft.notes = request.notes;
  if (request.passengerName) draft.passengerName = request.passengerName;
  if (request.passengerPhone) draft.passengerPhone = request.passengerPhone;
  if (request.entity) {
    draft.purpose = "business";
    draft.company = request.entity;
    if (request.entityKvk) draft.kvk = request.entityKvk;
  }
  return draft;
}

/** The chat's own snapshot, or the linked request when submission left the chat copy empty. */
export function notedChatDraft(
  draft: Record<string, unknown> | null | undefined,
  request: ChatBookingSnapshot | null | undefined,
): Record<string, unknown> | null {
  if (recordedDraft(draft)) return draft;
  if (request) return draftFromBookingRequest(request);
  return draft ?? null;
}

/** Recorded fields, with add-ons and cars read from every alias the chat may have stored. */
export function chatDraftEntries(draft: Record<string, unknown> | null | undefined): [string, unknown][] {
  const source = draft ?? {};
  const entries = Object.entries(source).filter(([key]) => !HIDDEN_KEYS.has(key));
  if (Object.keys(source).length === 0) return [];
  entries.push(["vehicles", source]);
  entries.push(["extras", source]);
  return entries;
}
