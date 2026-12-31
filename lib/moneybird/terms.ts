/**
 * When a Moneybird invoice is due, which of a booking's invoices exist, and which Moneybird workflow sends them (the
 * client's rules of 30 Dec 2026). Kept free of imports so the rules can be tested on their own. All dates are Amsterdam
 * calendar days, "YYYY-MM-DD".
 *
 * - A company on a payment window (3 or 7 days) gets two invoices per booking: the booking fee, due the window after the
 *   invoice date, and the rest of the fare, due the window after the trip has taken place. A trip more than six months
 *   away gets the fee's invoice only; the rest follows once the trip is six months away.
 * - Everyone else (a private customer, a company that pays at booking) pays in full on confirmation: one invoice, due on
 *   its own date.
 */

export type InvoicePart = "full" | "booking_fee" | "rest";
export const PAYMENT_WINDOW_DAYS = [3, 7] as const;
export type PaymentWindow = (typeof PAYMENT_WINDOW_DAYS)[number];
/** The window of an account that has none on record when its invoice is made (it had one when it booked). */
export const DEFAULT_WINDOW: PaymentWindow = 3;
/** The rest of the fare is invoiced once the trip is this many months away. */
export const REST_INVOICE_MONTHS = 6;

const dayMs = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const isDay = (iso: string | null | undefined): iso is string => typeof iso === "string" && /^\d{4}-\d{2}-\d{2}/.test(iso);
export const daysApart = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / 86_400_000);

