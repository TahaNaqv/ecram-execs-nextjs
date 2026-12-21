import assert from "node:assert/strict";
import test from "node:test";
import { euroCents, parseTrailerForm } from "../app/(admin)/admin/(app)/vehicles/trailer-rules.ts";
import { groupTowModels } from "../lib/fleet/vehicles.ts";
import { priceExtras, trailerHourlyRates } from "../lib/pricing/extras.ts";

const form = (fields: Record<string, string | string[]>) => ({
  get: (name: string) => (Array.isArray(fields[name]) ? fields[name][0] : fields[name]) ?? null,
  getAll: (name: string) => (Array.isArray(fields[name]) ? fields[name] : fields[name] != null ? [fields[name]] : []),
});

test("trailer rates: euros typed with a comma or point become cents", () => {
  assert.equal(euroCents("6,25"), 625);
  assert.equal(euroCents("€ 9.00"), 900);
  assert.equal(euroCents("0"), null);
  assert.equal(euroCents("abc"), null);
});

test("tow-bar list: duplicate rows of one model appear once", () => {
  const models = groupTowModels([
    { id: "audi", modelKey: "audi", name: "Audi A6 Sportback e-tron S edition", canTowTrailer: false },
    { id: "audi_e_tron_gt", modelKey: "audi", name: "Audi A6 Sportback e-tron S edition", canTowTrailer: true },
    { id: "hongqi_e_hs9", modelKey: "hongqi_e_hs9", name: "Hongqi E-HS9 President", canTowTrailer: true },
  ]);
  assert.deepEqual(models, [
    { id: "audi", name: "Audi A6 Sportback e-tron S edition", canTow: true },
    { id: "hongqi_e_hs9", name: "Hongqi E-HS9 President", canTow: true },
  ]);
});

test("trailer form: status, both rates and the towing cars", () => {
  const parsed = parseTrailerForm(form({ availability: "coming_soon", expected: " Q1  2027 ", ratePublic: "9", rateCorporate: "6.25", tow: ["audi", "audi", "range_rover"] }), 40);
  assert.deepEqual(parsed, { availability: "coming_soon", expected: "Q1 2027", publicCents: 900, corporateCents: 625, tow: ["audi", "range_rover"] });
  assert.ok("error" in parseTrailerForm(form({ availability: "soon", ratePublic: "9", rateCorporate: "6" }), 40));
  assert.ok("error" in parseTrailerForm(form({ availability: "available", ratePublic: "", rateCorporate: "6" }), 40));
});

test("trailer price: the saved rates replace the rate card's, falling back when none is saved", () => {
  assert.deepEqual(trailerHourlyRates({}), { corporate: 625, public: 900 });
  // The old trailer vehicle's car rates (before VAT) under "trailer" are not the add-on's price
  assert.deepEqual(trailerHourlyRates({ trailer: { public: { weekday: 500 } } }), { corporate: 625, public: 900 });
  const saved = trailerHourlyRates({ trailer_addon: { public: { weekday: 1000 }, corporate: { weekday: 700 } } });
  assert.deepEqual(saved, { corporate: 700, public: 1000 });
  const [line] = priceExtras([{ key: "trailer", count: 1 }], { segment: "public", legHours: [5], trailerRates: saved });
  // Before VAT (the client, 20 Dec 2026): 5 h × €10 = €50, plus 9% VAT
  assert.equal(line.amount, 5000);
  assert.equal(line.vat, 450);
  assert.equal(line.unit, 1000);
  // At least 4 hours a ride: 3 h is billed as 4 at the rate card's €9 public
  const [short] = priceExtras([{ key: "trailer", count: 1 }], { segment: "public", legHours: [3] });
  assert.deepEqual([short.hours, short.amount, short.vat], [4, 3600, 324]);
});
