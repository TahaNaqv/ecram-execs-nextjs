import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getAdmin } from "@/lib/auth/session";
import { readCorporateAgreement } from "@/lib/corporate/files";
import { db, schema } from "@/lib/db";

/** Signed Corporate Account Agreement. Admin only. */
export async function GET(request: NextRequest) {
  const admin = await getAdmin();
  if (!admin) return new Response("Not found", { status: 404 });
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const [contact] = await db
    .select({ key: schema.corporateContacts.agreementPdfUrl })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, id))
    .limit(1);
  if (!contact?.key) return new Response("Not found", { status: 404 });
  const bytes = await readCorporateAgreement(contact.key);
  if (!bytes) return new Response("Not found", { status: 404 });
  const download = request.nextUrl.searchParams.get("download") === "1";
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": download ? 'attachment; filename="corporate-account-agreement.pdf"' : "inline",
      "Cache-Control": "private, no-store",
    },
  });
}
