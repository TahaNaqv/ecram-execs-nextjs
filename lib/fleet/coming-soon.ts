/**
 * Coming-soon flags for the booking form. Pure helpers so admin save, catalogue reads, and tests share one rule.
 * A vehicle is coming soon when its row says so. The value is the optional quarter or window ("Q2 2027"); empty means no date yet.
 */

import { fleetModelKey, isTrailerVehicle } from "./vehicles.ts";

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

/**
 * Coming-soon map derived from vehicle rows, keyed by row id. A model key (fleetModelKey: a printed model, or the car a
 * duplicate was copied from) is included only when no unit of that model is bookable, and then the first car's own id too:
 * a bookable copy keeps its model on the booking form while the first car waits (20 Dec 2026).
 */
export function comingSoonFromRows(rows: SoonStatusRow[]): ComingSoon {
  const soon: ComingSoon = {};
  const bookableModels = new Set<string>();
  for (const row of rows) {
    if (!row.id || isTrailerVehicle(row) || row.comingSoon) continue;
    if (row.status == null || row.status === "available") bookableModels.add(fleetModelKey(row));
  }
  for (const row of rows) {
    if (!row.id || isTrailerVehicle(row) || !row.comingSoon) continue;
    const expected = row.comingSoonExpected?.trim() ?? "";
    const group = fleetModelKey(row);
    if (!(row.id === group && bookableModels.has(group))) soon[row.id] = expected;
    if (!bookableModels.has(group)) soon[group] = expected;
    const raw = row.modelKey?.trim();
    if (raw && raw !== group && !bookableModels.has(raw)) soon[raw] = expected;
  }
  return soon;
}

/**
 * The client's order within one availability window (Dec 2026): Audi A6 Sportback, Hongqi (Q1); Lyriq, Escalade IQ, Range Rover,
 * VLE 300 (Q2); eSprinter (Q3); E-Class EQ (Q4). Matched on the name so a second car of a model sorts with the first.
 */
const FLEET_NAME_ORDER = [/a6 sportback|e-?tron/i, /hongqi/i, /lyriq/i, /escalade/i, /range rover/i, /vle/i, /sprinter/i, /e-class/i];

/** "Q2 2027" as a number that sorts by time; anything else (no date yet, free text) after every dated window. */
export function expectedRank(expected: string | null | undefined): number {
  const match = /\bQ([1-4])\s*[-/]?\s*(20\d{2})\b/i.exec(expected ?? "");
  return match ? Number(match[2]) * 4 + Number(match[1]) : Number.POSITIVE_INFINITY;
}

/**
 * The order of the fleet page and the booking form (the client, Dec 2026): available now first, then by expected quarter
 * (Q1 → Q4), then the client's own order of the models, then by name.
 */
export function compareFleetOffers(
  a: { name: string; soon?: boolean; expected?: string | null },
  b: { name: string; soon?: boolean; expected?: string | null },
): number {
  const soonA = offerIsSoon(a);
  const soonB = offerIsSoon(b);
  if (soonA !== soonB) return soonA ? 1 : -1;
  if (soonA) {
    const byWindow = expectedRank(a.expected) - expectedRank(b.expected);
    if (byWindow !== 0 && Number.isFinite(byWindow)) return byWindow;
    if (!Number.isFinite(expectedRank(a.expected)) !== !Number.isFinite(expectedRank(b.expected))) {
      return Number.isFinite(expectedRank(a.expected)) ? -1 : 1;
    }
  }
  const place = (name: string) => {
    const index = FLEET_NAME_ORDER.findIndex((pattern) => pattern.test(name));
    return index === -1 ? FLEET_NAME_ORDER.length : index;
  };
  return place(a.name) - place(b.name) || a.name.localeCompare(b.name);
}
