/**
 * Money rules of the monthly statement, kept free of imports so they can be tested on their own.
 *
 * The statement is a convenience: each booking has its own Moneybird invoices, and "Pay now" on a month pays whatever
 * those invoices still have open. A payment is always recorded for what was actually paid, never for what was expected.
 */

export type DueLine = { requestId: string; reference: string; unpaidCents: number; pickupAt?: string | null };
export type Allocation = { requestId: string; reference: string; cents: number };

/** Oldest ride first; a ride without a date last; the reference settles a tie. */
export function oldestFirst<T extends { pickupAt?: string | null; reference: string }>(lines: T[]): T[] {
  return [...lines].sort((a, b) => {
    const left = a.pickupAt || "9999";
    const right = b.pickupAt || "9999";
    return left === right ? a.reference.localeCompare(b.reference) : left.localeCompare(right);
  });
}

/**
 * Spreads what was actually paid over the lines that are still due, in the order given, each capped at what it has open.
 * What is left over (a line was paid or cancelled meanwhile, or more was paid than is due) comes back as the surplus: it
 * is the team's to refund or place, never dropped and never booked on a line that did not ask for it.
 */
export function allocatePaidAmount(paidCents: number, lines: DueLine[]): { allocations: Allocation[]; surplusCents: number } {
  let left = Number.isFinite(paidCents) ? Math.max(0, Math.round(paidCents)) : 0;
  const allocations: Allocation[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (left <= 0) break;
    if (seen.has(line.requestId)) continue;
    seen.add(line.requestId);
    const due = Number.isFinite(line.unpaidCents) ? Math.max(0, Math.round(line.unpaidCents)) : 0;
    const cents = Math.min(left, due);
    if (cents <= 0) continue;
    allocations.push({ requestId: line.requestId, reference: line.reference, cents });
    left -= cents;
  }
  return { allocations, surplusCents: left };
}

/** A booking is paid only when what has been received covers its whole total. A booking without a total is never "paid". */
export function coversTotal(receivedCents: number, totalCents: number): boolean {
  return totalCents > 0 && receivedCents >= totalCents;
}

/**
 * What one booking's line on the monthly statement has been paid and still has open.
 *
 * `amountCents` is what is invoiced so far (the booking fee alone, while the rest of the fare is not invoiced yet), or
 * the booking's total when it has no invoice. Received is the larger of the booking's own payments and what Moneybird
 * has on its invoices. A booking marked paid counts as paid in full only when it has neither a payment nor an invoice on
 * record (marked by hand, before invoices were kept): with either on record the figures decide, so a paid booking fee
 * never hides the rest of the fare invoiced later.
 */
export function lineBalance(input: {
  amountCents: number;
  flaggedPaid: boolean;
  paymentsCents: number;
  moneybirdPaidCents: number;
  hasPayments: boolean;
  hasInvoices: boolean;
}): { paidCents: number; unpaidCents: number } {
  const amount = Math.max(0, Math.round(input.amountCents));
  const byHand = input.flaggedPaid && !input.hasPayments && !input.hasInvoices;
  const received = byHand ? amount : Math.max(0, input.paymentsCents, input.moneybirdPaidCents);
  const paidCents = Math.min(amount, received);
  return { paidCents, unpaidCents: amount - paidCents };
}

/** The earliest due date among invoices that still have something open, or null when none has. */
export function earliestOpenDue(invoices: { dueOn: string | null; unpaidCents: number }[]): string | null {
  const days = invoices.filter((row) => row.unpaidCents > 0 && row.dueOn).map((row) => row.dueOn as string);
  return days.length ? days.sort()[0] : null;
}

/** A Mollie status after which the checkout can never be paid: only then may its id be forgotten. */
export function checkoutIsDead(status: string | null | undefined): boolean {
  return status === "canceled" || status === "expired" || status === "failed";
}
