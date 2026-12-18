import "server-only";
import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { COMING_SOON_KEY, ensureTrailerVehicle, MAX_EXPECTED_LENGTH, type ComingSoon } from "@/lib/fleet/catalog";
import { cleanComingSoon, parseComingSoonForm, TRAILER_SOON_KEY } from "@/lib/fleet/coming-soon";
import { readRegisteredVehicles } from "@/lib/fleet/repository";
/** Vehicle ids, model keys, and the luggage trailer. Only rows in `vehicles` can be marked coming soon. */
export async function allowedComingSoonKeys(): Promise<Set<string>> {
  await ensureTrailerVehicle();
  const rows = await readRegisteredVehicles();
  const allowed = new Set<string>([TRAILER_SOON_KEY]);
  for (const row of rows) {
    allowed.add(row.id);
    if (row.modelKey) allowed.add(row.modelKey);
  }
  return allowed;
}

/**
 * Persist the coming-soon map. Every allowed model may be coming soon, and the quarter may be blank.
 * A successful save is HTTP 200.
 */
export async function saveComingSoonSetting(
  entries: Iterable<[string, string]>,
  adminId: string,
): Promise<{ ok: true; status: 200; soon: ComingSoon } | { ok: false; status: 400; error: "too-long"; key: string }> {
  const allowed = await allowedComingSoonKeys();
  const parsed = parseComingSoonForm(entries, allowed, MAX_EXPECTED_LENGTH);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error, key: parsed.key };

  const value = cleanComingSoon(parsed.soon, allowed);
  await db
    .insert(schema.appSettings)
    .values({ key: COMING_SOON_KEY, value, updatedBy: adminId })
    .onConflictDoUpdate({
      target: schema.appSettings.key,
      set: { value, updatedBy: adminId, updatedAt: sql`now()` },
    });
  return { ok: true, status: 200, soon: value };
}

export async function readComingSoonSetting(): Promise<ComingSoon> {
  const [row] = await db
    .select({ value: schema.appSettings.value })
    .from(schema.appSettings)
    .where(sql`${schema.appSettings.key} = ${COMING_SOON_KEY}`)
    .limit(1);
  return row ? cleanComingSoon(row.value) : {};
}
