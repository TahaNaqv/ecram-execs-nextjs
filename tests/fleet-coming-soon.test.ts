import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanComingSoon,
  fleetSoonModels,
  offerIsSoon,
  parseComingSoonForm,
  TRAILER_SOON_KEY,
} from "../lib/fleet/coming-soon.ts";

const allowed = new Set(["audi", "cadillac_escalade", TRAILER_SOON_KEY, "fleet_test_car"]);

test("saving every vehicle as coming soon is accepted, including a blank quarter", () => {
  const parsed = parseComingSoonForm(
    [
      ["soon:audi", "on"],
      ["expected:audi", ""],
      ["soon:cadillac_escalade", "on"],
      ["expected:cadillac_escalade", "Q2 2027"],
      ["soon:trailer", "on"],
      ["expected:trailer", ""],
      ["soon:fleet_test_car", "on"],
    ],
    allowed,
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.soon, {
    audi: "",
    cadillac_escalade: "Q2 2027",
    trailer: "",
    fleet_test_car: "",
  });
  const stored = cleanComingSoon(parsed.soon, allowed);
  assert.equal("audi" in stored, true);
  assert.equal(stored.audi, "");
  assert.equal(stored.trailer, "");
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

test("trailer coming soon survives a reload of the stored map", () => {
  const stored = cleanComingSoon({ trailer: "", audi: "Q3 2027" });
  const models = fleetSoonModels(
    [
      { id: "audi", name: "Audi E-Tron GT", modelKey: "audi" },
      { id: TRAILER_SOON_KEY, name: "Luggage trailer", modelKey: TRAILER_SOON_KEY },
    ],
    stored,
  );
  const trailer = models.find((model) => model.key === TRAILER_SOON_KEY);
  assert.ok(trailer);
  assert.equal(trailer.bookable, false);
  assert.equal(trailer.expected, "");
  assert.equal(trailer.name, "Luggage trailer");
});

test("a deleted vehicle drops out of the coming soon card and an edited name is the card name", () => {
  const rows = [
    { id: "audi", name: "Audi E-Tron GT", modelKey: "audi" },
    { id: "fleet_test_car", name: "Fleet Test Car", modelKey: null },
  ];
  const before = fleetSoonModels(rows, {});
  assert.equal(before.some((model) => model.key === "fleet_test_car"), true);

  const afterDelete = fleetSoonModels(
    rows.filter((row) => row.id !== "fleet_test_car"),
    {},
  );
  assert.equal(afterDelete.some((model) => model.key === "fleet_test_car"), false);

  const renamed = fleetSoonModels(
    rows.map((row) => (row.id === "audi" ? { ...row, name: "Audi A6 Sportback e-tron edition" } : row)),
    {},
  );
  assert.equal(renamed.find((model) => model.key === "audi")?.name, "Audi A6 Sportback e-tron edition");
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
