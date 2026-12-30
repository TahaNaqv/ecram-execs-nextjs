import assert from "node:assert/strict";
import test from "node:test";
import {
  allocatePayment,
  dueInterval,
  grossOf,
  grossOfLines,
  monthsOn,
  payNow,
  paymentWindow,
  pickWorkflow,
  restInvoiceDue,
  restLines,
  termFor,
  tripEndDay,
  workflowKind,
  type TermLine,
} from "../lib/moneybird/terms.ts";

test("payment windows are 3 or 7 days only", () => {
  assert.equal(paymentWindow(3), 3);
  assert.equal(paymentWindow(7), 7);
  for (const days of [0, 14, 30, null, undefined]) assert.equal(paymentWindow(days), null);
});

test("an invoice takes the account's window on the day it is made", () => {
  assert.equal(termFor(7, 3), 7); // the account moved from 3 to 7 after the booking
  assert.equal(termFor(3, 7), 3);
  assert.equal(termFor(null, 7), 7); // the account lost its window: the booking's own still counts for its invoices
  assert.equal(termFor(null, null), 3);
  assert.equal(termFor(30, 14), 3);
});

test("the booking fee is due the window after the invoice date", () => {
  assert.equal(dueInterval({ part: "booking_fee", term: 3, today: "2026-12-30", tripEnd: "2027-09-01" }), 3);
  assert.equal(dueInterval({ part: "booking_fee", term: 7, today: "2026-12-30", tripEnd: "2027-01-02" }), 7);
});

test("the rest of the fare is due the window after the trip", () => {
  assert.equal(dueInterval({ part: "rest", term: 3, today: "2026-12-30", tripEnd: "2027-01-10" }), 14);
  assert.equal(dueInterval({ part: "rest", term: 7, today: "2026-12-30", tripEnd: "2027-01-10" }), 18);
  // A company's single invoice (no fee to split off) follows the same rule
  assert.equal(dueInterval({ part: "full", term: 7, today: "2026-12-30", tripEnd: "2027-01-10" }), 18);
  // Invoiced after the trip: never before today
  assert.equal(dueInterval({ part: "rest", term: 3, today: "2027-01-12", tripEnd: "2027-01-10" }), 1);
  assert.equal(dueInterval({ part: "rest", term: 3, today: "2027-02-01", tripEnd: "2027-01-10" }), 0);
  // No date on the booking: the window after the invoice date
  assert.equal(dueInterval({ part: "rest", term: 7, today: "2026-12-30", tripEnd: null }), 7);
});

test("paid in full on confirmation: due on the invoice date", () => {
  for (const part of ["full", "booking_fee", "rest"] as const) assert.equal(dueInterval({ part, term: null, today: "2026-12-30", tripEnd: "2027-06-01" }), 0);
});

test("the trip has taken place on the return journey's day", () => {
  assert.equal(tripEndDay("2027-03-01T09:00", null), "2027-03-01");
  assert.equal(tripEndDay("2027-03-01T09:00", "2027-03-04T18:00"), "2027-03-04");
  assert.equal(tripEndDay("2027-03-01 09:00:00", "2027-02-01T18:00"), "2027-03-01"); // a return before the pick-up is ignored
  assert.equal(tripEndDay(null, null), null);
});

test("the rest is invoiced once the trip is six months away", () => {
  assert.equal(monthsOn("2026-08-31", 6), "2027-02-28");
  assert.equal(monthsOn("2026-12-30", 6), "2027-06-30");
  assert.equal(restInvoiceDue("2027-06-30T10:00", "2026-12-30"), true); // exactly six months
  assert.equal(restInvoiceDue("2027-07-01T10:00", "2026-12-30"), false);
  assert.equal(restInvoiceDue("2027-07-01T10:00", "2027-01-01"), true); // … and two days later it is
  assert.equal(restInvoiceDue("2027-02-28T10:00", "2026-08-31"), true);
  assert.equal(restInvoiceDue("2027-03-01T10:00", "2026-08-31"), false);
  assert.equal(restInvoiceDue(null, "2026-12-30"), true);
});

