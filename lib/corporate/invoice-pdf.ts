import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { invoiceLines, lineGrossCents, type InvoiceLabels } from "@/lib/moneybird/invoice";
import type { Price } from "@/lib/pricing/rates";
import { consolidatedVat } from "./invoice-receipt";
import { eurosNl, PdfDoc, wrapPdfText } from "./pdf-doc";
import type { ConsolidatedInvoice } from "./portal-invoices";

type CorporatePaymentTerms = 3 | 7;

function corporatePaymentTerms(value: unknown): CorporatePaymentTerms {
  const days = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return days === 7 ? 7 : 3;
}

const NAVY = "0.039 0.086 0.220";
const INK = "0.063 0.133 0.310";
const MUTED = "0.35 0.40 0.52";
const WHITE = "1 1 1";
const RULE = "0.78 0.81 0.88";
const ROW = "0.96 0.97 0.99";

const LABELS: InvoiceLabels = {
  services: {
    airport_transfer: "Airport Transfer",
    business_travel: "Business Travel",
    hourly: "Hourly / As Directed",
    private_occasion: "Private Occasion",
    bespoke: "Bespoke Programme",
  },
  addOns: {
    trailer: "Luggage Trailer",
    champagne: "Champagne",
    chocolates: "Chocolates",
    flowers: "Flowers",
    newspapers: "Newspapers",
    chocolatesClassic: "Classic Selection",
    chocolatesDairyFree: "Dietary-Safe Selection",
    closeProtectionPrefix: "Private Security",
    cp_8h_1officer: "One Close Protection Officer (8 Hours)",
    cp_12h_1officer: "One Close Protection Officer (12 Hours)",
    cp_24h_2officers: "Close Protection Officer (24 Hour Coverage)",
    cp_advance_risk: "Two Close Protection Officers (8 Hours)",
    cp_risk_assessment_addon: "Security Advance Planning & Risk Assessment",
  },
};

export type InvoiceParty = {
  companyName: string;
  kvkNumber: string;
  vatNumber: string;
  billingEmail: string;
  address: string;
  paymentTermsDays: CorporatePaymentTerms | null;
};

export type InvoiceItem = {
  when: string;
  reference: string;
  passengerPo: string;
  poReference: string;
  description: string;
  payment: string;
  vatPct: 9 | 21;
  netCents: number;
  totalCents: number;
};

export type StatementRow = {
  period: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  bookings: number;
  netCents: number;
  vatCents: number;
  totalCents: number;
  paidCents: number;
  unpaidCents: number;
  status: "Open" | "Paid";
};

function termsLabel(days: CorporatePaymentTerms | null) {
  return `${days === 7 ? 7 : 3} days`;
}

