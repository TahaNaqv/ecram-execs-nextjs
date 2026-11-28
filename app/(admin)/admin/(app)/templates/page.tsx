import type { Metadata } from "next";
import { Suspense } from "react";
import { can } from "@/lib/admin/access";
import { listTemplates, type TemplateKey } from "@/lib/admin/templates";
import { requireAdmin } from "@/lib/auth/session";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { adminDictionary, getDictionary } from "@/lib/i18n/get-dictionary";
import { Card, PageBody, PageHeader } from "../../_components/ui";
import { TemplateList } from "./template-list";
import { OwnTemplates } from "./own-templates";
import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await getDictionary(DEFAULT_LOCALE);
  return { title: admin.templatesDesk.title };
}

export default function TemplatesPage() {
  return (
    <Suspense fallback={<PageBody><div className="min-h-[40vh]" aria-busy="true" /></PageBody>}>
      <TemplatesScreen />
    </Suspense>
  );
}

async function TemplatesScreen() {
  const [admin, { admin: t }] = await Promise.all([requireAdmin(), adminDictionary()]);
  if (!can(admin.role, admin.permissions, "templates")) {
    return (
      <PageBody>
        <PageHeader title={t.templatesDesk.title} description={t.staffDesk.denied} />
      </PageBody>
    );
  }
  const [rows, own] = await Promise.all([
    listTemplates(),
    db.select().from(schema.customEmailTemplates).orderBy(asc(schema.customEmailTemplates.name)),
  ]);
  const names: Record<TemplateKey, string> = {
    booking_received: t.templatesDesk.booking_received,
    booking_confirmed: t.templatesDesk.booking_confirmed,
    payment_notice: t.templatesDesk.payment_notice,
    booking_alternative: t.templatesDesk.booking_alternative,
    booking_cancelled: t.templatesDesk.booking_cancelled,
    introducer_commission: t.templatesDesk.introducer_commission,
  };
  return (
    <PageBody>
      <PageHeader title={t.templatesDesk.title} />
      <Card className="mt-6 overflow-hidden">
        <OwnTemplates templates={own.map((row) => ({ id: row.id, name: row.name, subject: row.subject, body: row.body }))} copy={t.templatesDesk} />
      </Card>
      <Card className="mt-6 overflow-hidden">
        <div className="border-b border-zinc-100 px-5 py-4">
          <h2 className="m-0 text-sm font-semibold text-zinc-950">{t.templatesDesk.builtInTitle}</h2>
          <p className="m-0 mt-0.5 text-xs text-zinc-500">{t.templatesDesk.note}</p>
        </div>
        <TemplateList rows={rows.map((row) => ({ key: row.key, subject: row.subject, body: row.body, title: names[row.key] }))} copy={t.templatesDesk} />
      </Card>
    </PageBody>
  );
}
