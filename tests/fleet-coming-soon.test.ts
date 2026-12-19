import assert from "node:assert/strict";
import test from "node:test";
import {
  comingSoonFromRows,
  fleetSoonModels,
  offerIsSoon,
  parseComingSoonForm,
} from "../lib/fleet/coming-soon.ts";

const allowed = new Set(["audi", "cadillac_escalade", "fleet_test_car"]);

test("saving every vehicle as coming soon is accepted, including a blank quarter", () => {
  const parsed = parseComingSoonForm(
    [
      ["soon:audi", "on"],
      ["expected:audi", ""],
      ["soon:cadillac_escalade", "on"],
      ["expected:cadillac_escalade", "Q2 2027"],
      ["soon:fleet_test_car", "on"],
    ],
    allowed,
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.soon, {
    audi: "",
    cadillac_escalade: "Q2 2027",
    fleet_test_car: "",
  });
  assert.equal(offerIsSoon({ soon: true, expected: null }), true);
  assert.equal(offerIsSoon({ expected: "" }), true);
});

test("a coming soon save with no bookable model returns success", () => {
  const parsed = parseComingSoonForm(
    [...allowed].flatMap((key) => [
      [`soon:${key}`, "on"] as [string, string],
      [`expected:${key}`, ""] as [string, string],
    ]),
    allowed,
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(Object.keys(parsed.soon).length, allowed.size);
  const httpStatus = parsed.ok ? 200 : 400;
  assert.equal(httpStatus, 200);
});

test("the luggage trailer is not a coming-soon vehicle card", () => {
  const models = fleetSoonModels([
    { id: "audi", name: "Audi E-Tron GT", modelKey: "audi", comingSoon: true, comingSoonExpected: "Q3 2027" },
    { id: "trailer", name: "Luggage trailer", modelKey: "trailer", comingSoon: true, comingSoonExpected: "" },
  ]);
  assert.equal(models.some((model) => model.key === "trailer"), false);
  assert.equal(models.find((model) => model.key === "audi")?.bookable, false);
  assert.equal(models.find((model) => model.key === "audi")?.expected, "Q3 2027");
});

test("a deleted vehicle drops out of the coming soon card and an edited name is the card name", () => {
  const rows = [
    { id: "audi", name: "Audi E-Tron GT", modelKey: "audi" },
    { id: "fleet_test_car", name: "Fleet Test Car", modelKey: null },
  ];
  const before = fleetSoonModels(rows);
  assert.equal(before.some((model) => model.key === "fleet_test_car"), true);

  const afterDelete = fleetSoonModels(rows.filter((row) => row.id !== "fleet_test_car"));
  assert.equal(afterDelete.some((model) => model.key === "fleet_test_car"), false);

  const renamed = fleetSoonModels(
    rows.map((row) => (row.id === "audi" ? { ...row, name: "Audi A6 Sportback e-tron edition" } : row)),
  );
  assert.equal(renamed.find((model) => model.key === "audi")?.name, "Audi A6 Sportback e-tron edition");
});

test("coming soon is read from the vehicle row, not a side map", () => {
  const soon = comingSoonFromRows([
    { id: "audi", name: "Audi E-Tron GT", modelKey: "audi", status: "available", comingSoon: true, comingSoonExpected: "Q1 2027" },
    { id: "range_rover", name: "Range Rover EV", modelKey: "range_rover", status: "available", comingSoon: false, comingSoonExpected: null },
  ]);
  assert.equal(soon.audi, "Q1 2027");
  assert.equal("range_rover" in soon, false);
});

test("an expected window longer than the limit is rejected", () => {
  const parsed = parseComingSoonForm(
    [
      ["soon:audi", "on"],
      ["expected:audi", "x".repeat(41)],
    ],
    allowed,
  );
  assert.equal(parsed.ok, false);
});
