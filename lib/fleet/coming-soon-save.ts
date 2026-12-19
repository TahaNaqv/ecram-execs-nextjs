import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { MAX_EXPECTED_LENGTH, type ComingSoon } from "@/lib/fleet/catalog";
import { comingSoonFromRows, parseComingSoonForm } from "@/lib/fleet/coming-soon";
import { readRegisteredVehicles } from "@/lib/fleet/repository";
import { isTrailerVehicle } from "@/lib/fleet/vehicles";

/** Vehicle ids only. Coming soon is stored on the vehicles row, not in a side map. */
export async function allowedComingSoonKeys(): Promise<Set<string>> {
  const rows = await readRegisteredVehicles();
  const allowed = new Set<string>();
  for (const row of rows) {
    if (isTrailerVehicle(row)) continue;
    allowed.add(row.id);
  }
  return allowed;
}

/**
 * Persist bookable / coming soon and the optional quarter on each vehicle row.
 * A successful save is HTTP 200.
 */
export async function saveComingSoonSetting(
  entries: Iterable<[string, string]>,
  _adminId: string,
): Promise<{ ok: true; status: 200; soon: ComingSoon } | { ok: false; status: 400; error: "too-long"; key: string }> {
  const allowed = await allowedComingSoonKeys();
  const parsed = parseComingSoonForm(entries, allowed, MAX_EXPECTED_LENGTH);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error, key: parsed.key };

  const rows = await readRegisteredVehicles();
  await db.transaction(async (tx) => {
    for (const row of rows) {
      if (!allowed.has(row.id)) continue;
      const soon = row.id in parsed.soon;
      await tx
        .update(schema.vehicles)
        .set({
          comingSoon: soon,
          comingSoonExpected: soon ? parsed.soon[row.id] || null : null,
          updatedAt: new Date(),
        })
        .where(eq(schema.vehicles.id, row.id));
    }
  });

  const saved = await readRegisteredVehicles();
  return { ok: true, status: 200, soon: comingSoonFromRows(saved) };
}

export async function readComingSoonSetting(): Promise<ComingSoon> {
  return comingSoonFromRows(await readRegisteredVehicles());
}
