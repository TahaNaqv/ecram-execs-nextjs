import fontkit from "@pdf-lib/fontkit";
import { concatTransformationMatrix, PDFDocument, popGraphicsState, pushGraphicsState, rgb, setCharacterSpacing, type Color, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

/**
 * The ride receipt (ritbewijs / ritbon) as one A4 page: the client's template of 24 Dec 2026
 * (docs/ride-receipt/template-blank-v1.html), drawn with pdf-lib and the brand fonts embedded. Sizes are the template's
 * own, in millimetres and points. Everything printed arrives as finished text: this file formats nothing and reads nothing.
 */

export type RideReceiptData = {
  reference: string;
  /** Plain English capitals: CONFIRMED, COMPLETED */
  status: string;
  /** dd-mm-yyyy of the ride's start */
  date: string;
  /** hh:mm */
  start: string;
  end: string;
  /** "57,3 km" */
  distance: string;
  plate: string;
  client: { name: string; email: string; phone: string; passengers: string };
  pickup: string;
  /** Stops on the way, in travelling order */
  via?: string[];
  destination: string;
  /** The return journey's pick-up, "dd-mm-yyyy hh:mm", when the booking has one */
  returnPickup?: string;
  vehicle: string;
  /** The fare lines above the total, already formatted */
  lines: { label: string; value: string }[];
  total: string;
  /** The total is one payment's amount, not the fare: the row reads "Amount Paid" in place of "Total Price" */
  paidTotal?: boolean;
};

export type RideReceiptAssets = {
  fonts: Record<"cinzel400" | "cinzel500" | "cinzel600" | "cormorant500" | "manrope400" | "manrope500" | "manrope600", Uint8Array>;
  /** The transparent chrome logo (PNG) */
  logo: Uint8Array;
};

const OPERATOR = {
  name: "Ecram Execs B.V.",
  subname: "Executive Electric Transport Services",
  address: "Heemraad, 2064 SJ Spaarndam, The Netherlands",
  phone: "+31 6 27 13 37 00",
  email: "enquiries@ecramexecs.com",
  licence: "P141324",
  kvk: "42217077",
  vat: "NL870223653B01",
  site: "ecramexecs.com",
} as const;

const BLANK = "—";
const MM = 72 / 25.4;
const PAGE_W = 210;
const PAGE_H = 297;
const SIDE = 15;
const INNER = PAGE_W - 2 * SIDE;

const hex = (value: string): Color => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const NAVY = hex("#000F4D");
const WHITE = hex("#FFFFFF");
const PAPER = hex("#F3F4F6");
const PAPER_ALT = hex("#F8F9FB");
const CHROME_LIGHT = hex("#D7DAE2");
const CHROME_MID = hex("#B0B4C7");
const CHROME_SHADE = hex("#858DB1");
const INK = hex("#111A3D");
const INK_SOFT = hex("#2E3B63");
const INK_MUTED = hex("#556080");

/** The browser's "normal" line height of each family, as a multiple of the font size */
const LINE = { cinzel: 1.348, cormorant: 1.211, manrope: 1.366 } as const;

/** `ascent` and `descent` are the font's own (hhea), per unit of size: pdf-lib's figures are wrong for a 2000-unit font */
type Face = { font: PDFFont; has: Set<number>; line: number; ascent: number; descent: number };
type Style = { face: Face; size: number; color: Color; spacing?: number; upper?: boolean; lineHeight?: number };
type Run = { text: string; style: Style };

/** How tightly the page is set: the template's own spacing first, then tighter ones for a long fare list. */
type Density = {
  /** Between the sections (mm) */
  gap: number;
  /** Above and below each fare line (mm) */
  rowPad: number;
  /** The fare lines' size (pt) */
  rowFont: number;
  /** Multiplies the padding inside the cards and tables */
  tight: number;
  /** The content below the header band drawn at this scale: the last resort, so the page always stays one page */
  scale: number;
};
const DENSITIES: Omit<Density, "scale">[] = [
  { gap: 3.8, rowPad: 1.9, rowFont: 8.1, tight: 1 },
  { gap: 3.4, rowPad: 1.5, rowFont: 8.1, tight: 1 },
  { gap: 3.0, rowPad: 1.15, rowFont: 8.0, tight: 0.9 },
  { gap: 2.6, rowPad: 0.85, rowFont: 7.7, tight: 0.8 },
  { gap: 2.3, rowPad: 0.6, rowFont: 7.4, tight: 0.7 },
  { gap: 2.0, rowPad: 0.45, rowFont: 7.0, tight: 0.6 },
];
const MIN_SCALE = 0.5;
const BAND_H = 38.5;
const CONTENT_TOP = BAND_H + 4.4;
/** Kept clear between the content and the footer's rule (mm) */
const BOTTOM_GAP = 2.5;

/** Text as the fonts can print it: one line, known characters only. */
function clean(face: Face, value: string | null | undefined): string {
  const text = (value ?? "")
    .normalize("NFC")
    .replace(/[\u2192\u2794\u27A1]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\s\u00a0\u202f\u2009]+/g, " ")
    .trim();
  const has = (ch: string) => face.has.has(ch.codePointAt(0) ?? 0);
  let out = "";
  for (const ch of text) out += has(ch) ? ch : plain(ch, has);
  return out;
}

