import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { refreshCorporatePaymentByMollieId } from "@/lib/corporate/mollie-invoice";
import { runPaymentSteps } from "@/lib/mollie/schedule";
import { flushPayments, paymentByMollieId, refreshPayment, syncBookingPaymentStatus } from "@/lib/mollie/pay";

/**
 * Mollie calls this when a payment (or one of its refunds) changes, with only the payment's id in the body. Anything else
 * in the body is ignored: this address is public, so a posted status or booking id could come from anyone. The status is
 * always asked of Mollie (refreshPayment). On paid: Moneybird invoice payment is registered, booking status/payment status
 * updates, history is recorded, and the customer payment confirmation email and team alert are sent durably.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  const json = !form ? await req.json().catch(() => null) : null;
  const id = (form?.get("id") as string) || (json?.id as string) || undefined;

  if (typeof id !== "string" || !/^tr_\w{4,40}$/.test(id)) {
    return new NextResponse(null, { status: 200 });
  }

  const row = await paymentByMollieId(id);
  if (!row) {
    try {
      await refreshCorporatePaymentByMollieId(id);
      return new NextResponse(null, { status: 200 });
    } catch (err) {
      console.error("[mollie] corporate webhook failed", err instanceof Error ? err.message : err);
      return new NextResponse(null, { status: 500 });
    }
  }

  try {
    // Busy with this payment right now (the customer's return, the sweep): ask Mollie to call again shortly
    const done = await refreshPayment(row.id);
    if (done === null) {
      return new NextResponse(null, { status: 503 });
    }

    if (row.requestId) {
      await syncBookingPaymentStatus(row.requestId);
      if (done.status === "paid") {
        await flushPayments(row.requestId).catch((err) => {
          console.error("[mollie] flushPayments after webhook failed", err);
          throw err;
        });
      }
      await runPaymentSteps(row.requestId);
      revalidatePath("/admin/introducers");
      revalidatePath("/admin/financials");
    }

    return new NextResponse(null, { status: 200 });
  } catch (err) {
    console.error("[mollie] webhook failed", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }
}