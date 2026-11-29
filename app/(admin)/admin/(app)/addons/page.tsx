import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { and, asc, count, inArray, sql, type SQL } from "drizzle-orm";
import { can } from "@/lib/admin/access";
import { pickupParts } from "@/lib/admin/format";
import { extraCondition } from "@/lib/admin/queries";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { cleanExtras, STOCKED_EXTRA_KEYS, TRAILER_KEY } from "@/lib/pricing/extras";
import type { RequestStatus } from "@/lib/quotes/constants";
import { StatusBadge } from "../../_components/status-badge";
import { Card, PageBody, PageHeader, Skeleton } from "../../_components/ui";
import { addonLabel, LOW_STOCK } from "./addon-rules";
import { StockCard, SuppliersCard, type StockRow, type SupplierRow } from "./addons-manager";
import { ProtectionCompaniesCard } from "./protection-manager";

const { quoteRequests: q, protectionCompanies: pc } = schema;

/** Bookings still to be arranged: being discussed or confirmed. */
const OPEN_STATUSES: RequestStatus[] = ["new", "contacted", "quoted", "confirmed"];

/**
 * Not yet over: the pick-up (or the return journey) is today or later in Amsterdam. pickup_at is an Amsterdam wall-clock
 * time without a zone, so "today" is worked out in the database in Amsterdam, never from the server's clock.
 */
const upcoming = sql`(${q.pickupAt} is null or greatest(${q.pickupAt}, ${q.returnAt}) >= (now() at time zone 'Europe/Amsterdam')::date)`;

/** Over: the pick-up (and the return journey) was before today in Amsterdam. */
const past = sql<boolean>`(${q.pickupAt} is not null and greatest(${q.pickupAt}, ${q.returnAt}) < (now() at time zone 'Europe/Amsterdam')::date)`;

/** The bookings the lists show: still to come, or in the last 30 days (the client, 29 Nov 2026: a past one vanished). */
const LISTED_STATUSES: RequestStatus[] = [...OPEN_STATUSES, "completed"];
const recentOrUpcoming = sql`(${q.pickupAt} is null or greatest(${q.pickupAt}, ${q.returnAt}) >= (now() at time zone 'Europe/Amsterdam')::date - 30)`;

/**
 * Up to 50 bookings matching `extra`: the ones to come first, soonest first, then the last 30 days, latest first (marked
 * past). Cancelled ones are left out. Explicit columns: security notes never leave the server.
 */
function listedBookings(extra: SQL | undefined) {
  return db
    .select({ id: q.id, reference: q.reference, name: q.name, entity: q.entity, pickupAt: q.pickupAt, status: q.status, extras: q.extras, closeProtection: q.closeProtection, companyId: q.protectionCompanyId, past })
    .from(q)
    .where(and(inArray(q.status, LISTED_STATUSES), recentOrUpcoming, extra))
    .orderBy(sql`${past} asc`, sql`case when ${past} then null else ${q.pickupAt} end asc nulls last`, sql`${q.pickupAt} desc`)
    .limit(50);
}

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await getDictionary(DEFAULT_LOCALE);
  return { title: `${admin.nav.addons ?? "Add-ons"} — Ecram Execs` };
}

export default function AddonsPage() {
  return (
    <Suspense
      fallback={
        <PageBody>
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2" aria-busy="true">
            <Card><div className="flex flex-col gap-3 p-5"><Skeleton className="h-5 w-40" /><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div></Card>
            <Card><div className="flex flex-col gap-3 p-5"><Skeleton className="h-5 w-32" /><Skeleton className="h-16 w-full" /></div></Card>
          </div>
        </PageBody>
      }
    >
      <Addons />
    </Suspense>
  );
}

