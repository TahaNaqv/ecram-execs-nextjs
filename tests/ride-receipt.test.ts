import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { rideReceiptAssets } from "../lib/receipt/assets.ts";
import { plain, renderRideReceipt, type RideReceiptData } from "../lib/receipt/layout.ts";
import {
  automaticPlate,
  BLANK,
  plannedEnd,
  plannedKm,
  plannedTripMinutes,
  receiptCents,
  receiptDate,
  receiptFilename,
  receiptIssued,
  receiptKm,
  receiptMoney,
  receiptParty,
  receiptStatus,
  receiptTime,
  rideFigures,
  rideTimes,
  type TripFacts,
} from "../lib/receipt/rules.ts";

const trip = (over: Partial<TripFacts> = {}): TripFacts => ({
  service: "airport_transfer",
  pickupAt: "2026-12-27 10:21:00",
  durationHours: null,
  blockMinutes: null,
  distanceMeters: null,
  driveSeconds: null,
  ...over,
});

test("dates are dd-mm-yyyy and times hh:mm, read from the Dutch wall clock as stored", () => {
  assert.equal(receiptDate("2026-12-27 10:21:00"), "27-12-2026");
  assert.equal(receiptTime("2026-12-27 10:21:00"), "10:21");
  assert.equal(receiptDate("2026-03-01T00:05"), "01-03-2026");
  assert.equal(receiptTime("2026-03-01T00:05"), "00:05");
  assert.equal(receiptDate(null), BLANK);
  assert.equal(receiptTime("soon"), BLANK);
});

test("distance has one decimal and a comma", () => {
  assert.equal(receiptKm(57.3), "57,3 km");
  assert.equal(receiptKm(57.349), "57,3 km");
  assert.equal(receiptKm(57.96), "58,0 km");
  assert.equal(receiptKm(0), "0,0 km");
  assert.equal(receiptKm(1234.5), "1234,5 km");
  assert.equal(receiptKm(null), BLANK);
  assert.equal(receiptKm(Number.NaN), BLANK);
});

test("money reads EUR 2.026,91", () => {
  assert.equal(receiptMoney("€\u00a02.026,91"), "EUR 2.026,91");
  assert.equal(receiptMoney("From € 900,00"), "From EUR 900,00");
  assert.equal(receiptMoney("€ 78,00 (+ 21% VAT: € 16,38)"), "EUR 78,00 (+ 21% VAT: EUR 16,38)");
  assert.equal(receiptMoney("-€ 12,50"), "-EUR 12,50");
  assert.equal(receiptMoney("On Request"), "On Request");
  assert.equal(receiptCents(202691), "EUR 2.026,91");
  assert.equal(receiptCents(1250), "EUR 12,50");
  assert.equal(receiptCents(5), "EUR 0,05");
  assert.equal(receiptCents(123456789), "EUR 1.234.567,89");
  assert.equal(receiptCents(-1250), "-EUR 12,50");
});

test("the status is plain English capitals", () => {
  assert.equal(receiptStatus("confirmed"), "CONFIRMED");
  assert.equal(receiptStatus("completed"), "COMPLETED");
  assert.equal(receiptStatus("new"), "BEING REVIEWED");
  assert.equal(receiptStatus("cancelled"), "CANCELLED");
  assert.equal(receiptStatus("on_hold"), "ON HOLD");
  assert.equal(receiptStatus(null), BLANK);
});

test("the party reads as on the client's sample", () => {
  assert.equal(receiptParty(2, 1, 0), "2 guests | 1 bag (1 large, 0 small)");
  assert.equal(receiptParty(1, 2, 3), "1 guest | 5 bags (2 large, 3 small)");
  assert.equal(receiptParty(4, null, null), "4 guests");
  assert.equal(receiptParty(null, null, null), BLANK);
});

test("the file is named after the reference", () => {
  assert.equal(receiptFilename("EE-QNV7HN"), "ride-receipt-EE-QNV7HN.pdf");
  assert.equal(receiptFilename('EE-"../x'), "ride-receipt-EE-x.pdf");
});

