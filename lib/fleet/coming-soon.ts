/**
 * Coming-soon flags for the booking form. Pure helpers so admin save, catalogue reads, and tests share one rule.
 * A key present in the map is coming soon. The value is the optional quarter or window ("Q2 2027"); empty means no date yet.
 */

export const TRAILER_SOON_KEY = "trailer";
export const MAX_EXPECTED_LENGTH = 40;

export type ComingSoon = Record<string, string>;

export type SoonModel = { key: string; name: string; expected: string | null; bookable: boolean };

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

/** Cards for Fleet Overview: every registered vehicle, including the luggage trailer. */
export function fleetSoonModels(
  rows: { id: string; name: string; modelKey?: string | null }[],
  soon: ComingSoon,
): SoonModel[] {
  const models: SoonModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.modelKey?.trim() || row.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const flagged = key in soon || row.id in soon;
    models.push({
      key,
      name: row.name,
      expected: flagged ? (key in soon ? soon[key] : soon[row.id]) : null,
      bookable: !flagged,
    });
  }
  return models;
}
