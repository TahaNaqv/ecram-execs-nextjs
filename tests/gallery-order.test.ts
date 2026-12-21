import { test } from "node:test";
import assert from "node:assert/strict";
import { galleryOrderValue, parseGalleryOrder } from "../lib/fleet/gallery-order.ts";
import { stableMediaUrl } from "../lib/fleet/preload-images.ts";
import { vehicleFormMissing } from "../lib/fleet/vehicle-form-rules.ts";

test("gallery order keeps cover position across replacements and new photos", () => {
  const order = parseGalleryOrder([
    galleryOrderValue({ kind: "keep", url: "/assets/cover.jpg" }),
    galleryOrderValue({ kind: "replace", url: "/assets/side.jpg" }),
    galleryOrderValue({ kind: "new", index: 0 }),
  ]);
  assert.deepEqual(order, [
    { kind: "keep", url: "/assets/cover.jpg" },
    { kind: "replace", url: "/assets/side.jpg" },
    { kind: "new", index: 0 },
  ]);
  assert.equal(parseGalleryOrder([]), null);
  assert.equal(parseGalleryOrder(["nope"]), null);
});

test("stable media URLs drop cache-busting parameters and keep the photo path", () => {
  assert.equal(stableMediaUrl("/assets/fleet-audi-v2.jpg?t=123&cache=1"), "/assets/fleet-audi-v2.jpg");
  assert.equal(stableMediaUrl("/api/fleet-images/audi/1.jpg"), "/api/fleet-images/audi/1.jpg");
  assert.equal(stableMediaUrl("/add-ons/champagne.webp?v=2"), "/add-ons/champagne.webp?v=2");
});

test("vehicle form requires seats, luggage, rates, km pricing, and a photograph", () => {
  const complete = {
    name: "Audi A6",
    seats: "4",
    luggage: "2",
    rateWeekday: "120.00",
    rateSaturday: "130.00",
    rateSunday: "140.00",
    corpRateWeekday: "110.00",
    corpRateSaturday: "115.00",
    corpRateSunday: "118.00",
    includedKmPerHour: "40",
    corporateRatePerKm: "1.50",
    publicRatePerKm: "1.80",
    photoCount: 1,
  };
  assert.deepEqual(vehicleFormMissing(complete), []);
  assert.deepEqual(vehicleFormMissing({ ...complete, seats: "", photoCount: 0 }), ["seats", "photoCount"]);
  assert.deepEqual(vehicleFormMissing({ ...complete, rateSaturday: "0", corpRateSunday: "0.00" }), []);
});