function termsFromDates(issueDate: string, dueDate: string | null): CorporatePaymentTerms | null {
  if (!dueDate) return null;
  const days = Math.round((Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${issueDate}T00:00:00Z`)) / 86_400_000);
  return days === 7 ? 7 : days === 3 ? 3 : null;
}

function day(value: string | null | undefined) {
  if (!value) return "NA";
  return value.slice(0, 10);
}

function routeOf(booking: {
  collection: string | null;
  destination: string | null;
  destinations: string[] | null;
  durationHours: number | null;
}) {
  const places = [booking.collection, ...(booking.destinations ?? [])]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  const dropoff = booking.destination?.trim();
  if (dropoff && dropoff !== places[places.length - 1]) places.push(dropoff);
  if (places.length >= 2) return `${places[0]} -> ${places.slice(1).join(" -> ")}`;
  if (places.length === 1) return places[0];
  if (booking.durationHours) return `${booking.durationHours} hours, as directed`;
  return "Chauffeur service";
}

function whenOf(pickupAt: string | null) {
  if (!pickupAt) return "NA";
  return pickupAt.slice(0, 16).replace("T", " ");
}

export async function invoiceParty(accountId: string, paymentTermsDays: CorporatePaymentTerms | null): Promise<InvoiceParty> {
  const [row] = await db
    .select({
      companyName: schema.corporateContacts.companyName,
      kvkNumber: schema.corporateContacts.kvkNumber,
      vatNumber: schema.corporateContacts.vatNumber,
      billingEmail: schema.corporateContacts.billingEmail,
      invoiceEmail: schema.corporateContacts.invoiceEmail,
      email: schema.corporateContacts.email,
      street: schema.corporateContacts.billingStreet,
      postcode: schema.corporateContacts.billingPostcode,
      city: schema.corporateContacts.billingCity,
      country: schema.corporateContacts.billingCountry,
      paymentTermsDays: schema.corporateContacts.paymentTermsDays,
    })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  const address = [row?.street, [row?.postcode, row?.city].filter(Boolean).join(" "), row?.country || "NL"].filter(Boolean).join(", ");
  return {
    companyName: row?.companyName?.trim() || "Corporate account",
    kvkNumber: row?.kvkNumber?.trim() || "NA",
    vatNumber: row?.vatNumber?.trim() || "NA",
    billingEmail: row?.billingEmail?.trim() || row?.invoiceEmail?.trim() || row?.email || "NA",
    address: address || "NA",
    paymentTermsDays: (() => {
      const days = corporatePaymentTerms(paymentTermsDays ?? row?.paymentTermsDays);
      return days;
    })(),
  };
}

export async function invoiceItems(invoice: ConsolidatedInvoice): Promise<InvoiceItem[]> {
  const ids = invoice.lines.map((line) => line.requestId);
  if (ids.length === 0) return [];
  const bookings = await db
    .select({
      id: schema.quoteRequests.id,
      reference: schema.quoteRequests.reference,
      pickupAt: schema.quoteRequests.pickupAt,
      collection: schema.quoteRequests.collection,
      destination: schema.quoteRequests.destination,
      destinations: schema.quoteRequests.destinations,
      durationHours: schema.quoteRequests.durationHours,
      passengerName: schema.quoteRequests.passengerName,
      name: schema.quoteRequests.name,
      poReference: schema.quoteRequests.poReference,
      service: schema.quoteRequests.service,
      vehicle: schema.quoteRequests.vehicle,
      vehicles: schema.quoteRequests.vehicles,
      locale: schema.quoteRequests.locale,
      quotedAmount: schema.quoteRequests.quotedAmount,
      priceEstimate: schema.quoteRequests.priceEstimate,
      returnAt: schema.quoteRequests.returnAt,
      passengers: schema.quoteRequests.passengers,
    })
    .from(schema.quoteRequests)
    .where(inArray(schema.quoteRequests.id, ids));
  const charges = await db
    .select({
      requestId: schema.bookingCharges.requestId,
      description: schema.bookingCharges.description,
      amountCents: schema.bookingCharges.amountCents,
      vatBasisPoints: schema.bookingCharges.vatBasisPoints,
      billing: schema.bookingCharges.billing,
      status: schema.bookingCharges.status,
    })
    .from(schema.bookingCharges)
    .where(and(inArray(schema.bookingCharges.requestId, ids), eq(schema.bookingCharges.status, "active")));
  const byId = new Map(bookings.map((row) => [row.id, row]));
  const chargesById = new Map<string, { description: string; cents: number; vatBasisPoints: number }[]>();
  for (const charge of charges) {
    if (charge.billing === "separate") continue;
    const list = chargesById.get(charge.requestId) ?? [];
    list.push({ description: charge.description, cents: charge.amountCents, vatBasisPoints: charge.vatBasisPoints });
    chargesById.set(charge.requestId, list);
  }

  const items: InvoiceItem[] = [];
  for (const line of invoice.lines) {
    const booking = byId.get(line.requestId);
    const route = booking ? routeOf(booking) : line.route.replaceAll("→", "->");
    const passenger = booking?.passengerName?.trim() || booking?.name?.trim() || "NA";
    const po = booking?.poReference?.trim();
    const passengerPo = po ? `${passenger} / ${po}` : passenger;
    const poReference = po || "";
    const priced = invoiceLines(
      {
        reference: line.reference,
        service: booking?.service ?? "business_travel",
        collection: booking?.collection ?? null,
        destination: booking?.destination ?? null,
        durationHours: booking?.durationHours ?? null,
        pickupAt: booking?.pickupAt ?? line.pickupAt,
        returnAt: booking?.returnAt ?? null,
        passengers: booking?.passengers ?? null,
        vehicle: booking?.vehicle ?? null,
        vehicles: booking?.vehicles ?? null,
        locale: booking?.locale === "nl" ? "nl" : "en",
        quotedAmount: booking?.quotedAmount ?? null,
        priceEstimate: (booking?.priceEstimate as Price | null) ?? null,
        charges: chargesById.get(line.requestId),
      },
      LABELS,
      line.amountCents,
    );
    for (const pricedLine of priced) {
      const totalCents = lineGrossCents(pricedLine.cents, pricedLine.rate);
      const kind =
        pricedLine.ledger === "rides" && !/kilomet/i.test(pricedLine.description)
          ? "Chauffeur Service"
          : pricedLine.description.replace(new RegExp(`^${line.reference}\\s*[·|]\\s*`), "");
      items.push({
        when: whenOf(booking?.pickupAt ?? line.pickupAt),
        reference: line.reference,
        passengerPo,
        poReference,
        description: `${kind}: ${route}`,
        payment: line.paid ? "Paid" : "To be paid",
        vatPct: pricedLine.rate === "low" ? 9 : 21,
        netCents: pricedLine.cents,
        totalCents,
      });
    }
  }
  return items;
}

export async function statementRows(invoices: ConsolidatedInvoice[]): Promise<StatementRow[]> {
  const rows: StatementRow[] = [];
  for (const invoice of invoices) {
    const vat = await consolidatedVat(invoice);
    rows.push({
      period: invoice.period,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate,
      dueDate: invoice.dueDate ?? "NA",
      bookings: invoice.lines.length,
      netCents: vat.exclCents,
      vatCents: vat.vatLowCents + vat.vatHighCents,
      totalCents: invoice.totalCents,
      paidCents: invoice.paidAmountCents,
      unpaidCents: invoice.unpaidCents,
      status: invoice.status,
    });
  }
  return rows;
}

function header(doc: PdfDoc, title: string, subtitle: string) {
  doc.fill(NAVY, 0, 742, 595, 100);
  doc.text("F1", 10, 40, 808, "0.82 0.86 0.95", "ECRAM EXECS");
  doc.text("F2", 16, 40, 782, WHITE, title);
  doc.text("F1", 10, 40, 762, "0.82 0.86 0.95", subtitle);
  doc.y = 720;
}

function footer(doc: PdfDoc, note: string) {
  doc.ensure(36);
  doc.y -= 8;
  doc.line(RULE, 36, doc.y, 559, doc.y);
  doc.y -= 16;
  doc.paragraph("F1", 8, 36, MUTED, note, 523, 11);
  doc.text("F1", 8, 36, 28, MUTED, "Ecram Execs B.V.  |  KvK 42217077  |  VAT: NL870223653B01  |  Taxi Licence: P141324");
}

const SUPPLIER_LINES = [
  "Ecram Execs B.V.",
  "KvK: 42217077",
  "VAT: NL870223653B01",
  "Taxi Licence: P141324",
  "Amsterdam, Netherlands",
];

function drawPartyBlocks(doc: PdfDoc, party: InvoiceParty, terms: string) {
  doc.text("F2", 9, 36, doc.y, MUTED, "BILLED TO");
  doc.text("F2", 9, 320, doc.y, MUTED, "SUPPLIER");
  const billed = [
    party.companyName,
    `KvK: ${party.kvkNumber}`,
    `VAT / BTW: ${party.vatNumber}`,
    party.address,
    party.billingEmail,
    `Payment terms: ${terms}`,
  ];
  let billedY = doc.y - 14;
  for (const [index, line] of billed.entries()) {
    const wrapped = wrapPdfText(line, 260, 9, index === 0);
    for (const part of wrapped) {
      doc.text(index === 0 ? "F2" : "F1", 9, 36, billedY, INK, part);
      billedY -= 12;
    }
  }
  let supplierY = doc.y - 14;
  for (const [index, line] of SUPPLIER_LINES.entries()) {
    doc.text(index === 0 ? "F2" : "F1", 9, 320, supplierY, INK, line);
    supplierY -= 12;
  }
  doc.y = Math.min(billedY, supplierY) - 10;
}

export type StatementPeriod = {
  period: string;
  invoiceNumber: string;
  items: InvoiceItem[];
};

/** Statement of every consolidated invoice for the signed-in company. */
export function buildInvoiceStatementPdf(party: InvoiceParty, rows: StatementRow[], periods: StatementPeriod[] = []) {
  const doc = new PdfDoc();
  header(doc, "CONSOLIDATED INVOICES STATEMENT", party.companyName);
  const terms = termsLabel(party.paymentTermsDays ?? (rows[0] ? termsFromDates(rows[0].invoiceDate, rows[0].dueDate === "NA" ? null : rows[0].dueDate) : null));
  drawPartyBlocks(doc, party, terms);

  const cols = [
    { title: "Period", x: 36, w: 52 },
    { title: "Invoice #", x: 88, w: 92 },
    { title: "Issue Date", x: 180, w: 54 },
    { title: "Due Date", x: 234, w: 54 },
    { title: "Bookings", x: 288, w: 42 },
    { title: "Net Excl. VAT", x: 330, w: 62 },
    { title: "VAT", x: 392, w: 52 },
    { title: "Total Incl. VAT", x: 444, w: 68 },
    { title: "Status", x: 512, w: 47 },
  ];
  const drawHead = () => {
    doc.fill(NAVY, 36, doc.y - 4, 523, 16);
    for (const col of cols) doc.text("F2", 6.5, col.x + 2, doc.y, WHITE, col.title);
    doc.y -= 18;
  };
  drawHead();

  const paid = rows.reduce((sum, row) => sum + row.paidCents, 0);
  const open = rows.reduce((sum, row) => sum + row.unpaidCents, 0);
  if (rows.length === 0) {
    doc.paragraph("F1", 9, 36, MUTED, "No consolidated invoices for this account.", 523);
  }
  rows.forEach((row, index) => {
    const values = [
      row.period,
      row.invoiceNumber,
      row.invoiceDate,
      row.dueDate,
      String(row.bookings),
      eurosNl(row.netCents),
      eurosNl(row.vatCents),
      eurosNl(row.totalCents),
      row.status === "Paid" ? "PAID" : "OPEN",
    ];
    const wrapped = values.map((value, i) => wrapPdfText(value, cols[i].w - 4, 6.5));
    const height = Math.max(...wrapped.map((lines) => lines.length)) * 9 + 6;
    if (doc.y - height < 56) {
      doc.addPage();
      header(doc, "CONSOLIDATED INVOICES STATEMENT", party.companyName);
      drawHead();
    }
    if (index % 2 === 0) doc.fill(ROW, 36, doc.y - height + 10, 523, height);
    doc.stroke(RULE, 36, doc.y - height + 10, 523, height);
    wrapped.forEach((lines, i) => {
      lines.forEach((line, lineIndex) => doc.text("F1", 6.5, cols[i].x + 2, doc.y - lineIndex * 9, INK, line));
    });
    doc.y -= height;
  });

  doc.y -= 12;
  doc.ensure(48);
  doc.fill(NAVY, 36, doc.y - 28, 523, 40);
  doc.text("F2", 8, 44, doc.y, WHITE, `Total Paid  ${eurosNl(paid)}`);
  doc.text("F2", 8, 210, doc.y, WHITE, `Total Open  ${eurosNl(open)}`);
  doc.text("F2", 8, 380, doc.y, WHITE, `Grand Total  ${eurosNl(paid + open)}`);

  const rideCols = [
    { title: "Pickup", x: 36, w: 72 },
    { title: "Booking Ref", x: 108, w: 62 },
    { title: "PO Ref", x: 170, w: 58 },
    { title: "Route / Service", x: 228, w: 168 },
    { title: "VAT", x: 396, w: 58 },
    { title: "Net", x: 454, w: 50 },
    { title: "Total", x: 504, w: 55 },
  ];
  const drawRideHead = () => {
    doc.fill(NAVY, 36, doc.y - 4, 523, 16);
    for (const col of rideCols) doc.text("F2", 6.5, col.x + 2, doc.y, WHITE, col.title);
    doc.y -= 18;
  };

  doc.y -= 22;
  doc.ensure(48);
  doc.text("F2", 11, 36, doc.y, NAVY, "BOOKING BREAKDOWN");
  doc.y -= 16;

  if (periods.length === 0) {
    doc.paragraph("F1", 9, 36, MUTED, "No bookings on these invoices.", 523);
  }
  for (const period of periods) {
    doc.ensure(56);
    doc.text("F2", 9, 36, doc.y, INK, `${period.period}  |  ${period.invoiceNumber}`);
    doc.y -= 16;
    drawRideHead();
    if (period.items.length === 0) {
      doc.paragraph("F1", 8, 36, MUTED, "No bookings on this invoice.", 523);
      doc.y -= 8;
      continue;
    }
    period.items.forEach((item, index) => {
      const vatCents = Math.max(0, item.totalCents - item.netCents);
      const values = [
        item.when,
        item.reference,
        item.poReference || "NA",
        item.description,
        `${item.vatPct}% ${eurosNl(vatCents)}`,
        eurosNl(item.netCents),
        eurosNl(item.totalCents),
      ];
      const wrapped = values.map((value, i) => wrapPdfText(value, rideCols[i].w - 4, 7));
      const height = Math.max(...wrapped.map((lines) => lines.length)) * 10 + 6;
      if (doc.y - height < 56) {
        doc.addPage();
        header(doc, "CONSOLIDATED INVOICES STATEMENT", party.companyName);
        doc.text("F2", 9, 36, doc.y, INK, `${period.period}  |  ${period.invoiceNumber}`);
        doc.y -= 16;
        drawRideHead();
      }
      if (index % 2 === 0) doc.fill(ROW, 36, doc.y - height + 10, 523, height);
      doc.stroke(RULE, 36, doc.y - height + 10, 523, height);
      wrapped.forEach((lines, i) => {
        lines.forEach((line, lineIndex) => {
          if (i >= 5) doc.textRight("F1", 7, rideCols[i].x + rideCols[i].w - 3, doc.y - lineIndex * 10, INK, line);
          else doc.text("F1", 7, rideCols[i].x + 2, doc.y - lineIndex * 10, INK, line);
        });
      });
      doc.y -= height;
    });
    doc.y -= 12;
  }

  footer(doc, "This statement lists every monthly consolidated corporate invoice and the bookings on each invoice.");
  return doc.bytes();
}

/** Dutch corporate tax invoice for one consolidated period. */
export function buildCorporateInvoicePdf(
  party: InvoiceParty,
  invoice: ConsolidatedInvoice,
  items: InvoiceItem[],
  vat: { exclCents: number; vatLowCents: number; vatHighCents: number; inclCents: number },
) {
  const doc = new PdfDoc();
  const status = invoice.status === "Paid" ? "PAID" : "OPEN";
  header(doc, "CORPORATE INVOICE", "TAX INVOICE / FACTUUR");

  const left = [
    ["Invoice Number", invoice.invoiceNumber],
    ["Billing Period", invoice.period],
    ["Issue Date", invoice.invoiceDate],
    ["Due Date", invoice.dueDate ?? "NA"],
    ["Payment Terms", termsLabel(party.paymentTermsDays ?? termsFromDates(invoice.invoiceDate, invoice.dueDate))],
    ["Status", status],
  ];
  left.forEach(([label, value], index) => {
    const y = 718 - index * 14;
    doc.text("F1", 8, 36, y, MUTED, label);
    doc.text("F2", 9, 130, y, INK, value);
  });
  doc.y = 620;
  drawPartyBlocks(doc, party, termsLabel(party.paymentTermsDays ?? termsFromDates(invoice.invoiceDate, invoice.dueDate)));

  const cols = [
    { title: "Date & Time", x: 36, w: 72 },
    { title: "Booking Ref", x: 108, w: 58 },
    { title: "Passenger / PO Ref", x: 166, w: 70 },
    { title: "Route / Service Description", x: 236, w: 128 },
    { title: "Payment", x: 364, w: 52 },
    { title: "VAT %", x: 416, w: 28 },
    { title: "Net (EUR)", x: 444, w: 54 },
    { title: "Total (EUR)", x: 498, w: 61 },
  ];
  const drawHead = () => {
    doc.fill(NAVY, 36, doc.y - 4, 523, 16);
    for (const col of cols) doc.text("F2", 6.5, col.x + 2, doc.y, WHITE, col.title);
    doc.y -= 18;
  };
  drawHead();

  if (items.length === 0) doc.paragraph("F1", 9, 36, MUTED, "No bookings on this invoice.", 523);
  items.forEach((item, index) => {
    const values = [item.when, item.reference, item.passengerPo, item.description, item.payment, `${item.vatPct}%`, eurosNl(item.netCents), eurosNl(item.totalCents)];
    const wrapped = values.map((value, i) => wrapPdfText(value, cols[i].w - 4, 7));
    const height = Math.max(...wrapped.map((lines) => lines.length)) * 10 + 6;
    if (doc.y - height < 150) {
      doc.addPage();
      header(doc, "CORPORATE INVOICE", invoice.invoiceNumber);
      drawHead();
    }
    if (index % 2 === 0) doc.fill(ROW, 36, doc.y - height + 10, 523, height);
    doc.stroke(RULE, 36, doc.y - height + 10, 523, height);
    wrapped.forEach((lines, i) => {
      lines.forEach((line, lineIndex) => {
        const right = i >= 6;
        const color = i === 4 ? (item.payment === "Paid" ? "0.09 0.40 0.22" : "0.62 0.36 0.05") : INK;
        if (right) doc.textRight("F1", 7, cols[i].x + cols[i].w - 3, doc.y - lineIndex * 10, color, line);
        else doc.text(i === 4 ? "F2" : "F1", 7, cols[i].x + 2, doc.y - lineIndex * 10, color, line);
      });
    });
    doc.y -= height;
  });

  doc.y -= 14;
  doc.ensure(120);
  const boxX = 280;
  const rows: [string, string, boolean][] = [
    ["Subtotal (Excl. VAT)", eurosNl(vat.exclCents), false],
    ["BTW / VAT 9%", eurosNl(vat.vatLowCents), false],
    ["BTW / VAT 21%", eurosNl(vat.vatHighCents), false],
    ["Monthly Total (Incl. VAT)", eurosNl(vat.inclCents), true],
    ["Already Paid", `- ${eurosNl(invoice.paidAmountCents)}`, false],
    ["Remaining Payable Amount (To Be Paid)", eurosNl(invoice.unpaidCents), true],
  ];
  rows.forEach(([label, value, strong], index) => {
    const y = doc.y - index * 16;
    if (strong) doc.fill(NAVY, boxX, y - 4, 279, 16);
    doc.text(strong ? "F2" : "F1", 7.5, boxX + 8, y, strong ? WHITE : INK, label);
    doc.textRight(strong ? "F2" : "F1", 8, 551, y, strong ? WHITE : INK, value);
  });
  doc.y -= 112;

  const note =
    invoice.status === "Paid"
      ? `Paid via Mollie${invoice.paidAt ? ` on ${day(invoice.paidAt)}` : ""}. This invoice is settled in full.`
      : `Please pay ${eurosNl(invoice.unpaidCents)} by ${invoice.dueDate ?? invoice.invoiceDate}, quoting invoice ${invoice.invoiceNumber}. Payment can be made from the Corporate Partner billing page.`;
  footer(doc, note);
  return doc.bytes();
}

/** Corporate invoice PDF. Uses the built-in renderer, never a browser. */
export async function renderConsolidatedInvoicePdf(
  accountId: string,
  paymentTermsDays: CorporatePaymentTerms | null,
  invoice: ConsolidatedInvoice,
): Promise<Uint8Array> {
  const [party, items, vat] = await Promise.all([invoiceParty(accountId, paymentTermsDays), invoiceItems(invoice), consolidatedVat(invoice)]);
  return buildCorporateInvoicePdf(party, invoice, items, vat);
}

export async function renderInvoiceStatementPdf(
  accountId: string,
  paymentTermsDays: CorporatePaymentTerms | null,
  invoices: ConsolidatedInvoice[],
): Promise<Uint8Array> {
  const [party, rows, periods] = await Promise.all([
    invoiceParty(accountId, paymentTermsDays),
    statementRows(invoices),
    Promise.all(invoices.map(async (invoice) => ({
      period: invoice.period,
      invoiceNumber: invoice.invoiceNumber,
      items: await invoiceItems(invoice),
    }))),
  ]);
  return buildInvoiceStatementPdf(party, rows, periods);
}
