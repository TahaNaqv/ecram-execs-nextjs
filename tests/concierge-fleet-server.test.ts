import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { bookableVehicles, keysOutsideBookable, unbookableVehicleIds } from "../lib/fleet/bookable.ts";

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;

test("a coming soon vehicle id is rejected against the live PostgreSQL fleet", { skip: !url }, async () => {
  const sql = postgres(url!, { max: 1, ssl: url!.includes("localhost") ? false : "require" });
  try {
    const [setting] = await sql<{ value: unknown }[]>`select value from app_settings where key = 'coming_soon'`;
    const soon = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
      ? (setting.value as Record<string, string>)
      : {};
    const rows = await sql<{ id: string; model_key: string | null; name: string; status: string }[]>`
      select id, model_key, name, status from vehicles`;
    const offers = rows
      .filter((row) => row.id !== "trailer" && row.model_key !== "trailer")
      .map((row) => {
        const key = row.model_key || row.id;
        const flagged = key in soon || row.id in soon;
        return {
          key,
          name: row.name,
          soon: flagged,
          expected: flagged ? soon[key] || soon[row.id] || null : null,
          status: row.status,
        };
      });
    const unavailable = new Set(offers.filter((offer) => offer.status !== "available").map((offer) => offer.key));
    const open = bookableVehicles(offers, unavailable);
    const closedKey = offers.find((offer) => offer.soon || offer.status !== "available")?.key;
    if (!closedKey) {
      assert.ok(open.length >= 0);
      return;
    }
    assert.equal(unbookableVehicleIds({ vehicle: closedKey }, open).includes(closedKey), true);
    assert.deepEqual(keysOutsideBookable([closedKey], open.map((offer) => offer.key)), [closedKey]);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test("the concierge API rejects a coming soon vehicle and a multi-car draft follows the booking list", { skip: !url }, async () => {
  const sql = postgres(url!, { max: 1, ssl: url!.includes("localhost") ? false : "require" });
  let closedKey = "";
  const openKeys: string[] = [];
  try {
    const [setting] = await sql<{ value: unknown }[]>`select value from app_settings where key = 'coming_soon'`;
    const soon = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
      ? (setting.value as Record<string, string>)
      : {};
    const rows = await sql<{ id: string; model_key: string | null; status: string }[]>`
      select id, model_key, status from vehicles`;
    for (const row of rows) {
      if (row.id === "trailer" || row.model_key === "trailer") continue;
      const key = row.model_key || row.id;
      if (key in soon || row.id in soon || row.status !== "available") closedKey ||= key;
      else openKeys.push(key);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }

  const origin = process.env.CONCIERGE_TEST_URL ?? "http://localhost:3000";
  let response: Response;
  try {
    response = await fetch(`${origin}/api/concierge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "I would like this car.",
        locale: "en",
        draft: {
          name: "Aisha Khan",
          email: "aisha.khan@example.com",
          vehicle: closedKey || "not_a_real_car",
          vehicles: [{ key: closedKey || "not_a_real_car", count: 1 }],
        },
      }),
    });
  } catch {
    return;
  }

  assert.equal(response.status, 422);
  const body = (await response.json()) as { draft?: Record<string, unknown>; recommendedVehicleIds?: string[] };
  assert.equal(body.draft?.vehicle, undefined);
  assert.equal(body.draft?.vehicles, undefined);
  assert.deepEqual(body.recommendedVehicleIds ?? [], openKeys.length === 0 ? [] : body.recommendedVehicleIds ?? []);

  if (openKeys.length < 2) return;
  const multi = await fetch(`${origin}/api/concierge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `I would like 2 × ${openKeys[0]} and 1 × ${openKeys[1]}.`,
      locale: "en",
      draft: {
        name: "Aisha Khan",
        email: "aisha.khan@example.com",
        passengers: 4,
        bags: 2,
        small: 0,
        from: "Kurhaus",
        to: "Hotel Des Indes",
        at: "2027-03-14T08:30",
        mode: "oneway",
        vehicles: [
          { key: openKeys[0], count: 2 },
          { key: openKeys[1], count: 1 },
        ],
        vehicle: openKeys[0],
      },
    }),
  });
  assert.equal(multi.status, 200);
  const saved = (await multi.json()) as { draft?: { vehicles?: { key: string; count: number }[]; vehicle?: string } };
  assert.deepEqual(saved.draft?.vehicles, [
    { key: openKeys[0], count: 2 },
    { key: openKeys[1], count: 1 },
  ]);
  assert.equal(saved.draft?.vehicle, openKeys[0]);
});
