export const instant = false;
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { comingSoonKeys, unitIsAvailable } from "@/lib/fleet/catalog";
import { FLEET, vehicleModel } from "@/lib/fleet/vehicles";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { bookingRules } from "@/lib/admin/booking-rules";
import { ACTIVE_STATUSES } from "@/lib/quotes/constants";
import { asc, isNotNull } from "drizzle-orm";
import { ArrowLeftIcon } from "../../../_components/icons";
import { Card, PageBody, PageHeader, Skeleton } from "../../../_components/ui";
import { NewBookingForm } from "./new-booking-form";

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await adminDictionary();
  return { title: admin.newBooking.title };
}

async function Heading() {
  const { admin } = await adminDictionary();
  return admin.newBooking.title;
}

async function Back() {
  const { admin } = await adminDictionary();
  return admin.common.backToRequests;
}

async function Form() {
  const sessionAdmin = await requireAdmin();
  const [d, partners, dbVehicles, rules, soon] = await Promise.all([
    adminDictionary(),
    db
      .select({ id: schema.corporateContacts.id, name: schema.corporateContacts.name, companyName: schema.corporateContacts.companyName, email: schema.corporateContacts.email })
      .from(schema.corporateContacts)
      .where(isNotNull(schema.corporateContacts.passwordSetAt))
      .orderBy(asc(schema.corporateContacts.name))
      .limit(500),
    db.select().from(schema.vehicles).catch(() => []),
    bookingRules().catch(() => null),
    comingSoonKeys().catch(() => new Set<string>()),
  ]);
  const t = d.admin.newBooking;
  // The vehicles in the table (so the team sees which are switched off / coming soon), limited to the ones a booking can be saved with:
  // a vehicle added by name in the fleet page has an id the booking rules do not know.
  // One option per model, even when several cars of it are registered; a model is unavailable only when all its cars are
  const byModel = new Map<string, { name: string; available: boolean }>();
  for (const v of dbVehicles ?? []) {
    const key = vehicleModel(v);
    if (!key) continue;
    const have = byModel.get(key);
    byModel.set(key, {
      name: FLEET.find((f) => f.key === key)?.name ?? v.name,
      available: (have?.available ?? false) || unitIsAvailable(v, soon),
    });
  }
  const known = [...byModel].map(([key, model]) => ({
    value: key,
    label: soon.has(key) || !model.available ? `${model.name} (${t.unavailable})` : model.name,
  }));
  const vehicleOptions = known.length > 0 ? known : FLEET.filter((v) => !soon.has(v.key)).map((v) => ({ value: v.key, label: v.name }));

  return (
    <Card className="mt-6 p-5 sm:p-6">
      <NewBookingForm
        partners={partners.map((p) => ({ value: p.id, label: `${p.name}${p.companyName ? ` — ${p.companyName}` : ""} (${p.email})` }))}
        services={(["airport_transfer", "business_travel", "hourly", "private_occasion"] as const).map((s) => ({ value: s, label: d.services[s] }))}
        statuses={ACTIVE_STATUSES.filter((s) => s === "new" || s === "contacted" || s === "confirmed" || s === "completed").map((s) => ({ value: s, label: d.admin.statuses[s] }))}
        vehicles={vehicleOptions}
        copy={t}
        locale={sessionAdmin.locale}
        dateTimeCopy={d.dateTimePicker}
        guests={d.booking}
        waitingMinutes={rules?.waitingMinutes ?? 15}
      />
    </Card>
  );
}

export default function NewBookingPage() {
  const bar = <span className="inline-block h-[1em] w-40 animate-pulse rounded bg-zinc-100 align-middle" />;
  return (
    <PageBody>
      <Link href="/admin/requests" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-500 transition-colors hover:text-zinc-950">
        <ArrowLeftIcon size={14} />
        <Suspense fallback={bar}>
          <Back />
        </Suspense>
      </Link>
      <PageHeader
        title={
          <Suspense fallback={bar}>
            <Heading />
          </Suspense>
        }
      />
      <Suspense fallback={<Skeleton className="mt-6 h-96 rounded-xl" />}>
        <Form />
      </Suspense>
    </PageBody>
  );
}