import { savePartnerOps } from "@/app/(admin)/admin/(app)/corporate/ops-actions";
import { updateCorporatePartner } from "@/lib/admin/corporate-actions";
import { apiError, apiOk, requireAdminApi } from "@/lib/admin/partner-api";
import {
  billingEmailSchema,
  corporateVatSchema,
  dutchKvkSchema,
  fieldIssues,
  firstIssue,
  paymentTermsFieldSchema,
} from "@/lib/validation/partner-fields";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi("/admin/corporate");
  if ("response" in auth) return auth.response;
  const { id } = await context.params;
  if (!UUID.test(id)) return apiError("This partner could not be found.");
  const formData = await request.formData();
  formData.set("id", id);

  if (formData.has("paymentTermsDays")) {
    const terms = paymentTermsFieldSchema.safeParse(String(formData.get("paymentTermsDays") ?? ""));
    if (!terms.success) return apiError("Payment terms must be pay at booking, 3 days, or 7 days.", { paymentTermsDays: "Payment terms must be pay at booking, 3 days, or 7 days." });

  }
  if (formData.has("kvk") || formData.has("kvkNumber")) {
    const kvk = dutchKvkSchema.safeParse(String(formData.get("kvk") ?? formData.get("kvkNumber") ?? ""));
    if (!kvk.success) return apiError(firstIssue(kvk.error), { kvkNumber: firstIssue(kvk.error), kvk: firstIssue(kvk.error) });
  }
  if (formData.has("vatNumber")) {
    const vat = corporateVatSchema.safeParse(String(formData.get("vatNumber") ?? ""));
    if (!vat.success) return apiError(firstIssue(vat.error), fieldIssues(vat.error));
  }
  if (formData.has("billingEmail")) {
    const email = billingEmailSchema.safeParse(String(formData.get("billingEmail") ?? ""));
    if (!email.success) return apiError(firstIssue(email.error), { billingEmail: firstIssue(email.error) });
  }

  const ops = !formData.has("companyName") && (formData.has("kvkNumber") || formData.has("billingEmail") || formData.has("preferredContact"));
  if (ops) {
    const result = await savePartnerOps(formData);
    if (result && "error" in result) {
      const fields: Record<string, string> = {};
      if (result.fields) {
        for (const [key, value] of Object.entries(result.fields)) if (value) fields[key] = value;
      }
      return apiError(result.error, fields);
    }
    return apiOk({ ok: true, id });
  }
  const result = await updateCorporatePartner(formData);
  if (result && !result.ok) {
    const fields: Record<string, string> = {};
    if ("fields" in result && result.fields) {
      for (const [key, value] of Object.entries(result.fields)) if (value) fields[key] = value;
    }
    return apiError(result.error || "Changes were not saved.", fields);
  }
  return apiOk({ ok: true, id });
}
