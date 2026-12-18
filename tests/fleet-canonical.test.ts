import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { fleetSoonModels } from "../lib/fleet/coming-soon.ts";
import { bookableVehicles } from "../lib/fleet/bookable.ts";
import { modelTally } from "../lib/fleet/tally.ts";

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
const TEST_ID = "fleet_canonical_sync";
const origin = process.env.CONCIERGE_TEST_URL ?? "http://localhost:3000";

type Row = { id: string; name: string; model_key: string | null; status: string };
type Offer = { key: string; name: string; soon?: boolean; expected?: string | null };

function registerKey(row: Row): string {
  return row.model_key?.trim() || row.id;
}

function carKeys(rows: Row[]): string[] {
  return [...new Set(rows.filter((row) => row.id !== "trailer" && row.model_key !== "trailer").map(registerKey))].sort();
}

function overviewKeys(rows: Row[], soon: Record<string, string>): string[] {
  return fleetSoonModels(
    rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key })),
    soon,
  )
    .map((model) => model.key)
    .sort();
}

async function rates(): Promise<{ vehicles: Offer[]; comingSoon: Record<string, string> }> {
  const response = await fetch(`${origin}/api/vehicles/rates`, { cache: "no-store" });
  assert.equal(response.ok, true);
  const body = (await response.json()) as { vehicles?: Offer[]; comingSoon?: Record<string, string> };
  return { vehicles: body.vehicles ?? [], comingSoon: body.comingSoon ?? {} };
}

async function waitForRates(match: (live: Offer[]) => boolean): Promise<Offer[]> {
  let last: Offer[] = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    const live = await rates();
    last = live.vehicles;
    if (match(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return last;
}

test("admin, fleet overview, booking, and concierge share one vehicle list", { skip: !url }, async () => {
  const sql = postgres(url!, { max: 1, ssl: url!.includes("localhost") ? false : "require" });
  const [setting] = await sql<{ value: unknown }[]>`select value from app_settings where key = 'coming_soon'`;
  const snapshot = setting?.value ?? null;
  const hadSetting = Boolean(setting);
  const readRows = () => sql<Row[]>`select id, name, model_key, status from vehicles order by id`;
  const soonOf = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};

  try {
    await sql`
      insert into vehicles (id, name, status, listed, seats, luggage)
      values (${TEST_ID}, 'Canonical Sync Car', 'available', true, 4, 2)
      on conflict (id) do update set name = excluded.name, status = 'available', listed = true`;

    let rows = await readRows();
    const baselineSoon = soonOf(snapshot);
    assert.deepEqual(overviewKeys(rows, baselineSoon).filter((key) => key !== "trailer"), carKeys(rows));
    assert.equal(overviewKeys(rows, baselineSoon).includes("trailer"), true);
    assert.equal(
      overviewKeys(rows, baselineSoon).includes("mercedes_e_class_electric") &&
        !rows.some((row) => row.id === "mercedes_e_class_electric" || row.model_key === "mercedes_e_class_electric"),
      false,
    );
    assert.equal(
      modelTally(rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key, status: row.status }))).some(
        (entry) => entry.key === "mercedes_e_class_electric",
      ),
      false,
    );

    let live = await waitForRates((offers) => offers.some((offer) => offer.key === TEST_ID && offer.name === "Canonical Sync Car"));
    assert.deepEqual(live.map((offer) => offer.key).sort(), carKeys(rows));
    const vle = rows.find((row) => row.id === "mercedes_vle_300" || row.model_key === "mercedes_vle_300");
    if (vle) assert.equal(live.some((offer) => offer.key === "mercedes_vle_300"), true);
    assert.equal(live.some((offer) => offer.key === "mercedes_e_class_electric"), false);

    await sql`update vehicles set name = 'Canonical Sync Renamed', updated_at = now() where id = ${TEST_ID}`;
    rows = await readRows();
    assert.equal(
      fleetSoonModels(
        rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key })),
        baselineSoon,
      ).find((model) => model.key === TEST_ID)?.name,
      "Canonical Sync Renamed",
    );
    live = await waitForRates((offers) => offers.find((offer) => offer.key === TEST_ID)?.name === "Canonical Sync Renamed");
    assert.equal(live.find((offer) => offer.key === TEST_ID)?.name, "Canonical Sync Renamed");

    const soon = { ...baselineSoon, [TEST_ID]: "Q3 2027" };
    await sql`
      insert into app_settings (key, value)
      values ('coming_soon', ${sql.json(soon)})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
    const overviewSoon = fleetSoonModels(
      rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key })),
      soon,
    ).find((model) => model.key === TEST_ID);
    assert.equal(overviewSoon?.bookable, false);
    assert.equal(overviewSoon?.expected, "Q3 2027");
    live = await waitForRates((offers) => offers.find((offer) => offer.key === TEST_ID)?.soon === true);
    const offered = live.find((offer) => offer.key === TEST_ID);
    assert.equal(offered?.soon, true);
    assert.equal(offered?.expected, "Q3 2027");
    assert.equal(bookableVehicles(live).some((offer) => offer.key === TEST_ID), false);
    assert.deepEqual(live.map((offer) => offer.key).sort(), carKeys(rows));

    await sql`delete from vehicles where id = ${TEST_ID}`;
    rows = await readRows();
    assert.equal(rows.some((row) => row.id === TEST_ID), false);
    assert.equal(overviewKeys(rows, soon).includes(TEST_ID), false);
    live = await waitForRates((offers) => !offers.some((offer) => offer.key === TEST_ID));
    assert.equal(live.some((offer) => offer.key === TEST_ID), false);
    assert.deepEqual(live.map((offer) => offer.key).sort(), carKeys(rows));
    assert.equal(bookableVehicles(live).every((offer) => live.some((item) => item.key === offer.key)), true);
  } finally {
    await sql`delete from vehicles where id = ${TEST_ID}`.catch(() => undefined);
    if (hadSetting) {
      await sql`update app_settings set value = ${sql.json(snapshot as never)}, updated_at = now() where key = 'coming_soon'`.catch(() => undefined);
    } else {
      await sql`delete from app_settings where key = 'coming_soon'`.catch(() => undefined);
    }
    await sql.end({ timeout: 5 });
  }
});
