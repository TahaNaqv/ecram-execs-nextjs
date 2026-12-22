import { getIntroducer } from "@/lib/introducers/session";
import { invoicePdfBytes } from "@/lib/introducers/invoices";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const introducer = await getIntroducer();
  if (!introducer) return new Response("Not found", { status: 404 });
  const { id } = await context.params;
  const file = await invoicePdfBytes(id, introducer.id);
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(file.bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${file.invoice.invoiceNumber}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
