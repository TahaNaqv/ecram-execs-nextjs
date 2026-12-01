/**
 * Stops on the way (stopovers). Each has a place and the minutes the chauffeur waits there. They are stored as two
 * arrays of the same length: `destinations` (the places) and `destination_waits` (the minutes), so everything that
 * only needs the places keeps working. A request made before waiting times existed has no waits: read as none.
 */
export const MAX_STOPS = 5;

/** Longest stop wait offered in the UI (minutes). */
export const MAX_STOP_WAIT = 180;

/**
 * Longer wait tiers after the included pickup waiting from Settings.
 * The included amount itself is injected by {@link stopWaitOptions}.
 */
const STOP_WAIT_TIERS = [30, 45, 60, 90, 120, 180] as const;

/** Classic static list kept for reading older bookings / admin free-text stops. */
const LEGACY_STOP_WAITS = [0, 15, 30, 45, 60, 90, 120, 180] as const;

/** Common Settings included-waiting values so URL/deep-link waits still parse when the live setting differs. */
const COMMON_INCLUDED = [5, 10, 15, 20, 25, 30, 45, 60] as const;

/**
 * Wait options for a stop dropdown: none, the Settings included waiting time (when &gt; 0),
 * then standard longer tiers above that included amount.
 *
 * Example: includedWaitingMinutes = 20 → [0, 20, 30, 45, 60, 90, 120, 180]
 */
export function stopWaitOptions(includedWaitingMinutes = 15): number[] {
  const included = Math.max(0, Math.min(MAX_STOP_WAIT, Math.round(Number(includedWaitingMinutes) || 0)));
  const options = new Set<number>([0]);
  if (included > 0) options.add(included);
  for (const tier of STOP_WAIT_TIERS) {
    if (tier > included) options.add(tier);
  }
  // When included is 0, still offer the usual longer tiers so a stop can wait.
  if (included === 0) {
    for (const tier of STOP_WAIT_TIERS) options.add(tier);
  }
  return [...options].sort((a, b) => a - b);
}

/**
 * Default option list (15 min included). Prefer {@link stopWaitOptions} with live Settings.
 * Kept as a mutable-looking constant for call sites that have not yet been passed a setting.
 */
export const STOP_WAITS: readonly number[] = stopWaitOptions(15);

/**
 * Coerce a submitted wait to an allowed value. Prefer the live included-waiting list; also accept
 * legacy tiers so older bookings and admin free-text "Place | 15" lines still parse.
 */
export const asWait = (value: unknown, includedWaitingMinutes = 15): number => {
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  if (minutes > MAX_STOP_WAIT) return 0;
  const allowed = new Set<number>([...stopWaitOptions(includedWaitingMinutes), ...LEGACY_STOP_WAITS, ...STOP_WAIT_TIERS]);
  for (const included of COMMON_INCLUDED) {
    for (const option of stopWaitOptions(included)) allowed.add(option);
  }
  return allowed.has(minutes) ? minutes : 0;
};

/** The stops of a submitted form, in order: each place with its wait. A stop with no place is dropped, and its wait with it. */
export function readStops(formData: FormData, includedWaitingMinutes = 15) {
  const places = formData.getAll("destinations");
  const waits = formData.getAll("destinationWaits");
  const stops = places
    .map((place, i) => ({ place: String(place).trim().slice(0, 200), wait: asWait(waits[i], includedWaitingMinutes) }))
    .filter((stop) => stop.place)
    .slice(0, MAX_STOPS);
  return { destinations: stops.map((s) => s.place), destinationWaits: stops.map((s) => s.wait) };
}

/** The stored arrays as one list. */
export const stopsWithWaits = (destinations: string[] | null, waits: number[] | null, includedWaitingMinutes = 15) =>
  (destinations ?? []).map((place, i) => ({ place, wait: asWait(waits?.[i], includedWaitingMinutes) }));
