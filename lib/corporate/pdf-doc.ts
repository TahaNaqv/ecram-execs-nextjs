/** A multi-page A4 PDF built with the standard fonts, so invoice downloads do not need Chrome. */

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

export function eurosNl(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}€ ${whole},${String(abs % 100).padStart(2, "0")}`;
}

export function pdfSafe(value: string) {
  const mapped = value
    .replaceAll("→", "->")
    .replaceAll("–", "-")
    .replaceAll("—", "-")
    .replaceAll("·", "|")
    .replaceAll("\u00a0", " ");
  let out = "";
  for (const ch of mapped) {
    const code = ch.codePointAt(0) ?? 63;
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else if (ch === "€") out += "\\200";
    else if (code >= 32 && code <= 126) out += ch;
    else if (code >= 160 && code <= 255) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += "?";
  }
  return out;
}

function textWidth(value: string, size: number, bold: boolean) {
  return pdfSafe(value).replace(/\\[0-7]{3}/g, "x").length * size * (bold ? 0.54 : 0.5);
}

export function wrapPdfText(value: string, width: number, size: number, bold = false) {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export class PdfDoc {
  readonly width = PAGE_WIDTH;
  readonly height = PAGE_HEIGHT;
  private pages: string[][] = [[]];
  y = 800;

  private get cmds() {
    return this.pages[this.pages.length - 1];
  }

  addPage() {
    this.pages.push([]);
    this.y = 800;
  }

  ensure(space: number, top = 800) {
    if (this.y - space < 48) {
      this.addPage();
      this.y = top;
    }
  }

  fill(color: string, x: number, y: number, w: number, h: number) {
    this.cmds.push(`${color} rg`, `${x} ${y} ${w} ${h} re f`);
  }

  stroke(color: string, x: number, y: number, w: number, h: number) {
    this.cmds.push(`${color} RG`, "0.6 w", `${x} ${y} ${w} ${h} re S`);
  }

  line(color: string, x1: number, y1: number, x2: number, y2: number) {
    this.cmds.push(`${color} RG`, "0.6 w", `${x1} ${y1} m ${x2} ${y2} l S`);
  }

  text(font: "F1" | "F2", size: number, x: number, y: number, color: string, value: string) {
    this.cmds.push("BT", `${color} rg`, `/${font} ${size} Tf`, `1 0 0 1 ${x} ${y} Tm`, `(${pdfSafe(value)}) Tj`, "ET");
  }

  textRight(font: "F1" | "F2", size: number, right: number, y: number, color: string, value: string) {
    this.text(font, size, right - textWidth(value, size, font === "F2"), y, color, value);
  }

  paragraph(font: "F1" | "F2", size: number, x: number, color: string, value: string, width: number, leading = size + 3) {
    const lines = wrapPdfText(value, width, size, font === "F2");
    for (const line of lines) {
      this.ensure(leading);
      this.text(font, size, x, this.y, color, line);
      this.y -= leading;
    }
    return lines.length;
  }

  bytes() {
    const objects: string[] = [];
    const pageIds: number[] = [];
    const font1 = 3 + this.pages.length * 2;
    const font2 = font1 + 1;
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    this.pages.forEach((cmds, index) => {
      const pageId = 3 + index * 2;
      const contentId = pageId + 1;
      pageIds.push(pageId);
      const stream = cmds.join("\n");
      objects[pageId] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> >>`;
      objects[contentId] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
    });
    objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
    objects[font1] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objects[font2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

    let body = "%PDF-1.4\n";
    const offsets = [0];
    for (let id = 1; id <= font2; id++) {
      offsets[id] = Buffer.byteLength(body, "latin1");
      body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xref = Buffer.byteLength(body, "latin1");
    body += `xref\n0 ${font2 + 1}\n0000000000 65535 f \n`;
    for (let id = 1; id <= font2; id++) body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    body += `trailer\n<< /Size ${font2 + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new Uint8Array(Buffer.from(body, "latin1"));
  }
}
