"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { can } from "@/lib/admin/access";
import type { RequestEventChange } from "@/lib/admin/events";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";

const { quoteRequests: q, bookingCharges: charges, protectionCompanies: pc } = schema;

/**
 * The booking's close protection: whether it has it, the restricted security notes and the company that protects the
 * guests (28 Nov 2026). Staff who can approve bookings only.
 */
export async function saveSecurityNotes(formData: FormData) {
  const admin = await requireAdmin();
  if (!can(admin.role, admin.permissions, "approve")) return;
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return;
  const companyRaw = String(formData.get("protectionCompanyId") ?? "");
  const company = companyRaw === "" ? null : z.uuid().safeParse(companyRaw).data;
  if (company === undefined) return;
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ companyId: q.protectionCompanyId }).from(q).where(eq(q.id, id.data)).for("update").limit(1);
    if (!before) return;
    // An active close protection charge keeps the booking marked, so the lists and filters never lose it
    const [charged] = await tx
      .select({ id: charges.id })
      .from(charges)
      .where(and(eq(charges.requestId, id.data), eq(charges.kind, "close_protection"), eq(charges.status, "active")))
      .limit(1);
    const closeProtection = formData.get("closeProtection") === "on" || Boolean(charged);
    // A company only on a booking with close protection, and only one that still exists
    const [exists] = company && closeProtection ? await tx.select({ id: pc.id }).from(pc).where(eq(pc.id, company)).limit(1) : [];
    const companyId = exists?.id ?? null;
    await tx
      .update(q)
      .set({ closeProtection, protectionCompanyId: companyId, securityNotes: String(formData.get("securityNotes") ?? "").trim() || null })
      .where(eq(q.id, id.data));
    if (companyId !== before.companyId) {
      const change: RequestEventChange = { kind: "cpCompany", assigned: companyId !== null };
      await tx.insert(schema.requestEvents).values({ requestId: id.data, adminId: admin.id, event: "changes", params: { changes: [change] } });
    }
  });
  refresh();
}
