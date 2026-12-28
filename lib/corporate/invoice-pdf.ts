import "server-only";
import { htmlToPdf } from "@/lib/introducers/invoice-pdf";
import { consolidatedVat } from "./invoice-receipt";
import { invoiceHtml, type ConsolidatedInvoice } from "./portal-invoices";

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

function pdfSafe(value: string) {
  return value
    .replace(/€/g, "EUR ")
    .replace(/[→–—]/g, "-")
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrap(text: string, width: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > width && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

/** A one-file PDF that does not need Chrome, used when the HTML renderer is unavailable. */
export function textInvoicePdf(company: string, invoice: ConsolidatedInvoice): Uint8Array {
  const rows = [
    "ECRAM EXECS",
    `Monthly Consolidated Invoice ${invoice.period}`,
    company,
    `Invoice ${invoice.invoiceNumber}`,
    `Invoice date ${invoice.invoiceDate}  Due ${invoice.dueDate ?? "-"}  ${invoice.status}${invoice.paidAt ? `  Paid ${invoice.paidAt}` : ""}`,
    "",
    "Reference    Pickup                 Route                                      Amount",
    ...invoice.lines.flatMap((line) =>
      wrap(`${line.reference}  ${line.pickupAt ?? ""}  ${line.route}  EUR ${(line.amountCents / 100).toFixed(2)}`, 92),
    ),
    "",
    `Total EUR ${(invoice.totalCents / 100).toFixed(2)}`,
  ];

  const pages: string[][] = [];
  let page: string[] = [];
  for (const row of rows) {
    if (page.length >= 48) {
      pages.push(page);
      page = [];
    }
    page.push(row);
  }
  if (page.length) pages.push(page);

  const objects: string[] = [];
  const pageIds: number[] = [];
  const fontId = 3 + pages.length * 2;
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  pages.forEach((lines, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    pageIds.push(pageId);
    const stream = [
      "BT",
      "/F1 11 Tf",
      "50 790 Td",
      "14 TL",
      ...lines.map((line, lineIndex) => `${lineIndex === 0 ? "" : "T* " }(${pdfSafe(line)}) Tj`),
      "ET",
    ].join("\n");
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  objects[fontId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (let id = 1; id <= fontId; id++) {
    offsets[id] = Buffer.byteLength(body, "latin1");
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${fontId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= fontId; id++) body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
}

/** Prefer the HTML renderer; fall back to a plain PDF so the download still opens. */
export async function renderConsolidatedInvoicePdf(company: string, invoice: ConsolidatedInvoice): Promise<Uint8Array> {
  try {
    const vat = await consolidatedVat(invoice);
    const pdf = await htmlToPdf(invoiceHtml(company, invoice, vat));
    if (pdf.byteLength > 4 && pdf[0] === 0x25 && pdf[1] === 0x50 && pdf[2] === 0x44 && pdf[3] === 0x46) return pdf;
  } catch (err) {
    console.error("[corporate] invoice HTML renderer failed", err);
  }
  return textInvoicePdf(company, invoice);
}
