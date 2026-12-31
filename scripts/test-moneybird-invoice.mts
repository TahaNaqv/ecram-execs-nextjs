import assert from "node:assert/strict";
import { externalInvoiceUrl, isMoneybirdExternalInvoiceUrl, isMoneybirdLoginUrl, publicInvoiceUrl } from "@/lib/moneybird/config";
import { creditSplit, guestCustomerId, invoiceCents, invoiceGrossCents, invoiceLines, invoiceReference, netFromInclusive, rideSummary } from "@/lib/moneybird/invoice";
import en from "@/lib/i18n/dictionaries/en.json" with { type: "json" };
import { dueInterval } from "@/lib/moneybird/terms";
import type { Price } from "@/lib/pricing/rates";

const labels = { services: en.services, addOns: en.addOns };
const price = {
  version: "2027-01", segment: "public", exact: true,
  legs: [{ leg: "outward", at: "2026-11-14T10:00", day: "saturday", hours: 2, lines: [{ key: "audi", count: 1, rate: 9500, amount: 19000 }] }],
  rides: 19000, vat: 1710, fee: 1250, feeVat: 263,
  extras: [
    { key: "champagne", count: 1, unit: 7800, amount: 7800, vatRate: 0.21, vat: 1638 },
    { key: "chocolates", option: "classic", count: 1, unit: 4200, amount: 4200, vatRate: 0.21, vat: 882 },
    { key: "flowers", count: 1, unit: 6600, amount: 6600, vatRate: 0.09, vat: 594 },
    { key: "newspapers", count: 1, unit: 1500, amount: 1500, vatRate: 0.21, vat: 315 },
  ],
  extrasVat: 1638 + 882 + 594 + 315,
  total: 45752,
} as unknown as Price;
const booking = {
  reference: "EE-ABC123", service: "hourly", collection: "Schiphol", destination: null, durationHours: 2,
  pickupAt: "2026-11-14T10:00", returnAt: null, passengers: 2, vehicle: "audi", vehicles: [{ key: "audi", count: 1 }],
  locale: "en" as const, quotedAmount: "457.52", priceEstimate: price,
};
const sum = (lines: { cents: number }[]) => lines.reduce((n, l) => n + l.cents, 0);

// 1. The client's example: each line is excl. VAT; Moneybird's VAT brings the total back to the exact cents
const cents = invoiceCents(booking)!;
assert.equal(cents, 45752);
const lines = invoiceLines(booking, labels, cents);
assert.equal(invoiceGrossCents(lines), 45752);
assert.deepEqual(lines.map((l) => [l.cents, l.rate, l.ledger]), [
  [19000, "low", "rides"], [7800, "high", "extras"], [4200, "high", "extras"], [6600, "low", "extras"], [1500, "high", "extras"], [1250, "high", "extras"],
]);
assert.equal(lines.filter((l) => l.rate === "low").reduce((n, l) => n + l.cents, 0), 19000 + 6600);
console.log("example lines:", lines.map((l) => `${l.description} = ${l.cents}`).join(" | "));

// 2. The team set another price: two excl-VAT lines whose VAT-inclusive sum is the agreed total
const override = { ...booking, quotedAmount: "400.00" };
const o = invoiceLines(override, labels, invoiceCents(override)!);
assert.equal(invoiceGrossCents(o), 40000);
assert.equal(o.length, 2);
const lowGross = Math.round((40000 * (20710 + 7194)) / 45752);
assert.equal(o[0].cents, netFromInclusive(lowGross, "low"));

// 3. Bespoke: no snapshot, one 9% line whose inclusive total is the agreed price
const bespoke = { ...booking, service: "bespoke", priceEstimate: null, quotedAmount: "1234.56" };
const b = invoiceLines(bespoke, labels, invoiceCents(bespoke)!);
assert.equal(b.length, 1);
assert.equal(b[0].rate, "low");
assert.equal(invoiceGrossCents(b), 123456);

