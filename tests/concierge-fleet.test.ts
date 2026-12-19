import assert from "node:assert/strict";
import test from "node:test";
import {
  bookableVehicles,
  clearVehicleSelection,
  conciergeCarStep,
  draftVehiclePicks,
  keysOutsideBookable,
  parseVehicleRequest,
  addonKeysForDraft,
  recommendBookableVehicle,
  withoutUnsupportedTrailer,
  unbookableVehicleIds,
  withVehiclePicks,
} from "../lib/fleet/bookable.ts";
import { carsToPrice } from "../lib/pricing/booking.ts";
import { fleetPicks } from "../lib/fleet/vehicles.ts";

const fleet = [
  { key: "audi", name: "Audi E-Tron GT", seats: 4, bags: 3, soon: true, expected: null },
  { key: "mercedes_esprinter", name: "Mercedes-Benz eSprinter 420 RWD PRO", seats: 16, bags: 16 },
  { key: "cadillac_escalade", name: "Cadillac Escalade IQ", seats: 7, bags: 6 },
  { key: "trailer", name: "Luggage trailer", seats: 0, bags: 15 },
];

test("all vehicles coming soon leaves no bookable cars and clears a stale selection", () => {
  const closed = bookableVehicles(
    fleet.map((offer) => ({ ...offer, soon: true, expected: "" })),
    new Set(),
  );
  assert.equal(closed.length, 0);
  const stale = clearVehicleSelection({
    vehicle: "audi",
    vehicles: [{ key: "audi", count: 1 }],
    vehicleId: "audi",
    vehicleIds: ["audi"],
    carId: "audi",
    quote: { total: "€100" },
    passengers: 2,
  });
  assert.equal("vehicle" in stale, false);
  assert.equal("vehicles" in stale, false);
  assert.equal("vehicleId" in stale, false);
  assert.equal("vehicleIds" in stale, false);
  assert.equal("carId" in stale, false);
  assert.equal("quote" in stale, false);
  assert.equal(stale.passengers, 2);
  assert.equal(unbookableVehicleIds({ vehicle: "audi" }, closed).includes("audi"), true);
  const step = conciergeCarStep(closed, { vehicle: "audi", vehicles: [{ key: "audi", count: 1 }], passengers: 2 });
  assert.equal(step.chooseCar, false);
  assert.equal("vehicle" in step.draft, false);
  assert.equal("vehicles" in step.draft, false);
});

test("the recommender returns two live bookable cars and skips coming soon", () => {
  const open = [
    { key: "audi", name: "Audi E-Tron GT", seats: 4, bags: 3, soon: true, expected: null },
    { key: "custom_sedan", name: "Custom Sedan", seats: 3, bags: 2 },
    { key: "range_rover", name: "Range Rover EV", seats: 4, bags: 4 },
    { key: "cadillac_escalade", name: "Cadillac Escalade IQ", seats: 7, bags: 6 },
    { key: "mercedes_esprinter", name: "Mercedes-Benz eSprinter", seats: 16, bags: 16, soon: true },
    { key: "trailer", name: "Luggage trailer", seats: 0, bags: 15 },
  ];
  const recommended = recommendBookableVehicle(open, { pax: 2, bags: 2 });
  assert.deepEqual(recommended?.recommendedVehicleIds, ["custom_sedan", "range_rover"]);
  assert.equal(recommended?.key, "custom_sedan");
  const unavailable = recommendBookableVehicle(open, { pax: 2, bags: 2 });
  assert.equal(unavailable?.recommendedVehicleIds.includes("audi"), false);
  const priced = carsToPrice(
    { vehicle: "advise", passengers: 2, luggage: 2 },
    open.map((offer) => ({
      key: offer.key,
      name: offer.name,
      seats: offer.seats,
      bags: offer.bags,
      soon: offer.soon,
      expected: offer.expected ?? null,
      images: [],
      rates: null,
      corporateRates: null,
    })),
  );
  assert.equal(priced.cars.length, 1);
  assert.equal(["custom_sedan", "range_rover", "cadillac_escalade"].includes(priced.cars[0]?.key ?? ""), true);
});