test("end time: the booking's trip length, then the hours of an hourly booking, then the planned drive and waits", () => {
  assert.equal(plannedEnd(trip({ blockMinutes: 85, driveSeconds: 3000 })), "2026-12-27T11:46");
  assert.equal(plannedEnd(trip({ service: "hourly", durationHours: 4 })), "2026-12-27T14:21");
  // The team's own length wins over the hours
  assert.equal(plannedEnd(trip({ service: "hourly", durationHours: 4, blockMinutes: 300 })), "2026-12-27T15:21");
  // 50 min 1 s of driving is 51 minutes, plus 15 waiting
  assert.equal(plannedTripMinutes(trip({ driveSeconds: 3001, waitMinutes: 15 })), 66);
  assert.equal(plannedEnd(trip({ driveSeconds: 3001, waitMinutes: 15 })), "2026-12-27T11:27");
  // Past midnight
  assert.equal(plannedEnd(trip({ pickupAt: "2026-12-31 23:30:00", blockMinutes: 90 })), "2027-01-01T01:00");
});

test("end time is left blank when the booking says nothing about its length: no service default is printed", () => {
  assert.equal(plannedTripMinutes(trip()), null);
  assert.equal(plannedEnd(trip()), null);
  assert.equal(plannedEnd(trip({ service: "bespoke" })), null);
  assert.equal(plannedEnd(trip({ pickupAt: null, blockMinutes: 60 })), null);
  // An hourly booking's drive figure is not a trip length
  assert.equal(plannedEnd(trip({ service: "hourly", driveSeconds: 3000 })), null);
});

test("distance: the planned route to one decimal; none for an hourly booking", () => {
  assert.equal(plannedKm(trip({ distanceMeters: 57_312 })), 57.3);
  assert.equal(plannedKm(trip({ distanceMeters: 57_960 })), 58);
  assert.equal(plannedKm(trip({ distanceMeters: 0 })), null);
  assert.equal(plannedKm(trip()), null);
  assert.equal(plannedKm(trip({ service: "hourly", durationHours: 3, distanceMeters: 40_000 })), null);
});

const units = [
  { id: "escalade", modelKey: "escalade", plate: "x-123-yz" },
  { id: "audi-1", modelKey: "audi", plate: "AB-111-C" },
  { id: "audi-2", modelKey: "audi", plate: "AB-222-C" },
  { id: "rr-1", modelKey: "range_rover", plate: null },
  { id: "rr-2", modelKey: "range_rover", plate: "RR-001-X" },
  { id: "bare", modelKey: "hongqi", plate: " " },
];

test("plate: the car a driver is linked to at the pick-up, when it is of the booked model", () => {
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units, assignedAtPickup: [{ vehicleId: "audi-2" }] }), "AB-222-C");
  // A driver on another model at that time says nothing about this booking
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units, assignedAtPickup: [{ vehicleId: "escalade" }] }), null);
  // Two linked cars of the model for a booking of one car: it cannot be told which
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units, assignedAtPickup: [{ vehicleId: "audi-1" }, { vehicleId: "audi-2" }] }), null);
  // A booking for two cars prints both
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 2, units, assignedAtPickup: [{ vehicleId: "audi-2" }, { vehicleId: "audi-1" }] }), "AB-111-C, AB-222-C");
  // The same car linked twice (two drivers handing over) is one plate
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units, assignedAtPickup: [{ vehicleId: "audi-1" }, { vehicleId: "audi-1" }] }), "AB-111-C");
});

test("plate: else the booked model's only car with a plate, else blank", () => {
  assert.equal(automaticPlate({ bookedModels: ["escalade"], carCount: 1, units, assignedAtPickup: [] }), "X-123-YZ");
  assert.equal(automaticPlate({ bookedModels: ["range_rover"], carCount: 1, units, assignedAtPickup: [] }), "RR-001-X");
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units, assignedAtPickup: [] }), null);
  assert.equal(automaticPlate({ bookedModels: ["hongqi"], carCount: 1, units, assignedAtPickup: [] }), null);
  assert.equal(automaticPlate({ bookedModels: [], carCount: 1, units, assignedAtPickup: [{ vehicleId: "escalade" }] }), null);
  // Several cars booked and none linked: not guessed
  assert.equal(automaticPlate({ bookedModels: ["escalade"], carCount: 2, units, assignedAtPickup: [] }), null);
  assert.equal(automaticPlate({ bookedModels: ["escalade", "range_rover"], carCount: 2, units, assignedAtPickup: [] }), null);
});

