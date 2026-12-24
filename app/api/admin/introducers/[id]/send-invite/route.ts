import { requireAdminApi, apiError, apiOk } from "@/lib/admin/partner-api";
import { introducerInviteOrigin, sendIntroducerSetupInvite } from "@/lib/introducers/invite";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi("/admin/introducers");
  if ("response" in auth) return auth.response;
  if (auth.admin.role !== "owner" && auth.admin.role !== "manager") {
    return apiError("Only an admin can send a setup link.", {}, 403);
  }
  const { id } = await context.params;
  const origin = await introducerInviteOrigin(request);
  const result = await sendIntroducerSetupInvite(id, origin);
  if ("error" in result) {
    return Response.json(result, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
  return apiOk(result);
}
