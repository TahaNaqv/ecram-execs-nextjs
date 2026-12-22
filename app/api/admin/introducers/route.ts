import { saveIntroducer } from "@/app/(admin)/admin/(app)/introducers/actions";
import { apiError, apiOk, requireAdminApi } from "@/lib/admin/partner-api";
import { amsterdamToday } from "@/lib/drivers/time";
import { fieldIssues, firstIssue, introducerProfileSchema } from "@/lib/validation/partner-fields";

export async function POST(request: Request) {
  const auth = await requireAdminApi("/admin/introducers");
  if ("response" in auth) return auth.response;
  const formData = await request.formData();
  const parsed = introducerProfileSchema(amsterdamToday()).safeParse({
    introducerType: String(formData.get("introducerType") ?? ""),
    legalName: String(formData.get("legalName") ?? ""),
    titlePosition: String(formData.get("titlePosition") ?? ""),
    companyName: String(formData.get("companyName") ?? ""),
    registrationNumber: String(formData.get("registrationNumber") ?? ""),
    vatStatus: String(formData.get("vatStatus") ?? ""),
    vatNumber: String(formData.get("vatNumber") ?? ""),
    legalBillingAddress: String(formData.get("legalBillingAddress") ?? ""),
    country: String(formData.get("country") ?? ""),
    email: String(formData.get("email") ?? ""),
    phone: String(formData.get("phone") ?? "").replace(/\s+/g, ""),
    accountHolderName: String(formData.get("accountHolderName") ?? ""),
    bankName: String(formData.get("bankName") ?? ""),
    bankAddress: String(formData.get("bankAddress") ?? ""),
    bankCountry: String(formData.get("bankCountry") ?? ""),
    iban: String(formData.get("iban") ?? ""),
    bicSwift: String(formData.get("bicSwift") ?? ""),
    currency: String(formData.get("currency") ?? "EUR"),
    paymentReference: String(formData.get("paymentReference") ?? ""),
    agreementEffectiveDate: String(formData.get("agreementEffectiveDate") ?? ""),
    status: String(formData.get("status") ?? "active"),
  });
  if (!parsed.success) return apiError(firstIssue(parsed.error), fieldIssues(parsed.error));
  const result = await saveIntroducer(formData);
  if ("error" in result) return apiError(result.error, result.fields ?? {});
  return apiOk({ ok: true, id: result.id }, 201);
}