test("the team's corrections are printed over the automatic values, field by field", () => {
  const auto = { pickupAt: "2026-12-27 10:21:00", endAt: "2026-12-27T11:46", km: 57.3, plate: "X-123-YZ" };
  assert.deepEqual(rideFigures(auto, { plate: null, startAt: null, endAt: null, km: null }), {
    date: "27-12-2026",
    start: "10:21",
    end: "11:46",
    distance: "57,3 km",
    plate: "X-123-YZ",
  });
  assert.deepEqual(rideFigures(auto, { plate: "zz-999-z", startAt: "2026-12-28 00:05:00", endAt: "2026-12-28 01:10:00", km: "61.0" }), {
    date: "28-12-2026",
    start: "00:05",
    end: "01:10",
    distance: "61,0 km",
    plate: "ZZ-999-Z",
  });
  // Only the distance corrected; a corrected 0 km is a value, not "empty"
  assert.equal(rideFigures(auto, { plate: null, startAt: null, endAt: null, km: "0.0" }).distance, "0,0 km");
  assert.equal(rideFigures(auto, { plate: "", startAt: null, endAt: null, km: "" }).plate, "X-123-YZ");
  // Nothing known and nothing corrected
  assert.deepEqual(rideFigures({ pickupAt: null, endAt: null, km: null, plate: null }, { plate: null, startAt: null, endAt: null, km: null }), {
    date: BLANK,
    start: BLANK,
    end: BLANK,
    distance: BLANK,
    plate: BLANK,
  });
});

const sample = (lines: number, long = false): RideReceiptData => ({
  reference: "EE-QNV7HN",
  status: "COMPLETED",
  date: "27-12-2026",
  start: "10:21",
  end: "11:46",
  distance: "57,3 km",
  plate: "X-123-YZ",
  client: { name: "Hina Ilyas (example)", email: "hina.ilyas@example.com", phone: "+31 3456786546", passengers: "2 guests | 1 bag (1 large, 0 small)" },
  pickup: long ? "Amsterdam Airport Schiphol, Aankomstpassage 1, Terminal 3, Arrivals Hall, 1118 AX Schiphol, The Netherlands ".repeat(3) : "Amsterdam Airport Schiphol",
  via: long ? ["Hotel Okura Amsterdam, Ferdinand Bolstraat 333, 1072 LH Amsterdam", "東京 \u{1F697} Müllerstraße"] : [],
  destination: "Rotterdam The Hague Airport",
  vehicle: "Cadillac Escalade IQ",
  lines: Array.from({ length: lines }, (_, i) => ({ label: `Fare line ${i + 1}${long ? " with a description long enough to need a second line on the page, and then some more words" : ""}`, value: "EUR 10,00" })),
  total: "EUR 2.026,91",
});

