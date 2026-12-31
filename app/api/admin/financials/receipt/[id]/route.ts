import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { can } from "@/lib/admin/access";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { moneybirdConfig } from "@/lib/moneybird/config";
import { rideReceiptResponse } from "@/lib/receipt/booking";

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

/**
 * The booking's ride receipt (ritbewijs) as a PDF, for the team: financials or bookings staff only. `?source=moneybird`
 * answers with the official Moneybird invoice PDF instead, and falls back to the ride receipt when there is none.
 * Runs on the Node.js runtime (the default): the receipt's fonts and logo are read from the project folder.
 */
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
  return rideReceiptResponse(row, { inline });
}
