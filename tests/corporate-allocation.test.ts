import assert from "node:assert/strict";
import test from "node:test";
import { allocatePaidAmount, checkoutIsDead, coversTotal, earliestOpenDue, lineBalance, oldestFirst } from "../lib/corporate/allocation.ts";

const line = (requestId: string, unpaidCents: number, pickupAt: string | null = null) => ({ requestId, reference: `EE-${requestId}`, unpaidCents, pickupAt });

test("the amount actually paid is spread over the lines in order, each capped at what it has open", () => {
  const { allocations, surplusCents } = allocatePaidAmount(30000, [line("a", 12000), line("b", 15000), line("c", 9000)]);
  assert.deepEqual(allocations.map((a) => [a.requestId, a.cents]), [["a", 12000], ["b", 15000], ["c", 3000]]);
  assert.equal(surplusCents, 0);
});

test("a payment for exactly what is open settles every line", () => {
  const { allocations, surplusCents } = allocatePaidAmount(1513 + 20000, [line("fee", 1513), line("ride", 20000)]);
  assert.deepEqual(allocations.map((a) => a.cents), [1513, 20000]);
  assert.equal(surplusCents, 0);
});

test("more paid than is due: the rest is a surplus, never booked on a line", () => {
  const { allocations, surplusCents } = allocatePaidAmount(50000, [line("a", 12000), line("b", 8000)]);
  assert.equal(allocations.reduce((sum, a) => sum + a.cents, 0), 20000);
  assert.equal(surplusCents, 30000);
});

test("nothing due any more: the whole payment is a surplus", () => {
  assert.deepEqual(allocatePaidAmount(1513, []), { allocations: [], surplusCents: 1513 });
  assert.deepEqual(allocatePaidAmount(1513, [line("a", 0)]), { allocations: [], surplusCents: 1513 });
});

test("a booking never gets two shares of one payment, and bad amounts allocate nothing", () => {
  const twice = allocatePaidAmount(5000, [line("a", 2000), line("a", 2000)]);
  assert.deepEqual(twice.allocations.map((a) => a.cents), [2000]);
  assert.equal(twice.surplusCents, 3000);
  assert.deepEqual(allocatePaidAmount(Number.NaN, [line("a", 2000)]), { allocations: [], surplusCents: 0 });
  assert.deepEqual(allocatePaidAmount(-5, [line("a", 2000)]), { allocations: [], surplusCents: 0 });
});

test("oldest ride first, undated rides last, the reference settles a tie", () => {
  const sorted = oldestFirst([line("c", 1, null), line("b", 1, "2027-02-03T10:00"), line("a", 1, "2027-01-20T08:00"), line("d", 1, "2027-01-20T08:00")]);
  assert.deepEqual(sorted.map((l) => l.requestId), ["a", "d", "b", "c"]);
});

test("a booking is paid only when what was received covers its whole total", () => {
  assert.equal(coversTotal(1513, 21513), false);
  assert.equal(coversTotal(21512, 21513), false);
  assert.equal(coversTotal(21513, 21513), true);
  assert.equal(coversTotal(30000, 21513), true);
  // No total on record: never "paid"
  assert.equal(coversTotal(5000, 0), false);
});

test("a paid booking fee does not hide the rest of the fare invoiced later", () => {
  // Only the fee is invoiced, and it was paid through the month
  const feeOnly = lineBalance({ amountCents: 1513, flaggedPaid: false, paymentsCents: 1513, moneybirdPaidCents: 1513, hasPayments: true, hasInvoices: true });
  assert.deepEqual(feeOnly, { paidCents: 1513, unpaidCents: 0 });
  // The rest of the fare is invoiced later: the line is open again for exactly the rest, also on a booking still marked paid
  for (const flaggedPaid of [false, true]) {
    const withRest = lineBalance({ amountCents: 1513 + 20000, flaggedPaid, paymentsCents: 1513, moneybirdPaidCents: 1513, hasPayments: true, hasInvoices: true });
    assert.deepEqual(withRest, { paidCents: 1513, unpaidCents: 20000 });
  }
});

test("a booking marked paid by hand, with no payment and no invoice on record, stays paid", () => {
  assert.deepEqual(lineBalance({ amountCents: 18000, flaggedPaid: true, paymentsCents: 0, moneybirdPaidCents: 0, hasPayments: false, hasInvoices: false }), { paidCents: 18000, unpaidCents: 0 });
  // The same without the mark is open
  assert.deepEqual(lineBalance({ amountCents: 18000, flaggedPaid: false, paymentsCents: 0, moneybirdPaidCents: 0, hasPayments: false, hasInvoices: false }), { paidCents: 0, unpaidCents: 18000 });
  // Marked paid, but its invoice is open in Moneybird and nothing came in: the invoice decides
  assert.deepEqual(lineBalance({ amountCents: 18000, flaggedPaid: true, paymentsCents: 0, moneybirdPaidCents: 0, hasPayments: false, hasInvoices: true }), { paidCents: 0, unpaidCents: 18000 });
});

test("received is the larger of the online payments and what Moneybird has, never more than the line", () => {
  assert.deepEqual(lineBalance({ amountCents: 10000, flaggedPaid: false, paymentsCents: 4000, moneybirdPaidCents: 6000, hasPayments: true, hasInvoices: true }), { paidCents: 6000, unpaidCents: 4000 });
  assert.deepEqual(lineBalance({ amountCents: 10000, flaggedPaid: false, paymentsCents: 12000, moneybirdPaidCents: 0, hasPayments: true, hasInvoices: true }), { paidCents: 10000, unpaidCents: 0 });
});

test("the month shows the earliest due date of an invoice that is still open, or none", () => {
  const invoices = [
    { dueOn: "2027-01-05", unpaidCents: 0 },
    { dueOn: "2027-01-24", unpaidCents: 20000 },
    { dueOn: "2027-01-12", unpaidCents: 1513 },
    { dueOn: null, unpaidCents: 500 },
  ];
  assert.equal(earliestOpenDue(invoices), "2027-01-12");
  assert.equal(earliestOpenDue([{ dueOn: "2027-01-05", unpaidCents: 0 }]), null);
  assert.equal(earliestOpenDue([]), null);
});

test("a checkout id is forgotten only when Mollie says it can never be paid", () => {
  for (const status of ["canceled", "expired", "failed"]) assert.equal(checkoutIsDead(status), true);
  for (const status of ["open", "pending", "authorized", "paid", "", null, undefined]) assert.equal(checkoutIsDead(status), false);
});