const ride: TermLine = { description: "EE-1 · Airport Transfer", cents: 19000, rate: "low", ledger: "rides" };
const cp: TermLine = { description: "Close protection", cents: 50000, rate: "high", ledger: "extras" };
const fee: TermLine = { description: "Service fee", cents: 1250, rate: "high", ledger: "extras" };

test("the booking fee with VAT is €15.13", () => {
  assert.equal(grossOf(1250, "high"), 1513);
});

test("rest of the fare: the fee's own line goes, and the two invoices add up to the booking", () => {
  const all = [ride, cp, fee];
  const total = grossOfLines(all);
  const rest = restLines(all, 1250, "Service fee", total - 1513);
  assert.deepEqual(rest, [ride, cp]);
  assert.equal(grossOfLines(rest!) + grossOf(1250, "high"), total);
});

test("rest of the fare: an agreed price has the fee inside its 21% line", () => {
  const agreed: TermLine[] = [
    { description: "EE-1 · agreed", cents: 40000, rate: "low", ledger: "rides" },
    { description: "Service fee and add-ons (agreed price)", cents: 9000, rate: "high", ledger: "extras" },
  ];
  const total = grossOfLines(agreed);
  const rest = restLines(agreed, 1250, "Service fee", total - 1513);
  assert.ok(rest);
  assert.equal(rest!.length, 2);
  // 21% cannot land on every cent: here a cent moves on the 9% line so the two invoices still add up to the booking
  assert.ok(Math.abs(rest![0].cents - 40000) <= 1);
  assert.ok(Math.abs(rest![1].cents - 7750) <= 3);
  assert.equal(grossOfLines(rest!), total - 1513);
});

test("rest of the fare: no 21% line to take the fee from means one invoice", () => {
  assert.equal(restLines([ride], 1250, "Service fee", grossOfLines([ride]) - 1513), null);
  assert.equal(restLines([ride, { ...fee, cents: 800 }], 1250, "Service fee", 1), null);
  assert.equal(restLines([fee], 1250, "Service fee", 0), null); // nothing but the fee
  assert.equal(restLines([ride, fee], 0, "Service fee", 100), null);
});

test("one online payment goes to the booking fee's invoice first", () => {
  assert.deepEqual(allocatePayment(1513, { open: 1513, already: 0 }, null), { fee: 1513, main: 0, left: 0 });
  assert.deepEqual(allocatePayment(60000, { open: 1513, already: 0 }, { open: 58487, already: 0 }), { fee: 1513, main: 58487, left: 0 });
  // The fee was paid by bank transfer meanwhile: everything goes to the rest
  assert.deepEqual(allocatePayment(58487, { open: 0, already: 0 }, { open: 58487, already: 0 }), { fee: 0, main: 58487, left: 0 });
  // A run that stopped after the fee's invoice: nothing is put on it twice
  assert.deepEqual(allocatePayment(60000, { open: 0, already: 1513 }, { open: 58487, already: 0 }), { fee: 0, main: 58487, left: 0 });
  // No main invoice yet (the trip is more than six months away): what does not fit is left for later
  assert.deepEqual(allocatePayment(2000, { open: 1513, already: 0 }, null), { fee: 1513, main: 0, left: 487 });
  // Only a main invoice (everyone who is not on a window): as before
  assert.deepEqual(allocatePayment(60000, null, { open: 60000, already: 0 }), { fee: 0, main: 60000, left: 0 });
});

const workflows = [
  { id: "1", name: "Standaard", type: "InvoiceWorkflow", language: "en", active: true, default: true },
  { id: "2", name: "Ride Invoice (3 days)", type: "InvoiceWorkflow", language: "en", active: true },
  { id: "3", name: "Ride Receipt", type: "InvoiceWorkflow", language: "en", active: true },
  { id: "4", name: "Standaard", type: "EstimateWorkflow", language: "nl", active: true, default: true },
];

