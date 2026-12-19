/**
 * Coming-soon flags for the booking form. Pure helpers so admin save, catalogue reads, and tests share one rule.
 * A vehicle is coming soon when its row says so. The value is the optional quarter or window ("Q2 2027"); empty means no date yet.
 */

import { isTrailerVehicle } from "./vehicles.ts";

export const TRAILER_SOON_KEY = "trailer";
export const MAX_EXPECTED_LENGTH = 40;

export type ComingSoon = Record<string, string>;

export type SoonModel = { key: string; name: string; expected: string | null; bookable: boolean };

export type SoonSourceRow = {
  id: string;
  name: string;
  modelKey?: string | null;
  comingSoon?: boolean | null;
  comingSoonExpected?: string | null;
};

/** Keep every allowed key. An empty window is stored as "" so the model stays coming soon after reload. */
export function cleanComingSoon(value: unknown, allowed?: ReadonlySet<string>): ComingSoon {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const clean: ComingSoon = {};
  for (const [key, expected] of Object.entries(value as Record<string, unknown>)) {
    if (!key || (allowed && !allowed.has(key))) continue;
    if (typeof expected !== "string") continue;
    clean[key] = expected.trim().replace(/\s+/g, " ").slice(0, MAX_EXPECTED_LENGTH);
  }
  return clean;
}

export function offerIsSoon(offer: { soon?: boolean; expected?: string | null }): boolean {
  return Boolean(offer.soon) || offer.expected != null;
}

/**
 * Read the admin form. Any number of models may be coming soon, including none bookable.
 * The quarter is optional. A window that is too long is rejected.
 */
export function parseComingSoonForm(
  entries: Iterable<[string, string]>,
  allowed: ReadonlySet<string>,
  max = MAX_EXPECTED_LENGTH,
): { ok: true; soon: ComingSoon } | { ok: false; error: "too-long"; key: string } {
  const chosen: ComingSoon = {};
  const fields = new Map(entries);
  for (const key of allowed) {
    if (fields.get(`soon:${key}`) !== "on") continue;
    const expected = (fields.get(`expected:${key}`) ?? "").trim().replace(/\s+/g, " ");
    if (expected.length > max) return { ok: false, error: "too-long", key };
    chosen[key] = expected;
  }
  return { ok: true, soon: chosen };
}

/** Cards and table rows: one entry per registered passenger vehicle. The luggage trailer is an add-on. */
export function fleetSoonModels(rows: SoonSourceRow[], soon: ComingSoon = {}): SoonModel[] {
  const models: SoonModel[] = [];
  for (const row of rows) {
    if (!row.id || isTrailerVehicle(row)) continue;
    const flagged = Boolean(row.comingSoon) || row.id in soon || Boolean(row.modelKey && row.modelKey in soon);
    const expected = row.comingSoon
      ? (row.comingSoonExpected ?? "")
      : flagged
        ? (soon[row.id] ?? (row.modelKey ? soon[row.modelKey] : "") ?? "")
        : null;
    models.push({
      key: row.id,
      name: row.name,
      expected: flagged ? expected : null,
      bookable: !flagged,
    });
  }
  return models;
}

type SoonStatusRow = SoonSourceRow & { status?: string | null };

/** Coming-soon map derived from vehicle rows, keyed by row id. A model key is included only when no unit of that model is bookable. */
export function comingSoonFromRows(rows: SoonStatusRow[]): ComingSoon {
  const soon: ComingSoon = {};
  const bookableModels = new Set<string>();
  for (const row of rows) {
    if (!row.id || isTrailerVehicle(row) || !row.comingSoon) {
      if (row.id && !isTrailerVehicle(row) && (row.status == null || row.status === "available") && !row.comingSoon) {
        bookableModels.add(row.modelKey?.trim() || row.id);
      }
      continue;
    }
    soon[row.id] = row.comingSoonExpected?.trim() ?? "";
  }
  for (const row of rows) {
    if (!row.comingSoon || isTrailerVehicle(row)) continue;
    const model = row.modelKey?.trim();
    if (model && !bookableModels.has(model)) soon[model] = row.comingSoonExpected?.trim() ?? "";
  }
  return soon;
}