test("the receipt is drawn as one A4 page, also with a long fare list, long addresses and characters the fonts lack", async () => {
  const assets = await rideReceiptAssets();
  for (const data of [sample(6), sample(40, true), { ...sample(0), plate: "", end: "", distance: "" }, { ...sample(6), plate: "AB-111-C, AB-222-C, RR-001-X, X-123-YZ, ZZ-999-Z", end: "29-12-2026 17:25", paidTotal: true }]) {
    const bytes = await renderRideReceipt(data, assets);
    assert.equal(Buffer.from(bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 1);
    const { width, height } = pdf.getPage(0).getSize();
    assert.ok(Math.abs(width - 595.28) < 0.1 && Math.abs(height - 841.89) < 0.1);
    assert.equal(pdf.getTitle(), "Ride Receipt / Ritbewijs EE-QNV7HN");
  }
});

test("a return booking: the distance is both journeys', the end is the return journey's planned end, printed with its day", () => {
  const back = trip({ blockMinutes: 85, distanceMeters: 57_312, driveSeconds: 3_120, returnAt: "2026-12-29 16:00:00", legs: 2 });
  assert.equal(plannedKm(back), 114.6);
  assert.equal(plannedEnd(back), "2026-12-29T17:25");
  // Without the price's legs, a return pick-up alone says there are two journeys
  assert.equal(plannedKm(trip({ distanceMeters: 57_312, returnAt: "2026-12-29 16:00:00" })), 114.6);
  assert.equal(plannedKm(trip({ distanceMeters: 57_312, legs: 1 })), 57.3);
  const figures = rideFigures({ pickupAt: back.pickupAt, endAt: plannedEnd(back), returning: true, km: plannedKm(back), plate: null }, { plate: null, startAt: null, endAt: null, km: null });
  assert.equal(figures.date, "27-12-2026");
  assert.equal(figures.start, "10:21");
  assert.equal(figures.end, "29-12-2026 17:25");
  assert.equal(figures.distance, "114,6 km");
});

test("a corrected start with no corrected end moves the end with it; a return journey's end stays", () => {
  const auto = { pickupAt: "2026-12-27 10:21:00", endAt: "2026-12-27T11:46" };
  assert.deepEqual(rideTimes(auto, { startAt: "2026-12-27 10:40:00", endAt: null }), { start: "2026-12-27 10:40:00", end: "2026-12-27T12:05" });
  assert.deepEqual(rideTimes(auto, { startAt: "2026-12-27 10:40:00", endAt: "2026-12-27 11:30:00" }), { start: "2026-12-27 10:40:00", end: "2026-12-27 11:30:00" });
  assert.deepEqual(rideTimes(auto, { startAt: null, endAt: null }), { start: auto.pickupAt, end: auto.endAt });
  assert.deepEqual(rideTimes({ ...auto, endAt: null }, { startAt: "2026-12-27 10:40:00", endAt: null }), { start: "2026-12-27 10:40:00", end: null });
  const returning = { pickupAt: "2026-12-27 10:21:00", endAt: "2026-12-29T17:25", returning: true };
  assert.equal(rideTimes(returning, { startAt: "2026-12-27 10:40:00", endAt: null }).end, "2026-12-29T17:25");
});

test("plate: a driver's link is not used when another booking of the model overlaps; cars out of service do not count", () => {
  const fleet = [
    { id: "a", modelKey: "audi", plate: "A-001-AA" },
    { id: "b", modelKey: "audi", plate: "B-002-BB", inService: false },
    { id: "c", modelKey: "escalade", plate: "C-003-CC" },
  ];
  const base = { bookedModels: ["escalade"], carCount: 1, units: [...fleet, { id: "d", modelKey: "escalade", plate: "D-004-DD" }], assignedAtPickup: [{ vehicleId: "c" }] };
  assert.equal(automaticPlate(base), "C-003-CC");
  assert.equal(automaticPlate({ ...base, contested: true }), null);
  // The only car of the model in service: the overlap does not matter, there is no other car it could be
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units: fleet, assignedAtPickup: [], contested: true }), "A-001-AA");
  assert.equal(automaticPlate({ bookedModels: ["audi"], carCount: 1, units: fleet.map((unit) => ({ ...unit, inService: true })), assignedAtPickup: [] }), null);
});

test("customers get a receipt once the booking is confirmed, paid or completed", () => {
  for (const status of ["confirmed", "paid", "completed"]) assert.equal(receiptIssued(status), true);
  for (const status of ["new", "contacted", "quoted", "cancelled", "", null]) assert.equal(receiptIssued(status), false);
});

test("characters the fonts lack lose their accents before they become a question mark", () => {
  const latin1 = (ch: string) => (ch.codePointAt(0) ?? 0) < 0x100;
  const print = (text: string) => [...text.normalize("NFC")].map((ch) => (latin1(ch) ? ch : plain(ch, latin1))).join("");
  assert.equal(print("Ștefan Łukasz Nguyễn Çelik"), "Stefan Lukasz Nguyen Çelik");
  assert.equal(print("Dvořák ﬁnd Ｅ"), "Dvorák find E");
  assert.equal(print("Zoe\u0308"), "Zoë");
  assert.equal(print("Ло 李"), "?? ?");
});
