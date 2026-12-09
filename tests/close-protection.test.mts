import assert from "node:assert/strict";
import {
  closeProtectionPackageTitle,
  closeProtectionRateCents,
  closeProtectionRequiresManualConfirmation,
  hasPendingOnRequestCloseProtection,
  matchCloseProtectionPackage,
  normalizeCloseProtectionTier,
  priceCloseProtection,
  requestHasCloseProtection,
  type CloseProtectionRateOverrides,
} from "../lib/pricing/close-protection.ts";
import { extraName, extrasLine, type ExtraNames } from "../lib/pricing/extras.ts";
import {
  applyCustomCloseProtectionRate,
  hasPreGeneratedCloseProtection,
  priceBooking,
  priceNet,
  removeCloseProtectionFromPrice,
  vatByRate,
} from "../lib/pricing/rates.ts";
import { formatReceiptLineLabel, receiptLineItems, type ReceiptWords } from "../lib/pricing/receipt-lines.ts";

const SAMPLE_ADDONS: ExtraNames = {
  trailer: "Luggage Trailer",
  champagne: "Champagne",
  chocolates: "Chocolates",
  flowers: "Flowers",
  newspapers: "Newspapers",
  chocolatesClassic: "Classic",
  chocolatesDairyFree: "Dairy-Free",
  closeProtectionPrefix: "Private Security",
  cp_8h_1officer: "One Close Protection Officer (8 Hours)",
  cp_12h_1officer: "One Close Protection Officer (12 Hours)",
  cp_24h_2officers: "Close Protection Officer (24 Hour Coverage)",
  cp_advance_risk: "Two Close Protection Officers (8 Hours)",
  cp_risk_assessment_addon: "Security Advance Planning & Risk Assessment",
};

const RECEIPT_WORDS: ReceiptWords = {
  receiptRides: "Chauffeur service",
  receiptKm: "Extra kilometres",
  priceServiceFee: "Service fee",
  priceVat: "BTW / VAT 9%",
  priceVatHigh: "BTW / VAT 21% (service fee and add-ons)",
  priceFeeVat: "BTW / VAT 21% (service fee)",
};

// 1. Default rates & tier normalization
assert.equal(closeProtectionRateCents("cp_8h_1officer"), 60000);
assert.equal(closeProtectionRateCents("cp_12h_1officer"), 90000);
assert.equal(closeProtectionRateCents("cp_24h_2officers"), null);
assert.equal(closeProtectionRateCents("cp_advance_risk"), 120000);
assert.equal(closeProtectionRateCents("cp_risk_assessment_addon"), 36000);

assert.equal(normalizeCloseProtectionTier(""), null);
assert.equal(normalizeCloseProtectionTier("none"), null);
assert.equal(normalizeCloseProtectionTier("unknown_tier"), null);
assert.equal(normalizeCloseProtectionTier("cp_8h_1officer"), "cp_8h_1officer");

assert.equal(closeProtectionRequiresManualConfirmation("cp_24h_2officers"), true);
assert.equal(closeProtectionRequiresManualConfirmation("cp_8h_1officer"), false);

// 2. Price breakdown + 21% VAT aggregation for all 5 packages
const base = priceBooking({
  segment: "public",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
});
assert.ok(base);
const baseVat = vatByRate(base);

const p8h = priceBooking({
  segment: "public",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
  closeProtection: "cp_8h_1officer",
});
assert.ok(p8h);
assert.equal(p8h.closeProtectionTier, "cp_8h_1officer");
assert.equal(p8h.onRequest, undefined);
assert.equal(p8h.exact, true);
assert.equal(priceNet(p8h) - priceNet(base), 60000);
assert.equal(vatByRate(p8h).high - baseVat.high, 12600);
assert.equal(p8h.total - base.total, 72600);

const p12h = priceBooking({
  segment: "public",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
  closeProtection: "cp_12h_1officer",
});
assert.ok(p12h);
assert.equal(p12h.exact, false);
assert.equal(priceNet(p12h) - priceNet(base), 90000);
assert.equal(vatByRate(p12h).high - baseVat.high, 18900);
assert.equal(p12h.total - base.total, 108900);

const p24h = priceBooking({
  segment: "public",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
  closeProtection: "cp_24h_2officers",
});
assert.ok(p24h);
assert.equal(p24h.closeProtectionTier, "cp_24h_2officers");
assert.equal(p24h.onRequest, true);
assert.equal(p24h.pricePending, true);
assert.equal(p24h.requiresManualQuote, true);
assert.equal(p24h.exact, false);
assert.equal(p24h.total, base.total);
assert.equal(hasPendingOnRequestCloseProtection({ priceEstimate: p24h }), true);
assert.equal(hasPendingOnRequestCloseProtection({ priceEstimate: p8h }), false);

// 3. Admin custom rate unlocks approval and recalculates VAT + total
const customQuoted = applyCustomCloseProtectionRate(p24h, 180000);
assert.equal(customQuoted.onRequest, false);
assert.equal(customQuoted.pricePending, false);
assert.equal(customQuoted.requiresManualQuote, false);
assert.equal(customQuoted.exact, true);
assert.equal(customQuoted.customSecurityCents, 180000);
assert.equal(customQuoted.total - base.total, 180000 + Math.round(180000 * 0.21));
assert.equal(hasPendingOnRequestCloseProtection({ priceEstimate: customQuoted }), false);

const pAdvance = priceBooking({
  segment: "public",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
  closeProtection: "cp_advance_risk",
});
assert.ok(pAdvance);
assert.equal(priceNet(pAdvance) - priceNet(base), 120000);
assert.equal(vatByRate(pAdvance).high - baseVat.high, 25200);

