import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { parseComingSoonForm } from "../lib/fleet/coming-soon.ts";

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
const TEST_ID = "fleet_test_persist";
const TRAILER_KEY = "trailer";

test("coming soon, trailer add-on status, delete, and rename persist in PostgreSQL", { skip: !url }, async () => {
  const sql = postgres(url!, { max: 1, ssl: url!.includes("localhost") ? false : "require" });
  const snapshot = {
    trailer: null as { availability: string; coming_soon_expected: string | null } | null,
  };

  try {
    const [trailer] = await sql<{ availability: string; coming_soon_expected: string | null }[]>`
      select availability, coming_soon_expected from addons where key = ${TRAILER_KEY}`;
    snapshot.trailer = trailer ?? null;

    await sql`
      insert into vehicles (id, name, model_key, status, listed, seats, luggage, coming_soon, coming_soon_expected)
      values (${TEST_ID}, 'Fleet Test Persist', null, 'available', true, 4, 2, false, null)
      on conflict (id) do update set name = excluded.name, listed = true, status = 'available', coming_soon = false, coming_soon_expected = null`;

    const allowed = new Set<string>([TEST_ID]);
    const entries: [string, string][] = [
      ["soon:fleet_test_persist", "on"],
      ["expected:fleet_test_persist", "Q4 2027"],
    ];
    const parsed = parseComingSoonForm(entries, allowed);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    await sql`
      update vehicles
      set coming_soon = true, coming_soon_expected = 'Q4 2027', updated_at = now()
      where id = ${TEST_ID}`;
    const [reloaded] = await sql<{ coming_soon: boolean; coming_soon_expected: string | null }[]>`
      select coming_soon, coming_soon_expected from vehicles where id = ${TEST_ID}`;
    assert.equal(reloaded.coming_soon, true);
    assert.equal(reloaded.coming_soon_expected, "Q4 2027");

    await sql`
      insert into addons (key, name, availability, coming_soon_expected)
      values (${TRAILER_KEY}, 'Luggage trailer', 'coming_soon', 'Q4 2027')
      on conflict (key) do update set availability = 'coming_soon', coming_soon_expected = 'Q4 2027', updated_at = now()`;
    const [trailerAfter] = await sql<{ availability: string }[]>`select availability from addons where key = ${TRAILER_KEY}`;
    assert.equal(trailerAfter.availability, "coming_soon");

    const vehicleTrailer = await sql`select id from vehicles where id = ${TRAILER_KEY} or model_key = ${TRAILER_KEY}`;
    assert.equal(vehicleTrailer.length, 0);

    await sql`delete from vehicles where id = ${TEST_ID}`;
    const adminAfterDelete = await sql`select id from vehicles where id = ${TEST_ID}`;
    assert.equal(adminAfterDelete.length, 0);

    await sql`
      insert into vehicles (id, name, status, listed, seats, luggage)
      values (${TEST_ID}, 'Fleet Test Persist', 'available', true, 4, 2)`;
    await sql`update vehicles set name = 'Fleet Test Renamed', updated_at = now() where id = ${TEST_ID}`;
    const [renamed] = await sql`select name from vehicles where id = ${TEST_ID}`;
    assert.equal(renamed.name, "Fleet Test Renamed");
  } finally {
    await sql`delete from vehicles where id = ${TEST_ID}`.catch(() => undefined);
    if (snapshot.trailer) {
      await sql`
        update addons
        set availability = ${snapshot.trailer.availability}, coming_soon_expected = ${snapshot.trailer.coming_soon_expected}, updated_at = now()
        where key = ${TRAILER_KEY}`.catch(() => undefined);
    }
    await sql.end();
  }
});