/** Letters with no decomposition that still have a plain Latin reading */
const PLAIN: Record<string, string> = {
  ß: "ss", ẞ: "SS", ø: "o", Ø: "O", ł: "l", Ł: "L", đ: "d", Đ: "D", ð: "d", Ð: "D", þ: "th", Þ: "Th", æ: "ae", Æ: "AE", œ: "oe", Œ: "OE",
  ı: "i", ħ: "h", Ħ: "H", ŋ: "n", Ŋ: "N", "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2015": "-", "\u2022": "·", "\u2026": "...",
};

/**
 * A character the font lacks, as near as the font can print it: its base letter without the accents (NFKD: "ș" → "s",
 * "ế" → "e", "ﬁ" → "fi", full-width "Ａ" → "A"), else a plain Latin reading; "?" only for scripts with neither (Arabic,
 * Chinese, emoji). A mark that follows a letter on its own (already decomposed text) is dropped.
 */
export function plain(ch: string, has: (ch: string) => boolean): string {
  if (/^\p{M}$/u.test(ch) || /^[\u200b-\u200f\u2060\ufe00-\ufe0f\ufeff]$/.test(ch)) return "";
  const base = [...ch.normalize("NFKD")].filter((part) => !/^\p{M}$/u.test(part));
  if (base.length > 0 && base.every(has)) return base.join("");
  const known = PLAIN[ch];
  if (known !== undefined && [...known].every(has)) return known;
  return "?";
}

const shown = (style: Style, value: string) => {
  const text = clean(style.face, value);
  return style.upper ? clean(style.face, text.toUpperCase()) : text;
};

/** From the top of a line box down to the text's baseline, in points: the glyphs sit in the middle of the box, as in a browser */
const baselineOf = (style: Style) => {
  const box = style.size * (style.lineHeight ?? style.face.line);
  return (box - (style.face.ascent + style.face.descent) * style.size) / 2 + style.face.ascent * style.size;
};
/** Where a smaller note starts so that it shares the baseline of a line starting at `top` (mm) */
const alongside = (main: Style, note: Style, top: number) => top + (baselineOf(main) - baselineOf(note)) / MM;

const lineOf = (style: Style) => (style.size * (style.lineHeight ?? style.face.line)) / MM;

/**
 * Width of a piece of text at size 1, per font. Measuring shapes the text (slow for a long line), so each word is measured
 * once and a line is the sum of its words and spaces: glyph advances add up, and nothing is kerned across a space.
 */
const measured = new WeakMap<PDFFont, Map<string, number>>();
function unitWidth(font: PDFFont, text: string): number {
  let known = measured.get(font);
  if (!known) measured.set(font, (known = new Map()));
  let total = 0;
  let first = true;
  for (const word of text.split(" ")) {
    if (!first) {
      let space = known.get(" ");
      if (space === undefined) known.set(" ", (space = font.widthOfTextAtSize(" ", 1)));
      total += space;
    }
    first = false;
    if (!word) continue;
    let width = known.get(word);
    if (width === undefined) known.set(word, (width = font.widthOfTextAtSize(word, 1)));
    total += width;
  }
  return total;
}

function widthOf(style: Style, text: string): number {
  if (!text) return 0;
  const spacing = (style.spacing ?? 0) * style.size;
  return (unitWidth(style.face.font, text) * style.size + spacing * Math.max(0, [...text].length - 1)) / MM;
}

/** Breaks text into lines no wider than `max` (mm): at spaces, and inside a word only when the word alone is too wide. */
function wrap(style: Style, value: string, max: number): string[] {
  const text = shown(style, value);
  if (!text) return [];
  const lines: string[] = [];
  let line = "";
  const pushLong = (word: string) => {
    let part = "";
    for (const ch of word) {
      if (part && widthOf(style, part + ch) > max) {
        lines.push(part);
        part = ch;
      } else part += ch;
    }
    return part;
  };
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (widthOf(style, next) <= max) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = widthOf(style, word) <= max ? word : pushLong(word);
  }
  if (line) lines.push(line);
  return lines;
}

