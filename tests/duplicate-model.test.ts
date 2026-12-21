import { test } from "node:test";
import assert from "node:assert/strict";
import { fleetModelKey, groupTowModels, switchedOffKeys } from "../lib/fleet/vehicles.ts";
import { comingSoonFromRows } from "../lib/fleet/coming-soon.ts";
import { modelTally, tallyKey } from "../lib/fleet/tally.ts";

// The client, 20 Dec 2026: Duplicate for the Lyriq, Hongqi President and E-Class EQ, cars of their own. A copy stores the first
// car's id as its model and counts as one more unit of it.
const lyriq = { id: "cadillac_lyriq_preimium_luxury", modelKey: null, name: "Cadillac Lyriq Premium Luxury" };
const lyriqCopy = { id: "cadillac_lyriq_premium_luxury_2", modelKey: "cadillac_lyriq_preimium_luxury", name: "Cadillac Lyriq Premium Luxury" };
const eClass = { id: "mercedes_e_class_eq", modelKey: "mercedes_e_class_electric", name: "Mercedes-Benz E-Class EQ" };
const eClassCopy = { id: "mercedes_e_class_eq_2", modelKey: "mercedes_e_class_eq", name: "Mercedes-Benz E-Class EQ" };

test("fleetModelKey: printed model, the first car of a duplicate, else the car's own id", () => {
  assert.equal(fleetModelKey({ id: "audi", modelKey: "audi" }), "audi");
  assert.equal(fleetModelKey({ id: "audi_a6_2", modelKey: "audi" }), "audi");
  assert.equal(fleetModelKey({ id: "mercedes_benz_vle_300_mwy0td2h", modelKey: "mercedes_vle_300" }), "mercedes_vle_300");
  assert.equal(fleetModelKey(lyriq), lyriq.id);
  assert.equal(fleetModelKey(lyriqCopy), lyriq.id);
  assert.equal(fleetModelKey({ id: "hongqi_e_hs9_president", modelKey: null }), "hongqi_e_hs9_president");
  // The E-Class keeps its own id (its model_key is an upcoming model's, not a group); its copy joins it
  assert.equal(fleetModelKey(eClass), eClass.id);
  assert.equal(fleetModelKey(eClassCopy), eClass.id);
});

test("the luggage trailer tow list shows one row per model", () => {
  assert.deepEqual(
    groupTowModels([
      { id: "audi", modelKey: "audi", name: "Audi A6 Sportback e-tron S edition", canTowTrailer: false },
      { id: "audi_a6_2", modelKey: "audi", name: "Audi A6 Sportback e-tron S edition", canTowTrailer: true },
      { ...lyriq, canTowTrailer: true },
      { ...lyriqCopy, canTowTrailer: false },
    ]),
    [
      { id: "audi", name: "Audi A6 Sportback e-tron S edition", canTow: true },
      { id: lyriq.id, name: lyriq.name, canTow: true },
    ],
  );
});

test("a duplicate counts with its first car in the tally", () => {
  assert.equal(tallyKey(lyriq), tallyKey(lyriqCopy));
  assert.equal(tallyKey(eClass), tallyKey(eClassCopy));
  const tally = modelTally([
    { ...lyriq, status: "available" },
    { ...lyriqCopy, status: "unavailable" },
    { ...eClass, status: "unavailable" },
    { ...eClassCopy, status: "unavailable" },
  ]);
  assert.deepEqual(
    tally.map((entry) => [entry.key, entry.units, entry.active]),
    [
      ["car:cadillac_lyriq_preimium_luxury", 2, 1],
      ["car:mercedes_e_class_eq", 2, 0],
    ],
  );
});

test("a model is switched off only when none of its cars is on", () => {
  assert.deepEqual(switchedOffKeys([{ ...lyriq, status: "unavailable" }, { ...lyriqCopy, status: "available" }]), []);
  assert.deepEqual(switchedOffKeys([{ ...lyriq, status: "unavailable" }, { ...lyriqCopy, status: "unavailable" }]), [lyriq.id]);
});

test("coming soon: a bookable copy keeps its model bookable while the first car waits", () => {
  const soon = comingSoonFromRows([
    { ...lyriq, status: "available", comingSoon: true, comingSoonExpected: "Q2 2027" },
    { ...lyriqCopy, status: "available", comingSoon: false, comingSoonExpected: null },
  ]);
  assert.equal(lyriq.id in soon, false);
  const both = comingSoonFromRows([
    { ...lyriq, status: "unavailable", comingSoon: true, comingSoonExpected: "Q2 2027" },
    { ...lyriqCopy, status: "unavailable", comingSoon: true, comingSoonExpected: "Q2 2027" },
  ]);
  assert.equal(both[lyriq.id], "Q2 2027");
  assert.equal(both[lyriqCopy.id], "Q2 2027");
  // The E-Class still lists its upcoming model key, as before
  const eSoon = comingSoonFromRows([{ ...eClass, status: "unavailable", comingSoon: true, comingSoonExpected: "Q4 2027" }]);
  assert.deepEqual(eSoon, { mercedes_e_class_eq: "Q4 2027", mercedes_e_class_electric: "Q4 2027" });
});
