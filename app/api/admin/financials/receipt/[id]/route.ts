import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { buildBookingReceipt } from "@/lib/admin/financial-receipt";
import { can } from "@/lib/admin/access";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { moneybirdConfig } from "@/lib/moneybird/config";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };

async function fetchMoneybirdPdf(moneybirdId: string): Promise<ArrayBuffer | null> {
  const config = moneybirdConfig();
  if (!config || !moneybirdId || config.token === "mock" || config.token.startsWith("mock") || moneybirdId.startsWith("mock_")) {
    return null;
  }
  try {
    const first = await fetch(
      `${config.api}/${config.administrationId}/sales_invoices/${encodeURIComponent(moneybirdId)}/download_pdf`,
      {
        headers: { Authorization: `Bearer ${config.token}`, Accept: "application/pdf" },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      },
    );
    let pdfRes: Response | null = null;
    if (first.status >= 300 && first.status < 400) {
      const loc = first.headers.get("location");
      if (loc && (/^https:\/\//i.test(loc) || loc.startsWith(config.api))) {
        pdfRes = await fetch(loc, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
      }
    } else if (first.ok) {
      pdfRes = first;
    }
    if (!pdfRes?.ok) return null;
    return await pdfRes.arrayBuffer();
  } catch (err) {
    console.warn(`[admin/receipt] Moneybird PDF fetch failed for ${moneybirdId}`, err);
    return null;
  }
}

/** The booking confirmation PDF (or official Moneybird invoice PDF when `?source=moneybird`). */
export async function GET(request: Request, ctx: RouteContext<"/api/admin/financials/receipt/[id]">) {
  const admin = await requireAdmin();
  if (!can(admin.role, admin.permissions, "financials") && !can(admin.role, admin.permissions, "bookings")) return new Response("Forbidden", { status: 403, headers: NO_STORE });
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return new Response("Not found", { status: 404, headers: NO_STORE });

  const { searchParams } = new URL(request.url);
  const source = searchParams.get("source")?.trim() ?? "";
  const inline = searchParams.get("inline") === "1" || source === "moneybird";
  const invoiceIdParam = searchParams.get("invoiceId")?.trim() ?? "";

  const [row] = await db.select().from(schema.quoteRequests).where(eq(schema.quoteRequests.id, id)).limit(1);
  if (!row) return new Response("Not found", { status: 404, headers: NO_STORE });

  if (source === "moneybird") {
    const mb = schema.moneybirdInvoices;
    const [mbRow] =
      invoiceIdParam && z.uuid().safeParse(invoiceIdParam).success
        ? await db
            .select({ moneybirdId: mb.moneybirdId, number: mb.number })
            .from(mb)
            .where(and(eq(mb.id, invoiceIdParam), eq(mb.requestId, row.id)))
            .limit(1)
        : await db
            .select({ moneybirdId: mb.moneybirdId, number: mb.number })
            .from(mb)
            .where(and(eq(mb.requestId, row.id), eq(mb.kind, "invoice"), isNull(mb.creditedAt)))
            .orderBy(sql`(${mb.part} = 'booking_fee')`, desc(mb.createdAt))
            .limit(1);

    if (mbRow?.moneybirdId) {
      const pdfBytes = await fetchMoneybirdPdf(mbRow.moneybirdId);
      if (pdfBytes) {
        const label = (mbRow.number ?? row.reference).replace(/[^A-Za-z0-9-]/g, "") || "invoice";
        return new Response(pdfBytes, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `inline; filename="moneybird-${label}.pdf"`,
            "Content-Length": String(pdfBytes.byteLength),
            "X-Content-Type-Options": "nosniff",
            ...NO_STORE,
          },
        });
      }
    }
  }
  const charges = await db
    .select({
      description: schema.bookingCharges.description,
      amountCents: schema.bookingCharges.amountCents,
      vatBasisPoints: schema.bookingCharges.vatBasisPoints,
      billing: schema.bookingCharges.billing,
    })
    .from(schema.bookingCharges)
    .where(and(eq(schema.bookingCharges.requestId, row.id), eq(schema.bookingCharges.status, "active")));

  const receiptLocale: Locale = row.locale === "nl" ? "nl" : "en";
  const dict = await getDictionary(receiptLocale);
  const bytes = buildBookingReceipt(
    { ...row, charges },
    {
      status: dict.admin.statuses[row.status],
      service: dict.services[row.service],
      hourly: dict.admin.requestDetail.durationValue,
      net: dict.admin.financials.receiptNet,
      vatLow: dict.booking.priceVat,
      vatHigh: dict.booking.priceVatHigh,
      words: {
        receiptRides: dict.booking.receiptRides,
        receiptKm: dict.booking.receiptKm,
        priceServiceFee: dict.booking.priceServiceFee,
        priceVat: dict.booking.priceVat,
        priceVatHigh: dict.booking.priceVatHigh,
        priceFeeVat: dict.booking.priceFeeVat,
      },
      extras: dict.addOns,
      stopLabel: dict.booking.stopLabel,
      bookingWords: {
        guestOne: dict.booking.guestOne,
        guestMany: dict.booking.guestMany,
        bagOne: dict.booking.bagOne,
        bagMany: dict.booking.bagMany,
        bagSplit: dict.booking.bagSplit,
      },
    },
    receiptLocale,
  );

  const filename = `${row.reference.replace(/[^A-Za-z0-9-]/g, "") || "receipt"}.pdf`;
  const disposition = inline ? "inline" : "attachment";
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposition}; filename="${filename}"`,
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      ...NO_STORE,
    },
  });
}
