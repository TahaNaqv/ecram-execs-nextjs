import assert from "node:assert/strict";
import test from "node:test";
import { CONSENT_VERSION, LEGACY_SPLIT_CONSENT, balanceDayRule, isLegacySplit, upfrontRule } from "../lib/payments/full-payment.ts";

const at = new Date("2026-12-01T10:00:00Z");

test("only a booking that agreed to the fee-first way keeps it", () => {
  assert.notEqual(CONSENT_VERSION, LEGACY_SPLIT_CONSENT);
  assert.equal(isLegacySplit({ paymentPlan: "A", consentVersion: LEGACY_SPLIT_CONSENT, consentedAt: at }), true);
  assert.equal(isLegacySplit({ paymentPlan: "B", consentVersion: LEGACY_SPLIT_CONSENT, consentedAt: at }), true);
  // Plan C always paid everything
  assert.equal(isLegacySplit({ paymentPlan: "C", consentVersion: LEGACY_SPLIT_CONSENT, consentedAt: at }), false);
  // Agreed since, or not at all yet: paid in full
  assert.equal(isLegacySplit({ paymentPlan: "A", consentVersion: CONSENT_VERSION, consentedAt: at }), false);
  assert.equal(isLegacySplit({ paymentPlan: "B", consentVersion: null, consentedAt: null }), false);
  assert.equal(isLegacySplit({ paymentPlan: "B", consentVersion: LEGACY_SPLIT_CONSENT, consentedAt: null }), false);
  assert.equal(isLegacySplit({ paymentPlan: null, consentVersion: LEGACY_SPLIT_CONSENT, consentedAt: at }), false);
});

test("every plan pays the full amount once confirmed", () => {
  for (const plan of ["A", "B", "C"] as const) assert.equal(upfrontRule(plan, 60000, 1250), 60000);
});

test("the fee-first way: plans A and B pay the service fee first, plan C everything", () => {
  assert.equal(upfrontRule("A", 60000, 1250, true), 1250);
  assert.equal(upfrontRule("B", 60000, 1250, true), 1250);
  assert.equal(upfrontRule("C", 60000, 1250, true), 60000);
  assert.equal(upfrontRule("B", 1000, 1250, true), 1000); // never more than the booking costs
});

test("no later card charge, however far ahead the ride is", () => {
  for (const plan of ["A", "B", "C"] as const) assert.equal(balanceDayRule(plan, "2027-09-01T10:00"), null);
});

test("the fee-first way: the rest is charged 30 days before the ride", () => {
  assert.equal(balanceDayRule("A", "2027-09-01T10:00", true), "2027-08-02");
  assert.equal(balanceDayRule("B", "2027-03-01 10:00:00", true), "2027-01-30");
  assert.equal(balanceDayRule("C", "2027-01-10T10:00", true), null);
  assert.equal(balanceDayRule("A", null, true), null);
  assert.equal(balanceDayRule(null, "2027-09-01T10:00", true), null);
});
