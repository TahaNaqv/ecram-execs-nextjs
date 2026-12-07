import assert from "node:assert/strict";
import {
  activeCommissionBp,
  aggregateIntroducerCommissions,
  anniversary,
  commissionBasisPoints,
  formatRate,
  nextRateChange,
  tenureYear,
} from "../lib/admin/commission.ts";

const start = "2026-11-27";
assert.equal(commissionBasisPoints(start, "2026-11-26"), 0); // before the start date
assert.equal(commissionBasisPoints(start, "2026-11-27"), 250); // year 1 from the start date itself
assert.equal(commissionBasisPoints(start, "2027-11-26"), 250);
assert.equal(commissionBasisPoints(start, "2027-11-27"), 200); // year 2 on the first anniversary
assert.equal(commissionBasisPoints(start, "2028-11-27"), 150);
assert.equal(commissionBasisPoints(start, "2029-11-27"), 100);
assert.equal(commissionBasisPoints(start, "2030-11-27"), 50); // year 5
assert.equal(commissionBasisPoints(start, "2040-01-01"), 50); // locked at 0.5%
assert.equal(tenureYear(start, "2030-11-26"), 4);

// A 29 February start steps on 28 February in other years
assert.equal(anniversary("2028-02-29", 1), "2029-02-28");
assert.equal(commissionBasisPoints("2028-02-29", "2029-02-27"), 250);
assert.equal(commissionBasisPoints("2028-02-29", "2029-02-28"), 200);

assert.deepEqual(nextRateChange(start, "2027-03-01"), { on: "2027-11-27", basisPoints: 200 });
assert.deepEqual(nextRateChange(start, "2026-01-01"), { on: start, basisPoints: 250 });
assert.equal(nextRateChange(start, "2031-01-01"), null);

assert.equal(formatRate(250), "2.5%");
assert.equal(formatRate(200), "2%");
assert.equal(formatRate(50), "0.5%");

// Same-month fallback when introducer is added later in December 2026
assert.equal(activeCommissionBp("2026-12-07", "2026-12-02", "2026-12-07"), 250);
assert.equal(activeCommissionBp("2026-12-07", "2026-11-30", "2026-12-07"), 0);
assert.equal(activeCommissionBp("2027-01-01", "2026-12-07", "2026-12-07"), 0);

// Aggregate December 2026 qualifying bookings: net €1,000.00 -> €25.00 commission (2.5%)
const aggregated = aggregateIntroducerCommissions(
  [
    { introducerId: "intro-hina", day: "2026-12-03", netCents: 40_000 },
    { introducerId: "intro-hina", day: "2026-12-10", netCents: 60_000 },
    { introducerId: "intro-future", day: "2026-12-07", netCents: 50_000 },
  ],
  new Map([
    ["intro-hina", "2026-12-07"],
    ["intro-future", "2027-01-01"],
  ]),
  "2026-12-07",
);
const dec = aggregated.get("intro-hina")?.get("2026-12");
assert.ok(dec);
assert.equal(dec.net, 100_000);
assert.equal(Math.round(dec.commission / 10_000), 2_500);
assert.equal(aggregated.get("intro-future"), undefined);

console.log("commission schedule: ok");
