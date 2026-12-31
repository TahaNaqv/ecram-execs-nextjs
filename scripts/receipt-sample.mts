/**
 * Draws a sample ride receipt from fixture data, to look at the layout without a booking or a database:
 *   node --experimental-strip-types scripts/receipt-sample.mts [out.pdf] [many|blank]
 * "many" adds a long fare list and long addresses, to see the page tighten and wrap; "blank" is a booking with nothing
 * automatic to print (no end, distance or plate), long names in other scripts and one payment's amount.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { rideReceiptAssets } from "../lib/receipt/assets.ts";
import { renderRideReceipt, type RideReceiptData } from "../lib/receipt/layout.ts";
import { plannedEnd, plannedKm, receiptFilename, receiptMoney, receiptParty, receiptStatus, rideFigures, type TripFacts } from "../lib/receipt/rules.ts";

const out = process.argv[2] ?? path.join(process.cwd(), receiptFilename("EE-QNV7HN"));
const many = process.argv[3] === "many";

const trip: TripFacts = { service: "airport_transfer", pickupAt: "2026-12-27 10:21:00", durationHours: null, blockMinutes: 85, distanceMeters: 57_312, driveSeconds: 3_120 };
const figures = rideFigures({ pickupAt: trip.pickupAt, endAt: plannedEnd(trip), km: plannedKm(trip), plate: "X-123-YZ" }, { plate: null, startAt: null, endAt: null, km: null });

const lines = [
  { label: "Chauffeur service", value: "€ 760,00" },
  { label: "BTW / VAT 9%", value: "€ 68,40" },
  { label: "1 × Moët & Chandon Brut Impérial (75cl)", value: "€ 78,00" },
  { label: "Private Security: One Close Protection Officer (12 Hours)", value: "From € 900,00" },
  { label: "Service fee", value: "€ 12,50" },
  { label: "BTW / VAT 21% (service fee / add-ons / close protection)", value: "€ 208,01" },
];
const extra = Array.from({ length: 12 }, (_, i) => ({
  label: i === 3 ? "Waiting time at the second stop while the party visits the venue, charged per started quarter of an hour as agreed with the booking manager by telephone (excl. VAT)" : `Additional charge ${i + 1} (excl. VAT)`,
  value: `€ ${(i + 1) * 15},00`,
}));

const data: RideReceiptData = {
  reference: "EE-QNV7HN",
  status: receiptStatus("completed"),
  ...figures,
  client: { name: "Hina Ilyas (example)", email: "hina.ilyas@example.com", phone: "+31 3456786546", passengers: receiptParty(2, 1, 0) },
  pickup: many ? "Amsterdam Airport Schiphol, Aankomstpassage 1, Terminal 3, Arrivals Hall, 1118 AX Schiphol, The Netherlands" : "Amsterdam Airport Schiphol",
  via: many ? ["Hotel Okura Amsterdam, Ferdinand Bolstraat 333, 1072 LH Amsterdam"] : [],
  destination: many ? "Rotterdam The Hague Airport, Rotterdam Airportplein 60, 3045 AP Rotterdam, The Netherlands" : "Rotterdam The Hague Airport",
  vehicle: "Cadillac Escalade IQ",
  lines: (many ? [...lines, ...extra] : lines).map((line) => ({ label: line.label, value: receiptMoney(line.value) })),
  total: receiptMoney("€ 2.026,91"),
};

const blank: RideReceiptData = {
  reference: "EE-AB12CD",
  status: receiptStatus("confirmed"),
  ...rideFigures({ pickupAt: "2027-07-03 18:00:00", endAt: null, km: null, plate: null }, { plate: null, startAt: null, endAt: null, km: null }),
  client: {
    name: "Société Générale Événements & Zoë Çelik-Ångström, Ștefan Łukasz Nguyễn",
    email: "a.very.long.mailbox.name.for.the.events.department@subsidiary.example-corporation.com",
    phone: "+33 1 23 45 67 89",
    passengers: receiptParty(7, 4, 3),
  },
  pickup: "Hotel De L'Europe, Nieuwe Doelenstraat 2-14, 1012 CP Amsterdam",
  destination: "As directed (4 hours)",
  returnPickup: "04-07-2027 09:30",
  vehicle: "2 x Hongqi E-HS9, Audi E-Tron GT",
  lines: [
    { label: "Service fee", value: "EUR 12,50" },
    { label: "BTW / VAT 21% (service fee)", value: "EUR 2,63" },
    { label: "Refunded", value: "-EUR 5,00" },
  ],
  total: "EUR 10,13",
  paidTotal: true,
};

const bytes = await renderRideReceipt(process.argv[3] === "blank" ? blank : data, await rideReceiptAssets());
await writeFile(out, bytes);
console.log(`${out} (${bytes.byteLength} bytes)`);
