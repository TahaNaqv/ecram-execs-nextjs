/** Detects PostgreSQL error 42703 ("column ... does not exist") when migration 0044 has not been applied yet. */
export function isMissingColumnError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 5) return false;
  const e = error as { code?: string; message?: string; cause?: unknown };
  if (e.code === "42703") return true;
  if (typeof e.message === "string" && /column .* does not exist/i.test(e.message)) return true;
  return isMissingColumnError(e.cause, depth + 1);
}
