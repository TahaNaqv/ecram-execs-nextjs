import assert from "node:assert/strict";
import { modelTally, tallyKey } from "../lib/fleet/tally.ts";

const vle = (id: string, status = "available") => ({ id, name: "Mercedes-Benz VLE 300", modelKey: "mercedes_vle_300", status });
const byKey = (rows: ReturnType<typeof modelTally>) => Object.fromEntries(rows.map((entry) => [entry.key, entry]));

const empty = modelTally([]);
assert.equal(empty.length, 0);

assert.equal(byKey(modelTally([vle("vle-a"), vle("vle-b")])).mercedes_vle_300.units, 2);
assert.equal(byKey(modelTally([vle("vle-a"), vle("vle-b")])).mercedes_vle_300.active, 2);

assert.equal(byKey(modelTally([vle("vle-a"), vle("vle-b"), vle("vle-c")])).mercedes_vle_300.units, 3);

assert.deepEqual(byKey(modelTally([vle("vle-a"), vle("vle-b", "unavailable"), vle("vle-c")])).mercedes_vle_300, {
  key: "mercedes_vle_300",
  name: "Mercedes-Benz VLE 300",
  units: 3,
  active: 2,
});

const rows = [
  { id: "ford-escort", name: "Ford Escort", modelKey: null, status: "available" },
  { id: "audi", name: "Audi e-tron GT", status: "available" },
  vle("vle-a"),
  { id: "mercedes-benz-vle-300", name: "VLE (old record)", status: "available" },
];
const tally = modelTally(rows);
const map = byKey(tally);
assert.equal(map.mercedes_vle_300.units, 2);
assert.equal(map.audi.units, 1);
assert.equal(map["car:ford-escort"].units, 1);
assert.equal(map.mercedes_vle_300.name, "Mercedes-Benz VLE 300");
assert.equal(map.mercedes_e_class_electric, undefined);
assert.equal(tallyKey(rows[0]), "car:ford-escort");

const parent = { id: "cadillac_lyriq", name: "Cadillac Lyriq", modelKey: null, status: "available" };
const copy = { id: "cadillac_lyriq_2", name: "Cadillac Lyriq (2)", modelKey: "cadillac_lyriq", status: "unavailable" };
const grouped = byKey(modelTally([copy, parent]));
assert.equal(grouped["car:cadillac_lyriq"].units, 2);
assert.equal(grouped["car:cadillac_lyriq"].active, 1);
assert.equal(grouped["car:cadillac_lyriq"].name, "Cadillac Lyriq");
assert.equal(tallyKey(parent), "car:cadillac_lyriq");
assert.equal(tallyKey(copy), "car:cadillac_lyriq");
assert.equal(grouped["car:cadillac_lyriq_2"], undefined);

assert.equal(byKey(modelTally([{ id: "x", name: "X", modelKey: "audi", available: false }])).audi.active, 0);

assert.equal(
  byKey(modelTally([vle("vle-a")], new Set(["mercedes_vle_300"]))).mercedes_vle_300.active,
  0,
);

console.log("tally: ok");