/** Lines of mixed styles (a bold label, then plain text), wrapped at spaces. */
function wrapRuns(runs: Run[], max: number): Run[][] {
  const words: Run[] = [];
  for (const run of runs) {
    for (const word of shown(run.style, run.text).split(" ")) if (word) words.push({ text: word, style: run.style });
  }
  const lines: Run[][] = [];
  let line: Run[] = [];
  let used = 0;
  for (const word of words) {
    const space = line.length > 0 ? widthOf(word.style, " ") : 0;
    const width = widthOf(word.style, word.text);
    if (line.length > 0 && used + space + width > max) {
      lines.push(line);
      line = [];
      used = 0;
    }
    const lead = line.length > 0 ? " " : "";
    line.push({ text: lead + word.text, style: word.style });
    used += (lead ? space : 0) + width;
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

class Sheet {
  readonly page: PDFPage;
  /** A dry sheet measures and draws nothing */
  readonly dry: boolean;
  constructor(page: PDFPage, dry: boolean) {
    this.page = page;
    this.dry = dry;
  }

  rect(x: number, y: number, w: number, h: number, fill: Color, opacity = 1) {
    if (this.dry || w <= 0 || h <= 0) return;
    this.page.drawRectangle({ x: x * MM, y: (PAGE_H - y - h) * MM, width: w * MM, height: h * MM, color: fill, opacity });
  }

  /** A box with a border drawn inside its edge, as CSS does */
  box(x: number, y: number, w: number, h: number, border: number, stroke: Color, fill?: Color) {
    if (this.dry) return;
    this.page.drawRectangle({
      x: (x + border / 2) * MM,
      y: (PAGE_H - y - h + border / 2) * MM,
      width: (w - border) * MM,
      height: (h - border) * MM,
      color: fill,
      borderColor: stroke,
      borderWidth: border * MM,
    });
  }

  hline(x: number, y: number, w: number, thickness: number, color: Color, opacity = 1) {
    this.rect(x, y, w, thickness, color, opacity);
  }

  vline(x: number, y: number, h: number, thickness: number, color: Color, opacity = 1) {
    this.rect(x - thickness / 2, y, thickness, h, color, opacity);
  }

  /** One line of text whose line box starts at `top`. `align` places it against x (left), around x (center) or before x (right). */
  text(style: Style, text: string, x: number, top: number, align: "left" | "center" | "right" = "left") {
    if (this.dry || !text) return;
    const { font } = style.face;
    const baseline = top * MM + baselineOf(style);
    const width = widthOf(style, text) * MM;
    const left = align === "left" ? x * MM : align === "center" ? x * MM - width / 2 : x * MM - width;
    const spacing = (style.spacing ?? 0) * style.size;
    if (spacing) this.page.pushOperators(setCharacterSpacing(spacing));
    this.page.drawText(text, { x: left, y: PAGE_H * MM - baseline, size: style.size, font, color: style.color });
    if (spacing) this.page.pushOperators(setCharacterSpacing(0));
  }

  /** Wrapped text from `top` down; returns the height used (mm). */
  block(style: Style, value: string, x: number, top: number, max: number, align: "left" | "right" = "left"): number {
    const lines = wrap(style, value, max);
    const step = lineOf(style);
    lines.forEach((line, i) => this.text(style, line, align === "right" ? x + max : x, top + i * step, align));
    return lines.length * step;
  }

  runs(runs: Run[], x: number, top: number, max: number, step: number): number {
    const lines = wrapRuns(runs, max);
    lines.forEach((line, i) => {
      let at = x;
      for (const run of line) {
        this.text(run.style, run.text, at, top + i * step);
        at += widthOf(run.style, run.text);
      }
    });
    return lines.length * step;
  }
}

/** The largest size, from `style.size` down to `min`, at which the text fits `max` mm on one line. */
function fitted(style: Style, text: string, max: number, min = 5.5): Style {
  let size = style.size;
  while (size > min && widthOf({ ...style, size }, text) > max) size -= 0.2;
  return { ...style, size };
}

type Faces = { cinzel400: Face; cinzel500: Face; cinzel600: Face; cormorant500: Face; manrope400: Face; manrope500: Face; manrope600: Face };

/** Draws (or, dry, measures) the whole page at one density; returns where the content ends and where the footer starts (mm). */
function compose(sheet: Sheet, f: Faces, logo: PDFImage, data: RideReceiptData, density: Density): { contentEnd: number; footerTop: number } {
  const dash = (value: string | null | undefined) => (value && value.trim() ? value : BLANK);
  const reference = dash(data.reference);
  const plate = dash(data.plate);

  /* ── Navy header band ── */
  const bandH = BAND_H;
  const steps = 28;
  // linear-gradient(160deg, navy → deep navy): near enough top to bottom
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    sheet.rect(0, (bandH / steps) * i, PAGE_W, bandH / steps + 0.05, rgb(0, (15 - 4 * t) / 255, (77 - 21 * t) / 255));
  }
  sheet.hline(0, bandH - 0.6, PAGE_W, 0.6, CHROME_MID);

  const running: Style = { face: f.cinzel400, size: 6.3, color: CHROME_MID, spacing: 0.12, upper: true };
  let y = 4.2;
  sheet.text(running, shown(running, `${OPERATOR.name} · Ride Receipt`), SIDE, y);
  sheet.text(running, shown(running, `${OPERATOR.site}  |  Page 1 of 1`), PAGE_W - SIDE, y, "right");
  y += lineOf(running) + 2.4;
  sheet.hline(SIDE, y, INNER, 0.2, CHROME_MID, 0.35);
  y += 0.2 + 3.0;

  const mainTop = y;
  const mainH = bandH - 0.6 - 4.6 - mainTop;
  const logoW = 32;
  const logoH = (logoW * logo.height) / logo.width;
  if (!sheet.dry) {
    sheet.page.drawImage(logo, { x: (PAGE_W - SIDE - logoW) * MM, y: (PAGE_H - mainTop - mainH / 2 - logoH / 2) * MM, width: logoW * MM, height: logoH * MM });
  }
  const titleMax = INNER - logoW - 6;

  const pill: Style = { face: f.cinzel600, size: 7.2, color: WHITE, spacing: 0.08, upper: true };
  const pillText = shown(pill, "Ritbewijs · Ritbon");
  const pillH = lineOf(pill) + 2.2 + 0.6;
  const pillW = widthOf(pill, pillText) + 6.0 + 0.6;
  const title: Style = { face: f.cormorant500, size: 21, color: WHITE, spacing: 0.01, lineHeight: 1.08 };
  const subtitle: Style = { face: f.cinzel400, size: 6.6, color: CHROME_LIGHT, spacing: 0.1, upper: true };
  const subtitleText = shown(subtitle, `Booking reference ${reference} · ${dash(data.status)} · Taxi operator licence ${OPERATOR.licence}`);
  const subtitleFit = fitted(subtitle, subtitleText, titleMax);
  const blockH = pillH + 2.0 + lineOf(title) + 1.2 + lineOf(subtitle);
  y = mainTop + Math.max(0, (mainH - blockH) / 2);
  sheet.rect(SIDE, y, pillW, pillH, WHITE, 0.09);
  sheet.box(SIDE, y, pillW, pillH, 0.3, CHROME_MID);
  sheet.text(pill, pillText, SIDE + 0.3 + 3.0, y + 0.3 + 1.1);
  y += pillH + 2.0;
  sheet.text(title, shown(title, "Ride Receipt — Ritbewijs"), SIDE, y);
  y += lineOf(title) + 1.2;
  sheet.text(subtitleFit, subtitleText, SIDE, y);

  const dry = new Sheet(sheet.page, true);

  /* ── Content ── */
  const contentTop = CONTENT_TOP;
  y = contentTop;
  const gap = density.gap;
  const t = (mm: number) => mm * density.tight;
  // Scaled about the top centre of the content, so the margins stay even
  const scaled = !sheet.dry && density.scale < 1;
  if (scaled) {
    const k = density.scale;
    sheet.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(k, 0, 0, k, (PAGE_W / 2) * MM * (1 - k), (PAGE_H - contentTop) * MM * (1 - k)));
  }

  const th: Style = { face: f.cinzel500, size: 6.4, color: CHROME_LIGHT, spacing: 0.08, upper: true };
  const metaCell: Style = { face: f.manrope600, size: 8.6, color: NAVY };

  // Booking reference | date | P number | licence plate
  {
    const widths = [0.24, 0.22, 0.29, 0.25].map((share) => share * INNER);
    const heads = ["Booking Reference", "Date of Ride", "Taxi Operator Licence (P No.)", "Licence Plate · Kenteken"];
    const cells: { text: string; style: Style }[] = [
      { text: reference, style: metaCell },
      { text: dash(data.date), style: metaCell },
      { text: OPERATOR.licence, style: { ...metaCell, size: 9.6, spacing: 0.04 } },
      { text: plate, style: metaCell },
    ];
    const headH = lineOf(th) + t(3.6);
    // Several plates (a booking of several cars) shrink to the cell first; a list still too long is set on more lines
    const plateW = widths[3] - 6.0;
    const plateText = shown(metaCell, plate);
    const plateFit = fitted(metaCell, plateText, plateW, 6.6);
    const plateWraps = widthOf(plateFit, plateText) > plateW;
    const plateWrap: Style = { ...plateFit, lineHeight: 1.3 };
    const cellH = Math.max(lineOf(metaCell), plateWraps ? dry.block(plateWrap, plateText, 0, 0, plateW) : 0) + t(4.2);
    sheet.rect(SIDE, y, INNER, headH, NAVY);
    sheet.rect(SIDE, y + headH, INNER, cellH, PAPER_ALT);
    let x = SIDE;
    widths.forEach((w, i) => {
      const head = shown(th, heads[i]);
      sheet.text(fitted(th, head, w - 6.0), head, x + 3.0, y + t(1.8));
      const value = shown(cells[i].style, cells[i].text);
      const style = fitted(cells[i].style, value, w - 6.0);
      if (i === 3 && plateWraps) sheet.block(plateWrap, plateText, x + 3.0, y + headH + t(2.1), plateW);
      else sheet.text(style, value, x + 3.0, y + headH + (cellH - lineOf(style)) / 2);
      if (i > 0) {
        sheet.vline(x, y, headH, 0.2, CHROME_MID, 0.3);
        sheet.vline(x, y + headH, cellH, 0.25, CHROME_LIGHT);
      }
      x += w;
    });
    sheet.box(SIDE, y, INNER, headH + cellH, 0.3, CHROME_MID);
    y += headH + cellH + gap;
  }

  const role: Style = { face: f.cinzel600, size: 7.0, color: NAVY, spacing: 0.08, upper: true };
  const subrole: Style = { face: f.manrope500, size: 6.6, color: INK_MUTED };
  const key: Style = { face: f.manrope500, size: 7.7, color: INK_MUTED, lineHeight: 1.44 };
  const val: Style = { face: f.manrope600, size: 7.7, color: INK, lineHeight: 1.44 };

  /** Label and value rows; the value wraps. Returns the height used. */
  const rows = (s: Sheet, pairs: [string, string][], x: number, top: number, width: number, keyW: number) => {
    let at = top;
    for (const [label, value] of pairs) {
      s.text(key, shown(key, label), x, at + t(0.55));
      const used = s.block(val, dash(value), x + keyW, at + t(0.55), width - keyW);
      at += Math.max(used, lineOf(val)) + t(1.1);
    }
    return at - top;
  };

  // Client and taxi operator
  {
    const cardW = (INNER - 4.5) / 2;
    const innerW = cardW - 6.4;
    const headH = lineOf(role) + t(3.6) + 0.3;
    const name: Style = { face: f.manrope600, size: 9.2, color: NAVY, lineHeight: 1.44 };
    const subname: Style = { face: f.manrope600, size: 8.0, color: INK_SOFT, lineHeight: 1.44 };
    const address: Style = { face: f.manrope400, size: 8.0, color: INK_SOFT, lineHeight: 1.44 };

    const client = (s: Sheet, x: number, top: number) => {
      let at = top + t(2.6);
      at += s.block(name, dash(data.client.name), x, at, innerW) + t(0.5 + 0.6);
      at += rows(s, [["Email:", data.client.email], ["Phone:", data.client.phone], ["Passengers:", data.client.passengers]], x, at, innerW, 30);
      return at + t(2.8) - top;
    };
    const operator = (s: Sheet, x: number, top: number) => {
      let at = top + t(2.6);
      at += s.block(name, OPERATOR.name, x, at, innerW) + t(0.5);
      at += s.block(subname, OPERATOR.subname, x, at, innerW) + t(1.0);
      at += s.block(address, OPERATOR.address, x, at, innerW) + t(1.8 + 0.6);
      at += rows(s, [["Phone:", OPERATOR.phone], ["Email:", OPERATOR.email], ["Taxi Licence:", OPERATOR.licence], ["KvK:", OPERATOR.kvk], ["VAT:", OPERATOR.vat]], x, at, innerW, 42);
      return at + t(2.8) - top;
    };
    const bodyH = Math.max(client(dry, 0, 0), operator(dry, 0, 0));
    const cardH = headH + bodyH;
    const cards: [number, string, string, (s: Sheet, x: number, top: number) => number][] = [
      [SIDE, "Client · Klant", "Passenger", client],
      [SIDE + cardW + 4.5, "Taxi Operator · Vervoerder", "Issued By", operator],
    ];
    for (const [x, roleText, sub, body] of cards) {
      sheet.rect(x, y, cardW, cardH, WHITE);
      sheet.rect(x, y, cardW, headH, PAPER);
      sheet.hline(x, y + headH - 0.3, cardW, 0.3, CHROME_MID);
      sheet.box(x, y, cardW, cardH, 0.3, CHROME_LIGHT);
      sheet.text(role, shown(role, roleText), x + 3.2, y + t(1.8));
      sheet.text(subrole, shown(subrole, sub), x + cardW - 3.2, alongside(role, subrole, y + t(1.8)), "right");
      body(sheet, x + 3.2, y + headH);
    }
    y += cardH + gap;
  }

  const sectionHead: Style = { face: f.cinzel500, size: 7.4, color: NAVY, spacing: 0.1, upper: true };
  const sectionNote: Style = { face: f.manrope500, size: 6.8, color: INK_MUTED, spacing: 0.02 };
  const heading = (title: string, note: string | null, x: number, top: number, width: number, below: number) => {
    sheet.text(sectionHead, shown(sectionHead, title), x, top);
    if (note) sheet.text(sectionNote, shown(sectionNote, note), x + width, alongside(sectionHead, sectionNote, top), "right");
    const rule = top + lineOf(sectionHead) + 1.1;
    sheet.hline(x, rule, width, 0.3, CHROME_MID);
    return lineOf(sectionHead) + 1.1 + 0.3 + below;
  };

  // Ride details
  {
    y += heading("Ride Details · Ritgegevens", "Date shown is the date of the ride start", SIDE, y, INNER, t(1.8));
    const leftW = ((INNER - 4.5) * 1.25) / 2;
    const rightW = INNER - 4.5 - leftW;
    const journey: [string, string][] = [
      ["Pick-up:", data.pickup],
      ...(data.via ?? []).filter((stop) => stop.trim()).map((stop, i): [string, string] => [`Stop ${i + 1}:`, stop]),
      ["Destination:", data.destination],
      ...(data.returnPickup ? [["Return pick-up:", data.returnPickup] as [string, string]] : []),
      ["Vehicle:", data.vehicle],
    ];
    const car: [string, string][] = [
      ["Licence plate:", plate],
      ["P number:", OPERATOR.licence],
    ];
    const bodyH = Math.max(rows(dry, journey, 0, 0, leftW - 6.4, 34), rows(dry, car, 0, 0, rightW - 6.4, 34));
    const cardH = t(2.6 + 0.6) + bodyH + t(2.8);
    for (const [x, w, pairs] of [[SIDE, leftW, journey], [SIDE + leftW + 4.5, rightW, car]] as [number, number, [string, string][]][]) {
      sheet.box(x, y, w, cardH, 0.3, CHROME_LIGHT, WHITE);
      rows(sheet, pairs, x + 3.2, y + t(2.6 + 0.6), w - 6.4, 34);
    }
    y += cardH + t(3.0);

    const head: Style = { face: f.cinzel500, size: 6.4, color: WHITE, spacing: 0.07, upper: true };
    const cell: Style = { face: f.manrope600, size: 8.4, color: NAVY };
    const heads = ["Date · Datum", "Start Time · Begintijd", "End Time · Eindtijd", "Distance · Afstand (km)"];
    const values = [dash(data.date), dash(data.start), dash(data.end), dash(data.distance)];
    const headH = lineOf(head) + t(4.0);
    const cellH = lineOf(cell) + t(4.8);
    const w = INNER / 4;
    sheet.rect(SIDE, y, INNER, headH, NAVY);
    sheet.rect(SIDE, y + headH, INNER, cellH, PAPER_ALT);
    heads.forEach((text, i) => {
      const x = SIDE + i * w;
      const label = shown(head, text);
      sheet.text(fitted(head, label, w - 5.6), label, x + 2.8, y + t(2.0));
      const value = shown(cell, values[i]);
      const style = fitted(cell, value, w - 5.6);
      sheet.text(style, value, x + 2.8, y + headH + (cellH - lineOf(style)) / 2);
      if (i > 0) {
        sheet.vline(x, y, headH, 0.2, CHROME_MID, 0.25);
        sheet.vline(x, y + headH, cellH, 0.2, CHROME_LIGHT);
      }
    });
    sheet.box(SIDE, y, INNER, headH + cellH, 0.3, CHROME_MID);
    y += headH + cellH + gap;
  }

  // Fare applied
  {
    y += heading("Fare Applied · Toegepast Tarief", "Currency: EUR", SIDE, y, INNER, t(1.8));
    const head: Style = { face: f.cinzel500, size: 6.4, color: WHITE, spacing: 0.07, upper: true };
    const desc: Style = { face: f.manrope500, size: density.rowFont, color: INK };
    const num: Style = { face: f.manrope600, size: density.rowFont, color: NAVY };
    const top = y;
    const headH = lineOf(head) + t(4.4);
    sheet.rect(SIDE, y, INNER, headH, NAVY);
    sheet.text(head, shown(head, "Description · Omschrijving"), SIDE + 2.8, y + t(2.2));
    sheet.text(head, shown(head, "Amount · Bedrag"), SIDE + INNER - 2.8, y + t(2.2), "right");
    y += headH;

    const pad = density.rowPad;
    data.lines.forEach((line, i) => {
      const value = shown(num, line.value);
      // The amount keeps one line; a long one takes up to half the row and the description wraps in what is left
      const numStyle = fitted(num, value, INNER * 0.5 - 5.6);
      const numW = Math.max(widthOf(numStyle, value), 20);
      const descW = INNER - 5.6 - numW - 6;
      const lines = Math.max(1, wrap(desc, dash(line.label), descW).length);
      const rowH = lines * lineOf(desc) + 2 * pad;
      if (i % 2 === 1) sheet.rect(SIDE, y, INNER, rowH, PAPER_ALT);
      sheet.block(desc, dash(line.label), SIDE + 2.8, y + pad, descW);
      sheet.text(numStyle, value, SIDE + INNER - 2.8, y + (rowH - lineOf(numStyle)) / 2, "right");
      sheet.hline(SIDE, y + rowH, INNER, 0.25, CHROME_LIGHT);
      y += rowH + 0.25;
    });

    const totalDesc: Style = { face: f.cinzel600, size: 7.6, color: WHITE, spacing: 0.08, upper: true };
    const totalNum: Style = { face: f.manrope600, size: 10.8, color: WHITE };
    const totalPad = t(3.0);
    const totalH = lineOf(totalNum) + 2 * totalPad;
    const totalValue = shown(totalNum, dash(data.total));
    const totalStyle = fitted(totalNum, totalValue, INNER * 0.55);
    const totalText = shown(totalDesc, data.paidTotal ? "Amount Paid (incl. tax) · Betaald bedrag" : "Total Price (incl. tax) · Totaalprijs");
    sheet.rect(SIDE, y, INNER, totalH, NAVY);
    sheet.text(fitted(totalDesc, totalText, INNER - 5.6 - widthOf(totalStyle, totalValue) - 6), totalText, SIDE + 2.8, y + (totalH - lineOf(totalDesc)) / 2);
    sheet.text(totalStyle, totalValue, SIDE + INNER - 2.8, y + (totalH - lineOf(totalStyle)) / 2, "right");
    y += totalH;
    sheet.box(SIDE, top, INNER, y - top, 0.3, CHROME_MID);
    y += gap;
  }

  // Complaints
  {
    const note: Style = { face: f.manrope400, size: 7.5, color: INK_SOFT, lineHeight: 1.44 };
    const strong: Style = { ...note, face: f.manrope600, color: NAVY };
    const colW = (INNER - 6.8 - 6) / 2;
    const step = lineOf(note);
    const left: Run[][] = [
      [
        { text: "Contact for complaints:", style: strong },
        { text: `${OPERATOR.name}, ${OPERATOR.address}.`, style: note },
      ],
      [
        { text: "Phone:", style: strong },
        { text: `${OPERATOR.phone}  ·`, style: note },
        { text: "Email:", style: strong },
        { text: OPERATOR.email, style: note },
      ],
    ];
    const right: Run[][] = [[{ text: `Please quote booking reference ${reference}, the P number ${OPERATOR.licence} and the licence plate when contacting us.`, style: note }]];
    const column = (s: Sheet, items: Run[][], x: number, top: number) => {
      let at = top;
      items.forEach((item, i) => {
        at += s.runs(item, x, at, colW, step) + (i < items.length - 1 ? t(1.2) : 0);
      });
      return at - top;
    };
    const headH = lineOf(sectionHead) + 1.1 + 0.3 + t(1.5);
    const bodyH = Math.max(column(dry, left, 0, 0), column(dry, right, 0, 0));
    const boxH = t(2.8) + headH + bodyH + t(2.8);
    sheet.box(SIDE, y, INNER, boxH, 0.25, CHROME_LIGHT, PAPER_ALT);
    heading("Complaints · Klachten", null, SIDE + 3.4, y + t(2.8), INNER - 6.8, t(1.5));
    column(sheet, left, SIDE + 3.4, y + t(2.8) + headH);
    column(sheet, right, SIDE + 3.4 + colW + 6, y + t(2.8) + headH);
    y += boxH;
  }
  if (scaled) sheet.page.pushOperators(popGraphicsState());
  const contentEnd = contentTop + (y - contentTop) * density.scale;

  /* ── Footer, against the bottom of the page ── */
  const motto: Style = { face: f.cinzel500, size: 6.7, color: NAVY, spacing: 0.16, upper: true };
  const places: Style = { face: f.manrope400, size: 7.1, color: CHROME_SHADE, spacing: 0.02 };
  const foot: Style = { face: f.cinzel400, size: 6.2, color: CHROME_SHADE, spacing: 0.12, upper: true };
  const footerH = 0.3 + 2.0 + lineOf(motto) + 0.7 + lineOf(places) + 2.0 + 0.25 + 1.5 + lineOf(foot) + 4.8;
  const footerTop = PAGE_H - footerH;
  let fy = footerTop;
  sheet.hline(SIDE, fy, INNER, 0.3, CHROME_MID);
  fy += 0.3 + 2.0;
  sheet.text(motto, shown(motto, "Ecram Execs  |  Premium Experience  |  Exceptional Service"), PAGE_W / 2, fy, "center");
  fy += lineOf(motto) + 0.7;
  sheet.text(places, shown(places, "Locations: Spaarndam, The Netherlands  |  Mayfair, London, UK"), PAGE_W / 2, fy, "center");
  fy += lineOf(places) + 2.0;
  sheet.hline(SIDE, fy, INNER, 0.25, CHROME_LIGHT);
  fy += 0.25 + 1.5;
  const footLeft: Style = { ...foot, face: f.cinzel500, color: NAVY };
  sheet.text(footLeft, shown(footLeft, `${OPERATOR.name} · KvK ${OPERATOR.kvk} · VAT: ${OPERATOR.vat} · Taxi Licence: ${OPERATOR.licence}`), SIDE, fy);
  // The legal line (name, KvK, VAT, licence) is long, so the site shares the right-hand side with the page count.
  sheet.text(foot, shown(foot, `${OPERATOR.site} · Page 1 of 1`), PAGE_W - SIDE, fy, "right");

  return { contentEnd, footerTop };
}

