"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { can } from "@/lib/admin/access";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { LIMITS, parseSupplier, UUID } from "./addon-rules";

/**
 * Close protection companies (the client, 28 Nov 2026). The Add-ons page is open to all bookings staff, but who protects a
 * guest is security detail: every action here also needs the permission to approve bookings, like the security notes.
 */
type Result = { error: string } | undefined;
const { protectionCompanies: pc } = schema;

async function requireApprover() {
  const admin = await requireArea("/admin/addons");
  return can(admin.role, admin.permissions, "approve") ? admin : null;
}

function parseCompany(formData: FormData) {
  const parsed = parseSupplier(formData, "Company name");
  if ("error" in parsed) return parsed;
  const contactName = String(formData.get("contactName") ?? "").trim().replace(/\s+/g, " ");
  if (contactName.length > LIMITS.nameMax) return { error: `Contact name can be at most ${LIMITS.nameMax} characters.` };
  return { data: { ...parsed.data, contactName: contactName || null } };
}

export async function addProtectionCompany(formData: FormData): Promise<Result> {
  if (!(await requireApprover())) return { error: "Only staff who can approve bookings can manage close protection companies." };
  const parsed = parseCompany(formData);
  if ("error" in parsed) return parsed;
  await db.insert(pc).values(parsed.data);
  refresh();
}

export async function updateProtectionCompany(formData: FormData): Promise<Result> {
  if (!(await requireApprover())) return { error: "Only staff who can approve bookings can manage close protection companies." };
  const id = String(formData.get("id") ?? "");
  if (!UUID.test(id)) return { error: "That company could not be found." };
  const parsed = parseCompany(formData);
  if ("error" in parsed) return parsed;
  const updated = await db.update(pc).set(parsed.data).where(eq(pc.id, id)).returning({ id: pc.id });
  if (updated.length === 0) return { error: "That company no longer exists. Reload the page and try again." };
  refresh();
}

/** Bookings it was on are left with no company (the foreign key sets it to null). */
export async function deleteProtectionCompany(formData: FormData): Promise<Result> {
  if (!(await requireApprover())) return { error: "Only staff who can approve bookings can manage close protection companies." };
  const id = String(formData.get("id") ?? "");
  if (!UUID.test(id)) return { error: "That company could not be found." };
  await db.delete(pc).where(eq(pc.id, id));
  refresh();
}
