import { addCorporatePartner } from "@/lib/admin/corporate-actions";
import { apiError, apiOk, requireAdminApi } from "@/lib/admin/partner-api";
import {
  billingEmailSchema,
  corporateVatSchema,
  dutchKvkSchema,
  fieldIssues,
  firstIssue,
  paymentTermsFieldSchema,
} from "@/lib/validation/partner-fields";
import { z } from "zod";

const createSchema = z.object({
  companyName: z.string().trim().min(2, "Enter the company name."),
  kvkNumber: dutchKvkSchema,
  vatNumber: corporateVatSchema,
  billingEmail: billingEmailSchema,
  billingCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use a two-letter country code, such as NL."),
  paymentTermsDays: paymentTermsFieldSchema,
});

export async function POST(request: Request) {
  const auth = await requireAdminApi("/admin/corporate");
  if ("response" in auth) return auth.response;
  const formData = await request.formData();
  const parsed = createSchema.safeParse({
    companyName: String(formData.get("companyName") ?? ""),
    kvkNumber: String(formData.get("kvk") ?? formData.get("kvkNumber") ?? ""),
    vatNumber: String(formData.get("vatNumber") ?? ""),
    billingEmail: String(formData.get("billingEmail") ?? ""),
    billingCountry: String(formData.get("billingCountry") ?? "NL"),
    // A new company starts on 3 days when the form sends nothing
    paymentTermsDays: String(formData.get("paymentTermsDays") ?? "").trim() || "3",
  });
  if (!parsed.success) return apiError(firstIssue(parsed.error), fieldIssues(parsed.error));
  const result = await addCorporatePartner(formData);
  if (!result || !result.ok) {
    const fields: Record<string, string> = {};
    if (result && "fields" in result && result.fields) {
      for (const [key, value] of Object.entries(result.fields)) if (value) fields[key] = value;
    }
    return apiError(result && "error" in result && result.error ? result.error : "The partner could not be created.", fields);
  }
  return apiOk({ ok: true, id: "id" in result ? result.id : undefined, warning: "warning" in result ? result.warning : undefined }, 201);
}