/** The receipt as PDF bytes. Pure: the same data and assets always draw the same page. */
export async function renderRideReceipt(data: RideReceiptData, assets: RideReceiptAssets): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const face = async (bytes: Uint8Array, line: number, subset = true): Promise<Face> => {
    const font = await pdf.embedFont(bytes, { subset });
    const metrics = fontkit.create(bytes);
    return {
      font,
      has: new Set(font.getCharacterSet()),
      line,
      ascent: metrics.ascent / metrics.unitsPerEm,
      descent: Math.abs(metrics.descent) / metrics.unitsPerEm,
    };
  };
  const faces: Faces = {
    cinzel400: await face(assets.fonts.cinzel400, LINE.cinzel),
    cinzel500: await face(assets.fonts.cinzel500, LINE.cinzel),
    cinzel600: await face(assets.fonts.cinzel600, LINE.cinzel),
    // Already cut down to Latin (assets.ts): pdf-lib's own subsetting drops glyphs of this font
    cormorant500: await face(assets.fonts.cormorant500, LINE.cormorant, false),
    manrope400: await face(assets.fonts.manrope400, LINE.manrope),
    manrope500: await face(assets.fonts.manrope500, LINE.manrope),
    manrope600: await face(assets.fonts.manrope600, LINE.manrope),
  };
  const logo = await pdf.embedPng(assets.logo);
  const page = pdf.addPage([PAGE_W * MM, PAGE_H * MM]);

  // The template's own spacing when it fits above the footer; a long fare list is set tighter, step by step, and one that
  // still does not fit is drawn smaller as a whole
  const dry = new Sheet(page, true);
  let density: Density = { ...DENSITIES[DENSITIES.length - 1], scale: 1 };
  let fits = false;
  for (const candidate of DENSITIES) {
    const { contentEnd, footerTop } = compose(dry, faces, logo, data, { ...candidate, scale: 1 });
    if (contentEnd <= footerTop - BOTTOM_GAP) {
      density = { ...candidate, scale: 1 };
      fits = true;
      break;
    }
  }
  if (!fits) {
    const { contentEnd, footerTop } = compose(dry, faces, logo, data, density);
    const top = CONTENT_TOP;
    density = { ...density, scale: Math.max(MIN_SCALE, Math.min(1, (footerTop - BOTTOM_GAP - top) / (contentEnd - top))) };
  }
  compose(new Sheet(page, false), faces, logo, data, density);

  const reference = data.reference.replace(/[^A-Za-z0-9-]/g, "");
  pdf.setTitle(`Ride Receipt / Ritbewijs ${reference}`);
  pdf.setAuthor(OPERATOR.name);
  pdf.setSubject(`Ride receipt for booking ${reference}`);
  pdf.setCreator("Ecram Execs booking portal");
  pdf.setProducer("Ecram Execs booking portal");
  return pdf.save();
}
