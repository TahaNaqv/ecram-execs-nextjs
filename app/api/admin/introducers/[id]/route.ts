import { saveIntroducer } from "@/app/(admin)/admin/(app)/introducers/actions";
import { apiError, apiOk, requireAdminApi } from "@/lib/admin/partner-api";
import { amsterdamToday } from "@/lib/drivers/time";
import { db, schema } from "@/lib/db";
import { fieldIssues, firstIssue, introducerProfileSchema } from "@/lib/validation/partner-fields";
import { eq } from "drizzle-orm";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi("/admin/introducers");
  if ("response" in auth) return auth.response;
  const { id } = await context.params;
  if (!UUID.test(id)) return apiError("This introducer could not be found.");
  const formData = await request.formData();
  formData.set("id", id);
  const [existing] = await db.select().from(schema.introducers).where(eq(schema.introducers.id, id)).limit(1);
  if (!existing) return apiError("This introducer could not be found.", {}, 404);
  const secrets = auth.admin.role === "owner" || auth.admin.role === "manager";
  const text = (key: string, fallback = "") => (formData.has(key) ? String(formData.get(key) ?? "") : fallback);
  const parsed = introducerProfileSchema(amsterdamToday(), false).safeParse({
    introducerType: text("introducerType", existing.introducerType ?? ""),
    legalName: text("legalName", existing.legalName ?? existing.name),
    titlePosition: text("titlePosition", existing.titlePosition ?? ""),
    companyName: text("companyName", existing.companyName ?? ""),
    registrationNumber: text("registrationNumber", existing.registrationNumber ?? ""),
    vatStatus: text("vatStatus", existing.vatStatus ?? ""),
    vatNumber: text("vatNumber", existing.vatNumber ?? ""),
    legalBillingAddress: text("legalBillingAddress", existing.legalBillingAddress ?? ""),
    country: text("country", existing.country ?? "NL"),
    email: text("email", existing.email ?? ""),
    phone: text("phone", existing.phone ?? "").replace(/\s+/g, ""),
    accountHolderName: secrets ? text("accountHolderName") : (existing.accountHolderName ?? ""),
    bankName: secrets ? text("bankName") : (existing.bankName ?? ""),
    bankAddress: secrets ? text("bankAddress") : (existing.bankAddress ?? ""),
    bankCountry: secrets ? text("bankCountry") : (existing.bankCountry ?? ""),
    iban: secrets ? text("iban") : (existing.iban ?? ""),
    bicSwift: secrets ? text("bicSwift") : (existing.bicSwift ?? ""),
    currency: text("currency", "EUR"),
    paymentReference: secrets ? text("paymentReference") : (existing.paymentReference ?? ""),
    agreementEffectiveDate: text("agreementEffectiveDate", existing.agreementEffectiveDate ?? existing.startDate ?? ""),
    status: text("status", existing.status),
  });
  if (!parsed.success) return apiError(firstIssue(parsed.error), fieldIssues(parsed.error));
  const result = await saveIntroducer(formData);
  if ("error" in result) return apiError(result.error, result.fields ?? {});
  return apiOk({ ok: true, id: result.id });
}
