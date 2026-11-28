"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { can } from "@/lib/admin/access";
import { toPlaceholders } from "@/lib/admin/template-tags";
import { isTemplateKey, saveTemplate } from "@/lib/admin/templates";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { adminDictionary } from "@/lib/i18n/get-dictionary";

export type TemplateState = { ok?: boolean; error?: boolean };

export async function saveEmailTemplate(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const admin = await requireAdmin();
  if (!can(admin.role, admin.permissions, "templates")) return { error: true };
  const key = String(formData.get("key") ?? "");
  // One line: a line break in a subject could add headers to the email
  const subject = toPlaceholders(String(formData.get("subject") ?? "")).replace(/[\r\n\t\x00-\x1f]+/g, " ").trim();
  const body = toPlaceholders(String(formData.get("body") ?? "")).trim();
  if (!isTemplateKey(key) || !subject || !body) return { error: true };
  await saveTemplate(key, subject.slice(0, 200), body.slice(0, 2000), admin.id);
  refresh();
  return { ok: true };
}

// ── The team's own templates (the client, 28 Nov 2026) ─────────────────────────────────────────────────────────

export type OwnTemplateResult = { ok: true } | { ok: false; error: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A subject is one line: a line break in it could add headers to the email. */
const oneLine = (value: string) => value.replace(/[\r\n\t\x00-\x1f]+/g, " ").trim();

function readOwnTemplate(formData: FormData) {
  const name = oneLine(String(formData.get("name") ?? "")).slice(0, 80);
  const subject = oneLine(toPlaceholders(String(formData.get("subject") ?? ""))).slice(0, 200);
  const body = toPlaceholders(String(formData.get("body") ?? "")).trim().slice(0, 2000);
  return name && subject && body ? { name, subject, body } : null;
}

/** Adds a template, or saves one when `id` is given. Staff with the templates permission. */
export async function saveOwnTemplate(formData: FormData): Promise<OwnTemplateResult> {
  const admin = await requireAdmin();
  const { admin: t } = await adminDictionary();
  if (!can(admin.role, admin.permissions, "templates")) return { ok: false, error: t.staffDesk.denied };
  const values = readOwnTemplate(formData);
  if (!values) return { ok: false, error: t.templatesDesk.ownError };
  const id = String(formData.get("id") ?? "");
  if (id) {
    if (!UUID_RE.test(id)) return { ok: false, error: t.templatesDesk.ownError };
    const [saved] = await db
      .update(schema.customEmailTemplates)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(schema.customEmailTemplates.id, id))
      .returning({ id: schema.customEmailTemplates.id });
    if (!saved) return { ok: false, error: t.templatesDesk.ownError };
  } else {
    await db.insert(schema.customEmailTemplates).values({ ...values, createdBy: admin.id });
  }
  refresh();
  return { ok: true };
}

export async function deleteOwnTemplate(formData: FormData): Promise<OwnTemplateResult> {
  const admin = await requireAdmin();
  const { admin: t } = await adminDictionary();
  if (!can(admin.role, admin.permissions, "templates")) return { ok: false, error: t.staffDesk.denied };
  const id = String(formData.get("id") ?? "");
  if (!UUID_RE.test(id)) return { ok: false, error: t.templatesDesk.ownError };
  await db.delete(schema.customEmailTemplates).where(eq(schema.customEmailTemplates.id, id));
  refresh();
  return { ok: true };
}
