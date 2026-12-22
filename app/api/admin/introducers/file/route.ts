import { NextRequest } from "next/server";
import { getAdmin } from "@/lib/auth/session";
import { readIntroducerPdf } from "@/lib/introducers/files";

/** Agreement, Schedule A, and invoice PDFs. Admin roles only. */
export async function GET(request: NextRequest) {
  const admin = await getAdmin();
  if (!admin || (admin.role !== "owner" && admin.role !== "manager")) return new Response("Not found", { status: 404 });
  const key = request.nextUrl.searchParams.get("key") ?? "";
  const bytes = await readIntroducerPdf(key);
  if (!bytes) return new Response("Not found", { status: 404 });
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
    },
  });
}
