import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { cleanComingSoon, parseComingSoonForm, TRAILER_SOON_KEY } from "../lib/fleet/coming-soon.ts";

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
const TEST_ID = "fleet_test_persist";

test("coming soon, trailer status, delete, and rename persist in PostgreSQL", { skip: !url }, async () => {
  const sql = postgres(url!, { max: 1, ssl: url!.includes("localhost") ? false : "require" });
  const snapshot = {
    comingSoon: null as unknown,
    hadComingSoon: false,
    trailer: null as { id: string; name: string; status: string; listed: boolean } | null,
  };

  try {
    const [setting] = await sql`select value from app_settings where key = 'coming_soon'`;
    snapshot.hadComingSoon = Boolean(setting);
    snapshot.comingSoon = setting?.value ?? null;

    await sql`
      insert into vehicles (id, name, model_key, status, listed, seats, luggage)
      values (${TRAILER_SOON_KEY}, 'Luggage trailer', ${TRAILER_SOON_KEY}, 'available', true, 0, 15)
      on conflict (id) do nothing`;
    const [trailer] = await sql<{ id: string; name: string; status: string; listed: boolean }[]>`
      select id, name, status, listed from vehicles where id = ${TRAILER_SOON_KEY}`;
    snapshot.trailer = trailer ?? null;

    const rows = await sql<{ id: string; model_key: string | null }[]>`select id, model_key from vehicles`;
    const allowed = new Set<string>([TRAILER_SOON_KEY, TEST_ID]);
    for (const row of rows) {
      allowed.add(row.id);
      if (row.model_key) allowed.add(row.model_key);
    }

    await sql`
      insert into vehicles (id, name, model_key, status, listed, seats, luggage)
      values (${TEST_ID}, 'Fleet Test Persist', null, 'available', true, 4, 2)
      on conflict (id) do update set name = excluded.name, listed = true, status = 'available'`;

    const entries: [string, string][] = [...allowed].flatMap((key) => [
      [`soon:${key}`, "on"],
      [`expected:${key}`, key === TRAILER_SOON_KEY ? "Q4 2027" : ""],
    ]);
    const parsed = parseComingSoonForm(entries, allowed);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const httpStatus = parsed.ok ? 200 : 400;
    assert.equal(httpStatus, 200);

    const stored = cleanComingSoon(parsed.soon, allowed);
    await sql`
      insert into app_settings (key, value)
      values ('coming_soon', ${sql.json(stored)})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;

    const [reloaded] = await sql`select value from app_settings where key = 'coming_soon'`;
    const again = cleanComingSoon(reloaded.value);
    for (const key of allowed) assert.equal(key in again, true, `${key} stayed coming soon after reload`);
    assert.equal(again[TRAILER_SOON_KEY], "Q4 2027");

    await sql`update vehicles set status = 'unavailable', updated_at = now() where id = ${TRAILER_SOON_KEY}`;
    const [trailerAfter] = await sql`select status from vehicles where id = ${TRAILER_SOON_KEY}`;
    assert.equal(trailerAfter.status, "unavailable");

    const bookingBefore = await sql`
      select id, name from vehicles
      where id <> ${TRAILER_SOON_KEY} and coalesce(model_key, '') <> ${TRAILER_SOON_KEY}`;
    assert.equal(bookingBefore.some((row) => row.id === TEST_ID), true);

    await sql`delete from vehicles where id = ${TEST_ID}`;
    const adminAfterDelete = await sql`select id from vehicles where id = ${TEST_ID}`;
    const bookingAfterDelete = await sql`select id from vehicles where id = ${TEST_ID}`;
    assert.equal(adminAfterDelete.length, 0);
    assert.equal(bookingAfterDelete.length, 0);

    await sql`
      insert into vehicles (id, name, status, listed, seats, luggage)
      values (${TEST_ID}, 'Fleet Test Persist', 'available', true, 4, 2)`;
    await sql`update vehicles set name = 'Fleet Test Renamed', updated_at = now() where id = ${TEST_ID}`;
    const [renamed] = await sql`select name from vehicles where id = ${TEST_ID}`;
    const bookingRenamed = await sql`select name from vehicles where id = ${TEST_ID}`;
    assert.equal(renamed.name, "Fleet Test Renamed");
    assert.equal(bookingRenamed[0]?.name, "Fleet Test Renamed");
  } finally {
    await sql`delete from vehicles where id = ${TEST_ID}`.catch(() => undefined);
    if (snapshot.trailer) {
      await sql`
        update vehicles
        set name = ${snapshot.trailer.name}, status = ${snapshot.trailer.status}, listed = ${snapshot.trailer.listed}, updated_at = now()
        where id = ${TRAILER_SOON_KEY}`.catch(() => undefined);
    }
    if (snapshot.hadComingSoon) {
      await sql`
        update app_settings set value = ${sql.json(snapshot.comingSoon as never)}, updated_at = now()
        where key = 'coming_soon'`.catch(() => undefined);
    } else {
      await sql`delete from app_settings where key = 'coming_soon'`.catch(() => undefined);
    }
    await sql.end();
  }
});
