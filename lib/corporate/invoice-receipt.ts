import "server-only";
import { inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { centsOf, vatByRate, type Price } from "@/lib/pricing/rates";
import { vatInside } from "@/lib/payments/charges";
import type { ConsolidatedInvoice } from "./portal-invoices";

export type ConsolidatedVat = {
  exclCents: number;
  vatLowCents: number;
  vatHighCents: number;
  inclCents: number;
};

/** VAT inside the consolidated total, using each booking's stored 9% and 21% split. */
export async function consolidatedVat(invoice: ConsolidatedInvoice): Promise<ConsolidatedVat> {
  const ids = invoice.lines.map((line) => line.requestId);
  const bookings = ids.length
    ? await db
        .select({
          id: schema.quoteRequests.id,
          priceEstimate: schema.quoteRequests.priceEstimate,
        })
        .from(schema.quoteRequests)
        .where(inArray(schema.quoteRequests.id, ids))
    : [];
  const byId = new Map(bookings.map((row) => [row.id, row.priceEstimate]));
  let vatLowCents = 0;
  let vatHighCents = 0;
  for (const line of invoice.lines) {
    const price = byId.get(line.requestId) as Price | null | undefined;
    const bookingTotal = price ? (centsOf(price.total) ?? 0) : 0;
    if (price && bookingTotal > 0) {
      const vat = vatByRate(price);
      vatLowCents += Math.round((vat.low * line.amountCents) / bookingTotal);
      vatHighCents += Math.round((vat.high * line.amountCents) / bookingTotal);
    } else {
      vatLowCents += vatInside(line.amountCents, 900);
    }
  }
  const inclCents = invoice.totalCents;
  const vatCents = Math.min(inclCents, vatLowCents + vatHighCents);
  if (vatLowCents + vatHighCents !== vatCents && vatLowCents + vatHighCents > 0) {
    vatHighCents = Math.max(0, vatCents - vatLowCents);
  }
  return {
    exclCents: inclCents - vatCents,
    vatLowCents,
    vatHighCents,
    inclCents,
  };
}