test("workflow: by the window", () => {
  assert.equal(workflowKind(3), "corporate3");
  assert.equal(workflowKind(7), "corporate7");
  assert.equal(workflowKind(null), "public");
});

test("workflow: found by name, never an estimate workflow", () => {
  assert.equal(pickWorkflow(workflows, "corporate3"), "2");
  assert.equal(pickWorkflow(workflows, "public"), "3");
  // No 7-day workflow yet: the 3-day one (the due date is set on the invoice itself)
  assert.equal(pickWorkflow(workflows, "corporate7"), "2");
  assert.equal(pickWorkflow([...workflows, { id: "5", name: "Ride Invoice (7 days)", type: "InvoiceWorkflow", active: true }], "corporate7"), "5");
  assert.equal(pickWorkflow([workflows[0], workflows[3]], "corporate3"), "1"); // the default invoice workflow
  assert.equal(pickWorkflow([workflows[3]], "public"), undefined);
  assert.equal(pickWorkflow([{ ...workflows[1], active: false }, workflows[0]], "corporate3"), "1");
});

test("workflow: names not recognised: an English one before a Dutch default", () => {
  const dutchDefault = { id: "6", name: "Standaard", type: "InvoiceWorkflow", language: "nl", active: true, default: true };
  const english = { id: "7", name: "Corporate NET3", type: "InvoiceWorkflow", language: "en", active: true };
  assert.equal(pickWorkflow([dutchDefault, english], "public"), "7");
  assert.equal(pickWorkflow([dutchDefault, english, { ...english, id: "8", default: true }], "corporate3"), "8");
  assert.equal(pickWorkflow([dutchDefault], "corporate7"), "6"); // nothing English: still the default
  // An English workflow named for companies is not a private client's
  assert.equal(pickWorkflow([dutchDefault, { ...english, id: "9", name: "Corporate (3 days)" }], "public"), "6");
});

test("workflow: the server's id wins while Moneybird still has it", () => {
  assert.equal(pickWorkflow(workflows, "public", { public: "1" }), "1");
  assert.equal(pickWorkflow(workflows, "corporate7", { corporate7: " 3 " }), "3");
  assert.equal(pickWorkflow(workflows, "public", { public: "999" }), "3"); // removed in Moneybird: by name instead
  assert.equal(pickWorkflow(workflows, "public", { public: "4" }), "3"); // an estimate workflow is never used
  assert.equal(pickWorkflow(null, "public", { public: "77" }), "77"); // Moneybird could not be asked
  assert.equal(pickWorkflow(null, "public"), undefined);
});

test("Pay now pays the booking fee invoice first, then the rest, never both at once", () => {
  // Both open: the fee alone
  assert.deepEqual(payNow({ fee: 1513, main: 44239 }, 0), { cents: 1513, part: "booking_fee" });
  // The fee is paid: the rest
  assert.deepEqual(payNow({ fee: 0, main: 44239 }, 0), { cents: 44239, part: "rest" });
  // The fee was paid online a moment ago and is not on its invoice yet: the rest, in full
  assert.deepEqual(payNow({ fee: 1513, main: 44239 }, 1513), { cents: 44239, part: "rest" });
  // More than six months ahead: only the fee's invoice exists; once paid, nothing is due
  assert.deepEqual(payNow({ fee: 1513, main: null }, 0), { cents: 1513, part: "booking_fee" });
  assert.deepEqual(payNow({ fee: 0, main: null }, 0), { cents: 0, part: null });
  // One invoice for everything: as before
  assert.deepEqual(payNow({ fee: null, main: 45752 }, 0), { cents: 45752, part: null });
  assert.deepEqual(payNow({ fee: null, main: 45752 }, 50000), { cents: 0, part: null });
  // What it asks for is what the recording puts on that invoice
  const ask = payNow({ fee: 1513, main: 44239 }, 0);
  assert.deepEqual(allocatePayment(ask.cents, { open: 1513, already: 0 }, { open: 44239, already: 0 }), { fee: 1513, main: 0, left: 0 });
});