test("the recommender returns null when no vehicle is bookable", () => {
  const recommended = recommendBookableVehicle([], { pax: 2, bags: 2 });
  assert.equal(recommended, null);
  const priced = carsToPrice(
    { vehicle: "advise", passengers: 2, luggage: 2 },
    fleet.map((offer) => ({
      key: offer.key,
      name: offer.name,
      seats: offer.seats,
      bags: offer.bags,
      soon: true,
      expected: null,
      images: [],
      rates: null,
      corporateRates: null,
    })),
  );
  assert.deepEqual(priced.cars, []);
});

test("a coming soon vehicle id is rejected and is not treated as bookable", () => {
  const open = bookableVehicles(fleet);
  assert.deepEqual(
    open.map((offer) => offer.key),
    ["mercedes_esprinter", "cadillac_escalade"],
  );
  assert.deepEqual(unbookableVehicleIds({ vehicle: "audi", vehicles: [{ key: "audi", count: 1 }] }, open), ["audi"]);
  assert.deepEqual(unbookableVehicleIds({ vehicles: [{ key: "cadillac_escalade", count: 1 }] }, open), []);
  assert.deepEqual(keysOutsideBookable(["audi", "cadillac_escalade"], open.map((offer) => offer.key)), ["audi"]);
  const priced = carsToPrice(
    { vehicle: "audi", vehicles: [{ key: "audi", count: 1 }], passengers: 2, luggage: 1 },
    fleet.map((offer) => ({
      key: offer.key,
      name: offer.name,
      seats: offer.seats,
      bags: offer.bags,
      soon: offer.soon,
      expected: offer.expected ?? null,
      images: [],
      rates: null,
      corporateRates: null,
    })),
  );
  assert.deepEqual(priced.cars, []);
});

test("concierge multi-car requests match the booking form vehicle list", () => {
  const open = bookableVehicles(fleet);
  const parsed = parseVehicleRequest("two Sprinters and a Cadillac", open);
  assert.deepEqual(parsed.picks, [
    { key: "mercedes_esprinter", count: 2 },
    { key: "cadillac_escalade", count: 1 },
  ]);
  const draft = withVehiclePicks({ passengers: 8 }, parsed.picks);
  assert.equal(draft.vehicle, "mercedes_esprinter");
  assert.deepEqual(draftVehiclePicks(draft), parsed.picks);
  const submitted = fleetPicks(JSON.parse(JSON.stringify(draft.vehicles)));
  assert.deepEqual(submitted, [
    { key: "mercedes_esprinter", count: 2 },
    { key: "cadillac_escalade", count: 1 },
  ]);
  const blocked = parseVehicleRequest("two Sprinters and an S-Class", open);
  assert.equal(blocked.unavailable.includes("S-Class"), true);
  assert.deepEqual(blocked.picks, [{ key: "mercedes_esprinter", count: 2 }]);
});

test("the luggage trailer is hidden when the chosen car cannot tow", () => {
  const offers = [
    { key: "hongqi_e_hs9", canTowTrailer: false },
    { key: "audi", canTowTrailer: true },
  ];
  const blocked = withoutUnsupportedTrailer(
    { vehicle: "hongqi_e_hs9", vehicles: [{ key: "hongqi_e_hs9", count: 1 }], extras: [{ key: "trailer" }, { key: "champagne" }] },
    offers,
  );
  assert.deepEqual(blocked.extras, [{ key: "champagne" }]);
  assert.equal(addonKeysForDraft(new Set(["trailer", "champagne"]), { vehicle: "hongqi_e_hs9" }, offers).has("trailer"), false);
  const kept = withoutUnsupportedTrailer(
    { vehicle: "audi", vehicles: [{ key: "audi", count: 1 }], extras: [{ key: "trailer" }] },
    offers,
  );
  assert.deepEqual(kept.extras, [{ key: "trailer" }]);
  assert.equal(addonKeysForDraft(new Set(["trailer", "champagne"]), { vehicle: "audi" }, offers).has("trailer"), true);
});
