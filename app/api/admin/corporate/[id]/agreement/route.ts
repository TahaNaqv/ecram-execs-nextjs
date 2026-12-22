import { uploadCorporateAgreement } from "@/app/(admin)/admin/(app)/corporate/[id]/ops-actions";
import { apiError, apiOk, requireAdminApi } from "@/lib/admin/partner-api";
import { pdfBytesIssue, pdfUploadIssue } from "@/lib/validation/partner-fields";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi("/admin/corporate");
  if ("response" in auth) return auth.response;
  const { id } = await context.params;
  if (!UUID.test(id)) return apiError("This partner could not be found.");
  const formData = await request.formData();
  formData.set("id", id);
  const file = formData.get("agreementPdf");
  if (!(file instanceof File)) return apiError("Choose a PDF file.", { agreementPdf: "Choose a PDF file." });
  const uploadIssue = pdfUploadIssue(file);
  if (uploadIssue) return apiError(uploadIssue, { agreementPdf: uploadIssue });
  const bytesIssue = pdfBytesIssue(new Uint8Array(await file.arrayBuffer()));
  if (bytesIssue) return apiError(bytesIssue, { agreementPdf: bytesIssue });
  const result = await uploadCorporateAgreement(formData);
  if (result && "error" in result && result.error) return apiError(result.error, { agreementPdf: result.error });
  return apiOk({ ok: true, id });
}