/** The same day so many months on, or the month's last day when it has no such day (31 Aug + 6 months = 28/29 Feb). */
export function monthsOn(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + months;
  const d = Number(date.slice(8, 10));
  const year = y + Math.floor(m / 12);
  const month = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

export const paymentWindow = (days: number | null | undefined): PaymentWindow | null => (days === 3 || days === 7 ? days : null);

/**
 * The window an invoice is made with: the account's own, as it is on the day the invoice is made (so a change only reaches
 * invoices made after it); else the one the booking was made on; else 3 days.
 */
export function termFor(accountDays: number | null | undefined, bookingDays: number | null | undefined): PaymentWindow {
  return paymentWindow(accountDays) ?? paymentWindow(bookingDays) ?? DEFAULT_WINDOW;
}

/** A corporate account invoices on 3 or 7 days. A missing window defaults to 3. */
export function corporateTerm(accountDays: number | null | undefined, bookingDays: number | null | undefined): PaymentWindow {
  return paymentWindow(accountDays) ?? paymentWindow(bookingDays) ?? DEFAULT_WINDOW;
}

/** The day the trip has taken place: the return journey's day when there is one, else the pick-up's. */
export function tripEndDay(pickupAt: string | null | undefined, returnAt: string | null | undefined): string | null {
  if (isDay(returnAt) && (!isDay(pickupAt) || returnAt.slice(0, 10) >= pickupAt.slice(0, 10))) return returnAt.slice(0, 10);
  return isDay(pickupAt) ? pickupAt.slice(0, 10) : null;
}

/**
 * Days from the invoice date (today) until the invoice is due: Moneybird's `first_due_interval`.
 * - `term` null: paid in full on confirmation, due on the invoice date (0);
 * - the booking fee, and a company's single invoice without a trip date: the window after the invoice date;
 * - the rest of the fare, and a company's single invoice: the window after the trip, never before today.
 */
export function dueInterval(input: { part: InvoicePart; term: PaymentWindow | null; today: string; tripEnd: string | null }): number {
  if (input.term == null) return 0;
  if (input.part === "booking_fee" || !input.tripEnd) return input.term;
  return Math.max(0, daysApart(input.today, input.tripEnd) + input.term);
}

/** The trip is six months away or nearer: the rest of the fare is invoiced. Without a date it is invoiced at once. */
export function restInvoiceDue(pickupAt: string | null | undefined, today: string): boolean {
  if (!isDay(pickupAt)) return true;
  return pickupAt.slice(0, 10) <= monthsOn(today, REST_INVOICE_MONTHS);
}

// ---------------------------------------------------------------------------------------------------------------------
// The rest of the fare: the booking's invoice lines without the booking fee

export type TermRate = "low" | "high";
export type TermLine = { description: string; cents: number; rate: TermRate; ledger: "rides" | "extras" };
const RATE = { low: 0.09, high: 0.21 } as const;

/** VAT-inclusive cents Moneybird shows for one excl-VAT line (as lib/moneybird/invoice.ts). */
export function grossOf(cents: number, rate: TermRate): number {
  const net = Math.round(cents);
  const sign = net < 0 ? -1 : 1;
  return net + sign * Math.round(Math.abs(net) * RATE[rate]);
}
export const grossOfLines = (lines: readonly TermLine[]) => lines.reduce((sum, line) => sum + grossOf(line.cents, line.rate), 0);

/**
 * The booking's lines with the booking fee taken out, adding up to `targetGross` (the total less the fee with its VAT);
 * null when the fee cannot be taken out at its own 21% (then the booking gets one invoice, not two).
 * - the fee on a line of its own (the rate card's lines): that line goes, to the cent;
 * - folded into a 21% line (an agreed price): that line is lowered by the fee;
 * - no 21% line large enough: null.
 */
export function restLines(lines: readonly TermLine[], feeNet: number, feeWord: string, targetGross: number): TermLine[] | null {
  if (feeNet <= 0 || targetGross <= 0) return null;
  const own = lines.findIndex((line) => line.rate === "high" && line.cents === feeNet && line.description.trim() === feeWord);
  let rest: TermLine[] | null = null;
  if (own >= 0) rest = lines.filter((_, i) => i !== own);
  else {
    const folded = lines.findIndex((line) => line.rate === "high" && line.cents > feeNet);
    if (folded >= 0) rest = lines.map((line, i) => (i === folded ? { ...line, cents: line.cents - feeNet } : line));
  }
  if (!rest || rest.length === 0) return null;
  if (grossOfLines(rest) === targetGross) return rest;
  // A cent of rounding (the fee's VAT rounded inside a larger line): put right on the last 21% line; when no whole cent
  // there lands on the total (21% skips some), a cent moves on one other line too. The smallest change wins.
  let at = -1;
  rest.forEach((line, i) => {
    if (line.rate === "high") at = i;
  });
  if (at < 0) at = rest.length - 1;
  const base = rest;
  const moved = (i: number, delta: number, from: TermLine[]) => from.map((line, k) => (k === i ? { ...line, cents: line.cents + delta } : line));
  const ok = (trial: TermLine[]) => trial.every((line) => line.cents > 0) && grossOfLines(trial) === targetGross;
  for (let size = 1; size <= 3; size++) {
    for (const delta of [-size, size]) {
      const trial = moved(at, delta, base);
      if (ok(trial)) return trial;
    }
  }
  for (let size = 1; size <= 3; size++) {
    for (const delta of [-size, size]) {
      for (let other = base.length - 1; other >= 0; other--) {
        if (other === at) continue;
        for (const nudge of [-1, 1]) {
          const trial = moved(other, nudge, moved(at, delta, base));
          if (ok(trial)) return trial;
        }
      }
    }
  }
  return null;
}

/**
 * What "Pay now" asks for, and which invoice it settles: the booking fee's invoice first while it is open, then the rest
 * of the fare, never both in one payment (the client, 31 Dec 2026). `open` is what each sent invoice has open (null: none
 * sent); `pending` is what was paid online and is not on an invoice yet, which settles the fee's first, as recording does.
 * `part` is null for a booking with one invoice.
 */
export function payNow(open: { fee: number | null; main: number | null }, pending: number): { cents: number; part: "booking_fee" | "rest" | null } {
  const waiting = Math.max(0, pending);
  if (open.fee == null) return { cents: Math.max(0, (open.main ?? 0) - waiting), part: null };
  const fee = Math.max(0, open.fee - waiting);
  if (fee > 0) return { cents: fee, part: "booking_fee" };
  if (open.main == null) return { cents: 0, part: null };
  return { cents: Math.max(0, open.main - Math.max(0, waiting - open.fee)), part: "rest" };
}

/**
 * One online payment over a booking's open invoices: the booking fee's invoice first, then the main one. `open` is what
 * each still has open (null when it does not exist or was not sent); `already` what this payment has put on it before
 * (a run that stopped half-way). Never more on an invoice than it has open.
 */
export function allocatePayment(cents: number, fee: { open: number; already: number } | null, main: { open: number; already: number } | null): { fee: number; main: number; left: number } {
  let left = Math.max(0, Math.round(cents));
  const take = (slot: { open: number; already: number } | null, capped: boolean): number => {
    if (!slot) return 0;
    const before = Math.min(left, Math.max(0, slot.already));
    left -= before;
    const now = capped ? Math.min(left, Math.max(0, slot.open)) : left;
    left -= now;
    return now;
  };
  const toFee = take(fee, true);
  // The main invoice takes whatever is left when it is there (as before there were two invoices)
  const toMain = take(main, false);
  return { fee: toFee, main: toMain, left };
}

// ---------------------------------------------------------------------------------------------------------------------
// Which Moneybird workflow sends the invoice

export type WorkflowKind = "corporate3" | "corporate7" | "public";
export type WorkflowLike = { id: string | number; name?: string | null; type?: string | null; language?: string | null; active?: boolean; default?: boolean };
export type WorkflowEnv = { corporate3?: string | null; corporate7?: string | null; public?: string | null };

const NAMES: Record<WorkflowKind, RegExp> = {
  corporate3: /\b3[\s-]*(days?|dagen)\b/i,
  corporate7: /\b7[\s-]*(days?|dagen)\b/i,
  public: /receipt/i,
};

export const workflowKind = (term: PaymentWindow | null): WorkflowKind => (term === 7 ? "corporate7" : term === 3 ? "corporate3" : "public");

/**
 * The workflow for an invoice: the id the server names (MONEYBIRD_WORKFLOW_CORPORATE_3 / _CORPORATE_7 / _PUBLIC) when
 * Moneybird still has it as an active invoice workflow; else one found by its name ("… (3 days)", "… (7 days)",
 * "… Receipt"); a 7-day invoice without a 7-day workflow uses the 3-day one (its due date is set on the invoice itself);
 * else an English one (the default if it is English: invoices go out in English, client 30 Dec 2026); else the default. Never an estimate workflow. Undefined: Moneybird's own choice.
 */
export function pickWorkflow(list: readonly WorkflowLike[] | null | undefined, kind: WorkflowKind, env: WorkflowEnv = {}): string | undefined {
  if (!Array.isArray(list)) return env[kind]?.trim() || undefined;
  const usable = list.filter((w) => w.active !== false && (w.type == null || w.type === "InvoiceWorkflow"));
  const wanted = env[kind]?.trim();
  if (wanted && usable.some((w) => String(w.id) === wanted)) return wanted;
  const byName = (k: WorkflowKind) => usable.find((w) => NAMES[k].test(w.name ?? ""));
  // An English workflow named for another kind ("… (3 days)" for a private client) is not taken as a stand-in
  const otherKind = (w: WorkflowLike) => (Object.keys(NAMES) as WorkflowKind[]).some((k) => k !== kind && NAMES[k].test(w.name ?? ""));
  const english = (w: WorkflowLike) => String(w.language ?? "").toLowerCase().startsWith("en") && !otherKind(w);
  const found =
    byName(kind) ??
    (kind === "corporate7" ? byName("corporate3") : undefined) ??
    usable.find((w) => w.default === true && english(w)) ??
    usable.find(english) ??
    usable.find((w) => w.default === true);
  return found ? String(found.id) : undefined;
}
