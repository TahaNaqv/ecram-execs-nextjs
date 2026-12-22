import { canOpenAdminPath } from "@/lib/admin/access";
import { getAdmin } from "@/lib/auth/session";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function requireAdminApi(area: string) {
  const admin = await getAdmin();
  if (!admin) return { response: Response.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE }) };
  if (!canOpenAdminPath(admin.role, admin.permissions, area)) {
    return { response: Response.json({ error: "You cannot change this record." }, { status: 403, headers: NO_STORE }) };
  }
  return { admin };
}

export function apiError(error: string, fields: Record<string, string> = {}, status = 400) {
  return Response.json({ error, fields }, { status, headers: NO_STORE });
}

export function apiOk(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}