// 4. Extra kilometres: their own excl-VAT line; Moneybird's 9% still adds up to the receipt
const kmPrice = { ...price, legs: [{ ...price.legs[0], km: { distance: 300, lines: [{ key: "audi", count: 1, included: 100, extra: 40, rate: 50, amount: 2000 }] } }], rides: 21000, vat: 1890, total: 45752 + 2000 + 180 } as unknown as Price;
const km = invoiceLines({ ...booking, priceEstimate: kmPrice, quotedAmount: null }, labels, kmPrice.total);
assert.equal(invoiceGrossCents(km), kmPrice.total);
assert.equal(km[1].cents, 2000);
assert.equal(km[0].cents, 19000);

// 5. No amount: no invoice
assert.equal(invoiceCents({ quotedAmount: null, priceEstimate: null }), null);
assert.equal(invoiceCents({ quotedAmount: "0", priceEstimate: null }), null);

// 6. Credit with a cancellation fee: taken from each VAT group in proportion, the rest given back exactly
const groups = [{ key: "low", cents: 27904 }, { key: "high", cents: 17848 }];
const full = creditSplit(groups, 0);
assert.equal(sum(full), 45752);
const fee = creditSplit(groups, 5000);
assert.equal(sum(fee), 40752);
assert.equal(creditSplit(groups, 99999).length, 0);

// 7. Due dates, references, customer numbers
assert.equal(dueInterval({ part: "booking_fee", term: 3, today: "2026-11-13", tripEnd: "2026-11-20" }), 3);
assert.equal(dueInterval({ part: "rest", term: 7, today: "2026-11-13", tripEnd: "2026-11-20" }), 14);
assert.equal(dueInterval({ part: "full", term: null, today: "2026-11-13", tripEnd: "2026-11-20" }), 0);
assert.equal(invoiceReference("EE-ABC123", 1), "EE-ABC123");
assert.equal(invoiceReference("EE-ABC123", 2), "EE-ABC123-R2");
assert.equal(guestCustomerId("Jan@Example.com ", null), guestCustomerId("jan@example.com", ""));
assert.notEqual(guestCustomerId("jan@example.com", "Acme BV"), guestCustomerId("jan@example.com", null));
// 8. Factuur 2026-0076: transfer, close protection and the service fee go out excl. VAT
const factuurPrice = {
  ...price,
  legs: [{ leg: "outward", at: "2026-12-04T10:36", day: "friday", hours: 2, lines: [{ key: "audi", count: 1, rate: 24000, amount: 48000 }] }],
  rides: 48000,
  vat: 4320,
  extras: [{ key: "cp_8h_1officer", count: 1, unit: 100000, amount: 100000, vatRate: 0.21, vat: 21000 }],
  extrasVat: 21000,
  total: 174833,
} as unknown as Price;
const factuur = invoiceLines(
  { ...booking, reference: "2026-0076", service: "point_to_point", collection: "Amsterdam", destination: "Schiphol", durationHours: null, quotedAmount: "1748.33", priceEstimate: factuurPrice },
  labels,
  174833,
);
assert.deepEqual(factuur.map((line) => [line.cents, line.rate]), [
  [48000, "low"],
  [100000, "high"],
  [1250, "high"],
]);
assert.equal(invoiceGrossCents(factuur), 174833);
const hosted = "https://moneybird.com/123/external/999/abc/sales_invoice";
const login = "https://moneybird.com/123/sales_invoices/999";
assert.equal(isMoneybirdLoginUrl(login), true);
assert.equal(isMoneybirdLoginUrl(hosted), false);
assert.equal(publicInvoiceUrl({ url: login, public_url: hosted }), hosted);
assert.equal(publicInvoiceUrl({ url: login, moneybirdId: "999" }), null);
assert.equal(isMoneybirdExternalInvoiceUrl(hosted), true);
assert.equal(isMoneybirdExternalInvoiceUrl(login), false);
assert.equal(externalInvoiceUrl({ url: login, public_url: hosted }), hosted);
assert.equal(externalInvoiceUrl({ url: login, payment_url: "https://moneybird.com/123/pay/999" }), null);

console.log("summary nl:", rideSummary({ ...booking, locale: "nl" }, labels));
console.log("all invoice unit checks passed");
