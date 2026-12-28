import { NextRequest } from "next/server";
import { canOpenAdminPath } from "@/lib/admin/access";
import { getAdmin } from "@/lib/auth/session";
import { readIntroducerPdf } from "@/lib/introducers/files";

/** Agreement, Schedule A, and invoice PDFs. Introducer admin area only. */
export async function GET(request: NextRequest) {
  const admin = await getAdmin();
  if (!admin || !canOpenAdminPath(admin.role, admin.permissions, "/admin/introducers")) return new Response("Not found", { status: 404 });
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
