/**
 * Booking intent from a mistyped message. Exact words ("book", "booking", "reserve") stay with the
 * existing trigger. This only catches typos, so a real "how do I book?" question is unchanged.
 *
 * Clear typos (a known alias, or one edit away from a booking word) start the booking flow.
 * Two edits, still sharing the start of the word, is only a guess: ask before leaving the FAQ.
 */

const EXACT_BOOKING =
  /\b(?:book|booking|boek|boeking|boeken|reserve|reservation|reservations|reserveer|reservering)\b/i;

/** Spellings that mean a booking even though they are not one edit from every target. */
const ALIASES = new Set(["bookn", "bok", "boking", "reserv", "chauffer", "trasfer", "riden", "rid"]);

const TARGETS = ["book", "booking", "boek", "boeking", "boeken", "reserve", "reservation", "ride", "transfer", "chauffeur"];

const wordsOf = (message: string) =>
  message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3);

/** Insert, delete, substitute, or an adjacent swap counts as one edit. */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

function closest(word: string): number {
  let best = Number.POSITIVE_INFINITY;
  for (const target of TARGETS) {
    if (Math.abs(word.length - target.length) > 2) continue;
    const distance = editDistance(word, target);
    if (distance < best) best = distance;
    if (best === 0) return 0;
  }
  return best;
}

/**
 * "book" — a clear booking typo; start the booking flow.
 * "maybe" — close, but not certain; ask before answering with the FAQ.
 * null — not a booking typo (exact booking words are also null; the normal trigger handles those).
 */
export function fuzzyBookingIntent(message: string): "book" | "maybe" | null {
  if (EXACT_BOOKING.test(message)) return null;
  let borderline = false;
  for (const word of wordsOf(message)) {
    if (ALIASES.has(word)) return "book";
    const plural = TARGETS.some((target) => word === `${target}s` || word === `${target}es`);
    const distance = closest(word);
    // Distance 0 is the word itself ("ride", "transfer"), which is not a typo.
    if (!plural && distance === 1) return "book";
    if (distance === 2 && word.length >= 4 && TARGETS.some((target) => word.startsWith(target.slice(0, 2)))) {
      borderline = true;
    }
  }
  return borderline ? "maybe" : null;
}
