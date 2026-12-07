import assert from "node:assert/strict";
import { defaultExtraKmRate, defaultKmPerHour, extraKmRate, kmPerHour, priceBooking, resolvedExtraKmRate, type RateOverrides } from "../lib/pricing/rates.ts";
import { isTrailerKey } from "../lib/fleet/vehicles.ts";

// 1. Default values match the rate card specification
assert.equal(defaultKmPerHour("hongqi_e_hs9"), 45);
assert.equal(defaultKmPerHour("audi"), 45);
assert.equal(defaultKmPerHour("mercedes_vle_300"), 40);
assert.equal(defaultKmPerHour("range_rover"), 35);
assert.equal(defaultKmPerHour("cadillac_escalade"), 35);
assert.equal(defaultKmPerHour("mercedes_esprinter"), 35);
assert.equal(defaultKmPerHour("trailer"), null);
assert.equal(defaultKmPerHour("Luggage Trailer"), null);

assert.equal(defaultExtraKmRate("corporate", "hongqi_e_hs9"), 150);
assert.equal(defaultExtraKmRate("public", "hongqi_e_hs9"), 175);
assert.equal(defaultExtraKmRate("corporate", "trailer"), null);
assert.equal(defaultExtraKmRate("public", "trailer"), null);
assert.equal(isTrailerKey("trailer"), true);
assert.equal(isTrailerKey("Luggage Trailer"), true);
assert.equal(isTrailerKey("audi"), false);

// 2. Alias normalization works identically for km allowance and extra km rates
assert.equal(kmPerHour("Audi E-Tron GT"), 45);
assert.equal(kmPerHour("Mercedes Benz VLE 300"), 40);
assert.equal(kmPerHour("Mercedes Benz E-Sprinter"), 35);

// 3. Per-vehicle overrides apply to kmPerHour, extraKmRate, and priceBooking
const overrides: RateOverrides = {
  audi: {
    includedKmPerHour: 50,
    corporateRatePerKm: 190,
    publicRatePerKm: 225,
  },
  hongqi_e_hs9: {
    includedKmPerHour: 0,
    corporateRatePerKm: 120,
    publicRatePerKm: 160,
  },
};

assert.equal(kmPerHour("audi", overrides), 50);
assert.equal(kmPerHour("Audi E-Tron GT", overrides), 50);
assert.equal(extraKmRate("corporate", "audi", overrides), 190);
assert.equal(extraKmRate("public", "audi", overrides), 225);
assert.equal(kmPerHour("hongqi_e_hs9", overrides), 0);

// 4 hours × 50 km = 200 km included; 250 km driven = 50 km extra × €2.25 = €112.50 (11250 cents) public
const pub = priceBooking({
  segment: "public",
  pickupAt: "2027-06-14T10:00",
  driveSeconds: 90 * 60,
  distanceMeters: 250_000,
  cars: [{ key: "audi", count: 1 }],
  rateOverrides: overrides,
})!;
assert.deepEqual(pub.legs[0].km, {
  distance: 250,
  lines: [{ key: "audi", count: 1, included: 200, extra: 50, rate: 225, amount: 11250 }],
});

// Corporate booking uses corporateRatePerKm
const corp = priceBooking({
  segment: "corporate",
  pickupAt: "2027-06-14T10:00",
  driveSeconds: 90 * 60,
  distanceMeters: 250_000,
  cars: [{ key: "audi", count: 1 }],
  rateOverrides: overrides,
})!;
assert.deepEqual(corp.legs[0].km, {
  distance: 250,
  lines: [{ key: "audi", count: 1, included: 200, extra: 50, rate: 190, amount: 9500 }],
});

// 0 km allowance charges all driven km
const zeroAllowance = priceBooking({
  segment: "corporate",
  pickupAt: "2027-06-14T10:00",
  driveSeconds: 60 * 60,
  distanceMeters: 100_000,
  cars: [{ key: "hongqi_e_hs9", count: 1 }],
  rateOverrides: overrides,
})!;
assert.deepEqual(zeroAllowance.legs[0].km, {
  distance: 100,
  lines: [{ key: "hongqi_e_hs9", count: 1, included: 0, extra: 100, rate: 120, amount: 12000 }],
});

// Trailer optional override vs null default
assert.equal(resolvedExtraKmRate("public", "trailer", {}), null);
assert.equal(resolvedExtraKmRate("public", "trailer", { trailer: { publicRatePerKm: 50 } }), 50);
assert.equal(kmPerHour("trailer", { trailer: { includedKmPerHour: 25 } }), null);

console.log("km-rates: ok");
