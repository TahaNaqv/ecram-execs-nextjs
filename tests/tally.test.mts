import assert from "node:assert/strict";
import { catalogTallyModels, modelTally, tallyKey } from "../lib/fleet/tally.ts";

const vle = (id: string, status = "available") => ({ id, name: "Mercedes-Benz VLE 300", modelKey: "mercedes_vle_300", status });
const byKey = (rows: ReturnType<typeof modelTally>) => Object.fromEntries(rows.map((entry) => [entry.key, entry]));

// Catalog models always appear (including announced upcoming), even with no register rows
const empty = modelTally([]);
assert.ok(empty.length === catalogTallyModels().length);
assert.equal(byKey(empty).mercedes_vle_300.units, 0);
assert.equal(byKey(empty).mercedes_e_class_electric.units, 0);
assert.equal(byKey(empty).mercedes_e_class_electric.name, "Mercedes-Benz E-Class Electric");

// Two VLE 300s registered: 2×
assert.equal(byKey(modelTally([vle("vle-a"), vle("vle-b")])).mercedes_vle_300.units, 2);
assert.equal(byKey(modelTally([vle("vle-a"), vle("vle-b")])).mercedes_vle_300.active, 2);

// A third one added: 3×
assert.equal(byKey(modelTally([vle("vle-a"), vle("vle-b"), vle("vle-c")])).mercedes_vle_300.units, 3);

// One switched off: still 3 registered, 2 on
assert.deepEqual(byKey(modelTally([vle("vle-a"), vle("vle-b", "unavailable"), vle("vle-c")])).mercedes_vle_300, {
  key: "mercedes_vle_300",
  name: "Mercedes-Benz VLE 300",
  units: 3,
  active: 2,
});

// A car added before models existed counts by its id; a car of its own counts alone, under its name
const rows = [
  { id: "ford-escort", name: "Ford Escort", modelKey: null, status: "available" },
  { id: "audi", name: "Audi e-tron GT", status: "available" },
  vle("vle-a"),
  { id: "mercedes-benz-vle-300", name: "VLE (old record)", status: "available" },
];
const tally = modelTally(rows);
const map = byKey(tally);
assert.equal(map.mercedes_vle_300.units, 2); // fleet order + printed name
assert.equal(map.audi.units, 1);
assert.equal(map["car:ford-escort"].units, 1);
assert.equal(map.mercedes_vle_300.name, "Mercedes-Benz VLE 300");
assert.equal(tallyKey(rows[0]), "car:ford-escort");

// The dashboard's rows carry `available` instead of `status`
assert.equal(byKey(modelTally([{ id: "x", name: "X", modelKey: "audi", available: false }])).audi.active, 0);

// Coming soon zeroes active but keeps units
assert.equal(
  byKey(modelTally([vle("vle-a")], new Set(["mercedes_vle_300"]))).mercedes_vle_300.active,
  0,
);

console.log("tally: ok");
