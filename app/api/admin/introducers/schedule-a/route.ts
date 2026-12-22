import { uploadScheduleA } from "@/app/(admin)/admin/(app)/introducers/actions";
import { apiError, apiOk, requireAdminApi } from "@/lib/admin/partner-api";
import { pdfBytesIssue, pdfUploadIssue } from "@/lib/validation/partner-fields";

export async function POST(request: Request) {
  const auth = await requireAdminApi("/admin/introducers");
  if ("response" in auth) return auth.response;
  const formData = await request.formData();
  const file = formData.get("scheduleA");
  if (!(file instanceof File)) return apiError("Choose a Schedule A PDF.", { scheduleA: "Choose a Schedule A PDF." });
  const uploadIssue = pdfUploadIssue(file);
  if (uploadIssue) return apiError(uploadIssue, { scheduleA: uploadIssue });
  const bytesIssue = pdfBytesIssue(new Uint8Array(await file.arrayBuffer()));
  if (bytesIssue) return apiError(bytesIssue, { scheduleA: bytesIssue });
  const result = await uploadScheduleA(formData);
  if (result && "error" in result) return apiError(result.error, { scheduleA: result.error });
  return apiOk({ ok: true });
}
