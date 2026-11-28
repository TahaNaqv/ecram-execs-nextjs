import type { Metadata } from "next";
import { Suspense } from "react";
import { asc, isNull, sql } from "drizzle-orm";
import { formatRate, tenureYear } from "@/lib/admin/commission";
import { introducerBoard, monthLabel } from "@/lib/admin/introducers";
import { amsterdamToday } from "@/lib/drivers/time";
import { TEMPLATE_DEFAULTS, templateOverride } from "@/lib/admin/templates";
import { formatTimestamp } from "@/lib/admin/format";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { formatCurrency } from "@/lib/pricing/rates";
import { PageBody } from "../../_components/ui";
import { IntroducerBoard, type IntroducerView, type PartnerOption } from "./introducer-table";

export const instant = false;

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await getDictionary(DEFAULT_LOCALE);
  return { title: `${admin.nav.introducers ?? "Introducers"} — Ecram Execs` };
}

export default function IntroducersPage() {
  return (
    <Suspense fallback={<PageBody><div className="min-h-[40vh]" aria-busy="true" /></PageBody>}>
      <Introducers />
    </Suspense>
  );
}

async function Introducers() {
  await requireAdmin();
  const [rows, savedTemplate, details, partnerRows] = await Promise.all([
    introducerBoard(),
    templateOverride("introducer_commission"),
    db
      .select({ id: schema.introducers.id, phone: schema.introducers.phone, company: schema.introducers.company, notes: schema.introducers.notes })
      .from(schema.introducers),
    db
      .select({
        id: schema.corporateContacts.id,
        company: schema.corporateContacts.companyName,
        name: schema.corporateContacts.name,
        email: schema.corporateContacts.email,
        introducerId: schema.corporateContacts.introducerId,
      })
      .from(schema.corporateContacts)
      .where(isNull(schema.corporateContacts.archivedAt))
      .orderBy(asc(sql`coalesce(nullif(${schema.corporateContacts.companyName}, ''), ${schema.corporateContacts.name})`)),
  ]);
  const template = savedTemplate ?? TEMPLATE_DEFAULTS.introducer_commission;
  const extra = new Map(details.map((row) => [row.id, row]));
  const views: IntroducerView[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    phone: extra.get(row.id)?.phone ?? null,
    company: extra.get(row.id)?.company ?? null,
    notes: extra.get(row.id)?.notes ?? null,
    startDate: row.startDate,
    rate: formatRate(row.rateBp),
    tenureYear: tenureYear(row.startDate, amsterdamToday()),
    nextChange: row.nextChange ? `${formatRate(row.nextChange.basisPoints)} from ${SHORT_DATE.format(new Date(`${row.nextChange.on}T00:00:00Z`))}` : null,
    active: row.active,
    partners: row.partners,
    monthNet: formatCurrency(row.monthNetCents / 100),
    monthCommission: formatCurrency(row.monthCommissionCents / 100),
    monthCommissionCents: row.monthCommissionCents,
    monthNetCents: row.monthNetCents,
    monthLabel: monthLabel(row.history[0].month),
    yearCommission: formatCurrency(row.yearCommissionCents / 100),
    history: row.history.map((h) => ({
      month: h.month,
      label: monthLabel(h.month),
      net: formatCurrency(h.netCents / 100),
      commission: formatCurrency(h.commissionCents / 100),
      commissionCents: h.commissionCents,
      sent: h.sent ? { commission: formatCurrency(h.sent.commissionCents / 100), at: formatTimestamp(h.sent.at), differs: h.sent.commissionCents !== h.commissionCents } : null,
    })),
    notified: row.lastInvoiceRequestedAt ? formatTimestamp(row.lastInvoiceRequestedAt) : null,
  }));
  const partners: PartnerOption[] = partnerRows.map((row) => ({
    id: row.id,
    company: row.company?.trim() || null,
    name: row.name,
    email: row.email,
    introducerId: row.introducerId,
  }));
  return (
    <PageBody>
      <IntroducerBoard rows={views} partners={partners} subjectTemplate={template.subject} bodyTemplate={template.body} />
    </PageBody>
  );
}
