import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { can } from "@/lib/admin/access";
import { addCloseProtection, chargesFor } from "@/lib/admin/charges";
import { requireAdmin } from "@/lib/auth/session";
import { CLOSE_PROTECTION_VAT_BP, vatSplit, withVat } from "@/lib/payments/charges";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "approve")) {
      return NextResponse.json({ error: "Only staff who can approve bookings can add close protection." }, { status: 403 });
    }
    const { id } = await params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "This booking could not be found." }, { status: 400 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawAmount = typeof body.amountExclVat === "number"
      ? body.amountExclVat
      : Number.parseFloat(String(body.amountExclVat ?? "").replace(",", "."));
    if (!Number.isFinite(rawAmount)) {
      return NextResponse.json({ error: "Enter a valid Close Protection amount excl. VAT." }, { status: 400 });
    }
    const netCents = Math.round(rawAmount * 100);
    if (netCents < 100 || netCents > 10_000_000) {
      return NextResponse.json({ error: "Enter an amount from €1 to €100,000, excluding VAT." }, { status: 400 });
    }

    const description =
      typeof body.description === "string" && body.description.trim()
        ? body.description.trim().replace(/\s+/g, " ").slice(0, 120)
        : "Close protection";
    const clientNote =
      typeof body.clientNote === "string" && body.clientNote.trim()
        ? body.clientNote.trim().replace(/\s+/g, " ").slice(0, 500)
        : null;
    const notify = body.sendInvoiceEmail !== false;

    const amountCents = withVat(netCents, CLOSE_PROTECTION_VAT_BP);
    const result = await addCloseProtection({
      requestId: id,
      amountCents,
      enteredNetCents: netCents,
      description,
      clientNote,
      adminId: admin.id,
      notify,
    });

    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    const rows = await chargesFor(id);
    const active = rows
      .filter((c) => c.status === "active")
      .map((c) => {
        const split = vatSplit(c.amountCents, c.vatBasisPoints);
        return {
          id: c.id,
          description: c.description,
          amountExclVat: split.netCents / 100,
          vatRate: c.vatBasisPoints / 10_000,
          billing: c.billing,
          invoiceSent: Boolean(c.invoiceNumber),
        };
      });

    const item = active.find((x) => x.id === result.chargeId) ?? {
      id: result.chargeId,
      description,
      amountExclVat: netCents / 100,
      vatRate: CLOSE_PROTECTION_VAT_BP / 10_000,
      billing: result.billing,
      invoiceSent: Boolean(result.invoiceNumber),
    };

    revalidatePath("/admin");
    revalidatePath(`/admin/requests/${id}`);
    revalidatePath("/admin/financials");

    return NextResponse.json({
      ok: true,
      billing: result.billing,
      item,
      closeProtection: active,
      invoiceNumber: result.invoiceNumber,
      invoiceState: result.invoiceState,
      invoiceUrl: result.invoiceUrl,
      invoiceError: result.invoiceError,
      invoiceSent: notify ? result.emailed !== false && !result.invoiceError : false,
      emailed: result.emailed,
    });
  } catch (err) {
    console.error("[admin/close-protection] failed", err);
    return NextResponse.json({ error: "Could not save Close Protection. Please try again." }, { status: 500 });
  }
}
