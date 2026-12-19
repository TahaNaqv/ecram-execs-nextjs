import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { fleetSoonModels } from "../lib/fleet/coming-soon.ts";
import { bookableVehicles } from "../lib/fleet/bookable.ts";
import { modelTally } from "../lib/fleet/tally.ts";

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
const TEST_ID = "fleet_canonical_sync";
const origin = process.env.CONCIERGE_TEST_URL ?? "http://localhost:3000";

type Row = { id: string; name: string; model_key: string | null; status: string; coming_soon: boolean; coming_soon_expected: string | null };
type Offer = { key: string; name: string; soon?: boolean; expected?: string | null };

function registerKey(row: Row): string {
  return row.model_key?.trim() || row.id;
}

function carKeys(rows: Row[]): string[] {
  return [...new Set(rows.filter((row) => row.id !== "trailer" && row.model_key !== "trailer").map(registerKey))].sort();
}

async function rates(): Promise<{ vehicles: Offer[] }> {
  const response = await fetch(`${origin}/api/vehicles/rates`, { cache: "no-store" });
  assert.equal(response.ok, true);
  const body = (await response.json()) as { vehicles?: Offer[] };
  return { vehicles: body.vehicles ?? [] };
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
  const readRows = () =>
    sql<Row[]>`select id, name, model_key, status, coming_soon, coming_soon_expected from vehicles order by id`;

  try {
    await sql`
      insert into vehicles (id, name, status, listed, seats, luggage, coming_soon)
      values (${TEST_ID}, 'Canonical Sync Car', 'available', true, 4, 2, false)
      on conflict (id) do update set name = excluded.name, status = 'available', listed = true, coming_soon = false, coming_soon_expected = null`;

    let rows = await readRows();
    const overview = fleetSoonModels(rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key, comingSoon: row.coming_soon, comingSoonExpected: row.coming_soon_expected })));
    assert.deepEqual(overview.map((model) => model.key).sort(), rows.filter((row) => row.id !== "trailer").map((row) => row.id).sort());
    assert.equal(overview.some((model) => model.key === "trailer"), false);
    assert.equal(rows.some((row) => row.id === "audi_e_tron_gt_demo"), false);
    assert.equal(
      overview.some((model) => model.key === "mercedes_e_class_electric") &&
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
    assert.equal(live.some((offer) => offer.key === "trailer"), false);

    await sql`update vehicles set name = 'Canonical Sync Renamed', updated_at = now() where id = ${TEST_ID}`;
    rows = await readRows();
    assert.equal(
      fleetSoonModels(rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key }))).find((model) => model.key === TEST_ID)?.name,
      "Canonical Sync Renamed",
    );
    live = await waitForRates((offers) => offers.find((offer) => offer.key === TEST_ID)?.name === "Canonical Sync Renamed");
    assert.equal(live.find((offer) => offer.key === TEST_ID)?.name, "Canonical Sync Renamed");

    await sql`update vehicles set coming_soon = true, coming_soon_expected = 'Q3 2027', updated_at = now() where id = ${TEST_ID}`;
    rows = await readRows();
    const overviewSoon = fleetSoonModels(
      rows.map((row) => ({ id: row.id, name: row.name, modelKey: row.model_key, comingSoon: row.coming_soon, comingSoonExpected: row.coming_soon_expected })),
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
    live = await waitForRates((offers) => !offers.some((offer) => offer.key === TEST_ID));
    assert.equal(live.some((offer) => offer.key === TEST_ID), false);
    assert.deepEqual(live.map((offer) => offer.key).sort(), carKeys(rows));
    assert.equal(bookableVehicles(live).every((offer) => live.some((item) => item.key === offer.key)), true);
  } finally {
    await sql`delete from vehicles where id = ${TEST_ID}`.catch(() => undefined);
    await sql.end({ timeout: 5 });
  }
});