const pAddon = priceBooking({
  segment: "public",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
  closeProtection: "cp_risk_assessment_addon",
});
assert.ok(pAddon);
assert.equal(priceNet(pAddon) - priceNet(base), 36000);
assert.equal(vatByRate(pAddon).high - baseVat.high, 7560);

// 4. Admin rate overrides apply immediately in pricing helper
const overrides: CloseProtectionRateOverrides = { cp_8h_1officer: 75000 };
const pOverridden = priceBooking({
  segment: "corporate",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
  closeProtection: "cp_8h_1officer",
  closeProtectionRates: overrides,
});
assert.ok(pOverridden);
const corpBase = priceBooking({
  segment: "corporate",
  pickupAt: "2027-06-15T10:00",
  hours: 4,
  cars: [{ key: "audi", count: 1 }],
});
assert.ok(corpBase);
assert.equal(pOverridden.total - corpBase.total, 75000 + Math.round(75000 * 0.21));
assert.equal(priceCloseProtection("cp_24h_2officers", overrides)?.onRequest, true);

// 5. Receipt line formatting & totals reconciliation
const names = (p8h.extras ?? []).map((line) => extraName(SAMPLE_ADDONS, line));
assert.deepEqual(names, ["Private Security: One Close Protection Officer (8 Hours)"]);
const items = receiptLineItems(p8h, RECEIPT_WORDS, names);
assert.ok(items);
const cpItem = items.find((i) => i.label === "Private Security: One Close Protection Officer (8 Hours)");
assert.ok(cpItem);
assert.equal(cpItem.cents, 60000);
assert.equal(formatReceiptLineLabel(cpItem), "Private Security: One Close Protection Officer (8 Hours)");

const names12h = (p12h.extras ?? []).map((line) => extraName(SAMPLE_ADDONS, line));
const items12h = receiptLineItems(p12h, RECEIPT_WORDS, names12h);
assert.ok(items12h);
const cp12Item = items12h.find((i) => i.label.includes("12 Hours"));
assert.ok(cp12Item);
assert.equal(cp12Item.detail, undefined);
assert.equal(formatReceiptLineLabel(cp12Item), "Private Security: One Close Protection Officer (12 Hours)");

const combinedLine = extrasLine(SAMPLE_ADDONS, [{ key: "champagne", count: 1 }], "cp_8h_1officer");
assert.equal(combinedLine, "1 × Champagne, Private Security: One Close Protection Officer (8 Hours)");

// 6. All 5 package keys, titles, and aliases resolve consistently
assert.equal(matchCloseProtectionPackage("cp_8h_1officer")?.title, "One Close Protection Officer 8 Hours");
assert.equal(matchCloseProtectionPackage("1_officer_12h")?.key, "cp_12h_1officer");
assert.equal(matchCloseProtectionPackage("cp_24h_2officers")?.onRequest, true);
assert.equal(matchCloseProtectionPackage("cp_advance_risk")?.title, "Two Close Protection Officers 8 Hours");
assert.equal(
  matchCloseProtectionPackage("cp_risk_assessment_addon")?.title,
  "Security Advance Planning & Risk Assessment",
);
assert.equal(
  closeProtectionPackageTitle("cp_risk_assessment_addon"),
  "Security Advance Planning & Risk Assessment",
);

// 7. Detection across all stored request shapes & removal recalculation
assert.equal(requestHasCloseProtection({ closeProtection: true }), true);
assert.equal(requestHasCloseProtection({ closeProtectionTier: "cp_8h_1officer" }), true);
assert.equal(requestHasCloseProtection({ priceEstimate: { closeProtectionTier: "cp_risk_assessment_addon" } }), true);
assert.equal(requestHasCloseProtection({ priceEstimate: { closeProtectionSelected: true } }), true);
assert.equal(requestHasCloseProtection({ priceEstimate: { extras: [{ key: "cp_advance_risk" }] } }), true);
assert.equal(requestHasCloseProtection({ closeProtection: false, priceEstimate: { extras: [{ key: "champagne" }] } }), false);

const removed = removeCloseProtectionFromPrice(pAddon);
assert.equal(removed.total, base.total);
assert.equal(removed.closeProtectionTier, undefined);
assert.equal(removed.extras, undefined);
assert.equal(hasPreGeneratedCloseProtection(p8h), true);
assert.equal(hasPreGeneratedCloseProtection(removed), false);

// 8. Admin manual override overwrites pre-generated CP in a single pass (no double CP or VAT)
const overwritten = applyCustomCloseProtectionRate(p8h, 45000, {
  tier: "cp_8h_1officer",
  label: "Custom Close Protection",
});
assert.equal(overwritten.extras?.length, 1);
assert.equal(overwritten.extras?.[0]?.amount, 45000);
assert.equal(overwritten.extras?.[0]?.vat, 9450);
assert.equal(vatByRate(overwritten).high - baseVat.high, 9450);
assert.equal(overwritten.total - base.total, 45000 + 9450);
assert.equal(overwritten.closeProtectionLabel, "Custom Close Protection");
assert.equal(overwritten.customSecurityCents, 45000);

// Overwriting a second time replaces again without accumulating
const overwrittenAgain = applyCustomCloseProtectionRate(overwritten, 52000, {
  tier: "cp_12h_1officer",
  label: "VIP Close Protection",
});
assert.equal(overwrittenAgain.extras?.length, 1);
assert.equal(overwrittenAgain.extras?.[0]?.amount, 52000);
assert.equal(overwrittenAgain.extras?.[0]?.vat, 10920);
assert.equal(vatByRate(overwrittenAgain).high - baseVat.high, 10920);
assert.equal(overwrittenAgain.total - base.total, 52000 + 10920);