async function Addons() {
  const admin = await requireArea("/admin/addons");
  // Who protects a guest is security detail, like the security notes: only staff who can approve bookings see it
  const approver = can(admin.role, admin.permissions, "approve");
  const [stock, suppliers, cpBookings, addonBookings, companies, companyLoad] = await Promise.all([
    db.select().from(schema.addonStock),
    db.select().from(schema.addonSuppliers).orderBy(asc(schema.addonSuppliers.name)),
    listedBookings(extraCondition("cp")),
    listedBookings(extraCondition("addons")),
    approver ? db.select().from(pc).orderBy(asc(pc.name)) : Promise.resolve([]),
    approver
      ? db.select({ id: q.protectionCompanyId, n: count() }).from(q).where(and(inArray(q.status, OPEN_STATUSES), upcoming, sql`${q.protectionCompanyId} is not null`)).groupBy(q.protectionCompanyId)
      : Promise.resolve([]),
  ]);
  const companyName = new Map(companies.map((c) => [c.id, c.name]));
  const loads = new Map(companyLoad.map((row) => [row.id, row.n]));
  const byKey = new Map(stock.map((row) => [row.key, row]));
  const rows: StockRow[] = STOCKED_EXTRA_KEYS.map((key) => {
    const row = byKey.get(key);
    return { key, label: addonLabel(key), onHand: row?.onHand ?? 0, supplierId: row?.supplierId ?? null };
  });
  const supplierRows: SupplierRow[] = suppliers.map((supplier) => ({
    id: supplier.id,
    name: supplier.name,
    email: supplier.email,
    phone: supplier.phone,
    notes: supplier.notes,
    linked: rows.filter((row) => row.supplierId === supplier.id).map((row) => row.label),
  }));
  const low = rows.filter((row) => row.onHand < LOW_STOCK).length;
  return (
    <PageBody>
      <PageHeader
        title="Add-ons"
        description={low > 0 ? `${low} of ${rows.length} add-ons are running low.` : "Bookings with add-ons or close protection, and the stock and suppliers behind them."}
      />
      <BookingsCard
        title="Close protection bookings"
        description="Bookings that asked for close protection: the ones to come first, then the last 30 days."
        empty="No bookings with close protection in the last 30 days or to come."
        rows={cpBookings.map((b) => ({
          ...b,
          detail: approver ? (b.companyId ? (companyName.get(b.companyId) ?? "—") : "No company yet") : null,
          // A past booking without a company is history, not something to arrange
          missing: approver && !b.companyId && !b.past,
        }))}
      />
      <BookingsCard
        title="Bookings with add-ons"
        description="Bookings with in-car add-ons or the trailer: the ones to come first, then the last 30 days."
        empty="No bookings with add-ons in the last 30 days or to come."
        rows={addonBookings.map((b) => ({ ...b, detail: addonsLine(b.extras), missing: false }))}
      />
      {approver ? (
        <ProtectionCompaniesCard
          companies={companies.map((c) => ({ id: c.id, name: c.name, contactName: c.contactName, email: c.email, phone: c.phone, notes: c.notes, bookings: loads.get(c.id) ?? 0 }))}
        />
      ) : null}
      <StockCard rows={rows} suppliers={supplierRows} />
      <SuppliersCard suppliers={supplierRows} addons={rows.map(({ key, label }) => ({ key, label }))} />
    </PageBody>
  );
}

/** "2× Champagne · Flowers · Trailer" */
function addonsLine(raw: unknown): string {
  return cleanExtras(raw)
    .map((p) => (p.key === TRAILER_KEY ? "Trailer" : `${p.count > 1 ? `${p.count}× ` : ""}${addonLabel(p.key)}`))
    .join(" · ");
}

type BookingRow = { id: string; reference: string; name: string; entity: string | null; pickupAt: string | null; status: RequestStatus; detail: string | null; missing: boolean; past: boolean };

function BookingsCard({ title, description, empty, rows }: { title: string; description: string; empty: string; rows: BookingRow[] }) {
  return (
    <Card className="mt-6 overflow-hidden">
      <header className="flex items-start justify-between gap-4 border-b border-zinc-100 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950">{title}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">{description}</p>
        </div>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-700">{rows.length === 50 ? "50+" : rows.length}</span>
      </header>
      {rows.length === 0 ? (
        <p className="m-0 px-5 py-6 text-sm text-zinc-500">{empty}</p>
      ) : (
        <ul className="m-0 list-none divide-y divide-zinc-100 p-0">
          {rows.map((b) => {
            const pickup = b.pickupAt ? pickupParts(b.pickupAt) : null;
            return (
              <li key={b.id}>
                <Link href={`/admin/requests/${b.id}`} title="Open the booking" className="group flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm hover:bg-zinc-50">
                  <span className={`w-48 shrink-0 whitespace-nowrap tabular-nums ${b.past ? "text-zinc-400" : "text-zinc-900"}`}>
                    {pickup ? `${pickup.date} · ${pickup.time}` : "No date"}
                    {b.past ? <span className="ml-2 rounded-full bg-zinc-100 px-1.5 py-px text-[10px] font-medium text-zinc-500">Past</span> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-zinc-950">{b.entity || b.name}</span>
                    <span className="ml-2 font-mono text-[11px] text-zinc-400">{b.reference}</span>
                  </span>
                  {b.detail !== null ? <span className={`text-[13px] ${b.missing ? "font-medium text-red-700" : "text-zinc-600"}`}>{b.detail}</span> : null}
                  <StatusBadge status={b.status} />
                  <span aria-hidden="true" className="text-zinc-300 group-hover:text-zinc-900">→</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
